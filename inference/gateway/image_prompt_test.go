package gateway

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
)

func imagePromptConfig() Config {
	c := testConfig()
	c.ImageGenerationEnabled = true
	c.WebSearchParser = "fixture-parser"
	return c
}

func toolCallStream(line, arguments string) string {
	encoded, _ := json.Marshal(arguments)
	half := len(encoded) / 2
	for half > 1 && encoded[half-1] == '\\' {
		half--
	}
	frames := []string{}
	if line != "" {
		frames = append(frames, `{"choices":[{"index":0,"delta":{"role":"assistant","content":`+jsonString(line)+`},"finish_reason":null}]}`)
	}
	frames = append(frames,
		`{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_fixture","type":"function","function":{"name":"generate_image","arguments":""}}]},"finish_reason":null}]}`,
		`{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":`+string(encoded[:half])+`"}}]},"finish_reason":null}]}`,
		`{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"`+string(encoded[half:])+`}}]},"finish_reason":null}]}`,
		`{"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}`,
	)
	return "data: " + strings.Join(frames, "\n\ndata: ") + "\n\ndata: [DONE]\n\n"
}

func jsonString(s string) string {
	raw, _ := json.Marshal(s)
	return string(raw)
}

type imageUpstream struct {
	mu       sync.Mutex
	stream   string
	payloads []map[string]any
}

func (u *imageUpstream) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/v1/chat/completions" {
		basicUpstream(w, r)
		return
	}
	var payload map[string]any
	_ = json.NewDecoder(r.Body).Decode(&payload)
	u.mu.Lock()
	u.payloads = append(u.payloads, payload)
	u.mu.Unlock()
	io.WriteString(w, u.stream)
}

func (u *imageUpstream) offeredTools() []string {
	u.mu.Lock()
	defer u.mu.Unlock()
	names := []string{}
	for _, payload := range u.payloads {
		tools, _ := payload["tools"].([]any)
		for _, tool := range tools {
			function := tool.(map[string]any)["function"].(map[string]any)
			names = append(names, function["name"].(string))
		}
	}
	return names
}

func (u *imageUpstream) systemPrompt() string {
	u.mu.Lock()
	defer u.mu.Unlock()
	messages := u.payloads[len(u.payloads)-1]["messages"].([]any)
	return messages[0].(map[string]any)["content"].(string)
}

func chatThrough(t *testing.T, c Config, upstream http.Handler, body string) (*http.Response, string) {
	t.Helper()
	_, server := testGateway(t, c, upstream)
	response, err := http.DefaultClient.Do(authorizedRequest(context.Background(), server.URL, body))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(response.Body)
	return response, string(raw)
}

func imagePromptEvents(t *testing.T, text string) []map[string]any {
	t.Helper()
	events := []map[string]any{}
	for _, frame := range strings.Split(text, "\n\n") {
		if !strings.HasPrefix(frame, "event: image-prompt\n") {
			continue
		}
		var event map[string]any
		if err := json.Unmarshal(eventData([]byte(frame)), &event); err != nil {
			t.Fatalf("image-prompt event is not JSON: %q", frame)
		}
		events = append(events, event)
	}
	return events
}

func TestImageRequestEndsWithTheShortLineAndOneImagePromptEvent(t *testing.T) {
	for _, tc := range []struct {
		shape         string
		width, height float64
	}{{"square", 1024, 1024}, {"portrait", 832, 1216}, {"landscape", 1216, 832}} {
		t.Run(tc.shape, func(t *testing.T) {
			prompt := `A cozy log cabin at dusk, warm "lantern" light, snow`
			upstream := &imageUpstream{stream: toolCallStream("Here is your cabin.", `{"prompt":`+jsonString(prompt)+`,"shape":"`+tc.shape+`"}`)}
			response, text := chatThrough(t, imagePromptConfig(), upstream, testRequest)
			if response.StatusCode != 200 {
				t.Fatalf("%d %s", response.StatusCode, text)
			}
			events := imagePromptEvents(t, text)
			if len(events) != 1 {
				t.Fatalf("want exactly one image-prompt event, got %d: %s", len(events), text)
			}
			want := map[string]any{"version": float64(1), "prompt": prompt, "width": tc.width, "height": tc.height}
			if len(events[0]) != len(want) {
				t.Fatalf("image-prompt event carries only version, prompt, width and height: %v", events[0])
			}
			for k, v := range want {
				if events[0][k] != v {
					t.Fatalf("image-prompt %s = %v, want %v", k, events[0][k], v)
				}
			}
			line := strings.Index(text, "Here is your cabin.")
			event := strings.Index(text, "event: image-prompt")
			done := strings.Index(text, "data: [DONE]")
			if line < 0 || line > event || event > done || !strings.HasSuffix(text, "data: [DONE]\n\n") {
				t.Fatalf("reply must be the short line, then the image-prompt event, then [DONE]: %s", text)
			}
			if strings.Contains(text, "tool_calls") || strings.Contains(text, "call_fixture") {
				t.Fatalf("raw tool-call frames must not reach the Chat app: %s", text)
			}
		})
	}
}

func TestGenerateImageIsOfferedOnlyOnTheFourBitAliasWithTheSwitchOn(t *testing.T) {
	off := imagePromptConfig()
	off.ImageGenerationEnabled = false
	otherAlias := imagePromptConfig()
	otherAlias.Model = "qwen-bf16"
	noParser := imagePromptConfig()
	noParser.WebSearchParser = ""
	for _, tc := range []struct {
		name    string
		config  Config
		offered bool
	}{{"switch on", imagePromptConfig(), true}, {"switch off", off, false}, {"other alias", otherAlias, false}, {"no tool-call parser", noParser, false}} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := &imageUpstream{stream: "data: {\"choices\":[{\"delta\":{\"content\":\"hello\"}}]}\n\ndata: [DONE]\n\n"}
			handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/v1/models" {
					io.WriteString(w, `{"data":[{"id":"`+tc.config.Model+`","max_model_len":102400}]}`)
					return
				}
				upstream.ServeHTTP(w, r)
			})
			response, text := chatThrough(t, tc.config, handler, testRequest)
			if response.StatusCode != 200 {
				t.Fatalf("%d %s", response.StatusCode, text)
			}
			tools := upstream.offeredTools()
			if tc.offered != (len(tools) == 1 && tools[0] == "generate_image") || (!tc.offered && len(tools) != 0) {
				t.Fatalf("offered tools %v, want generate_image offered: %v", tools, tc.offered)
			}
			if tc.offered != strings.Contains(upstream.systemPrompt(), "generate_image") {
				t.Fatalf("image instructions must accompany the tool: %q", upstream.systemPrompt())
			}
		})
	}
}

func TestImageSystemPromptTellsTheModelHowToWriteTheImagePrompt(t *testing.T) {
	upstream := &imageUpstream{stream: "data: {\"choices\":[{\"delta\":{\"content\":\"hello\"}}]}\n\ndata: [DONE]\n\n"}
	if response, text := chatThrough(t, imagePromptConfig(), upstream, testRequest); response.StatusCode != 200 {
		t.Fatalf("%d %s", response.StatusCode, text)
	}
	system := upstream.systemPrompt()
	for _, want := range []string{"generate_image", "only when the person asks", "standalone", "whole conversation", "attached an image, describe", "jianzhi style", "paper-cut", "square", "portrait", "landscape", "descriptive sentences, not a list of keywords", "Start with the main subject", "name the art style or medium", "how many of each thing", "Describe only what should be in the picture", "inside double quotes", "Leave out weights", "40 to 80 words", "plain white background", "An example of a good prompt"} {
		if !strings.Contains(system, want) {
			t.Errorf("system prompt lacks %q", want)
		}
	}
}

func TestOrdinaryRepliesPassThroughUnchangedWhenTheToolIsOffered(t *testing.T) {
	stream := "data: {\"choices\":[{\"delta\":{\"content\":\"Paris is the capital.\"}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
	upstream := &imageUpstream{stream: stream}
	response, text := chatThrough(t, imagePromptConfig(), upstream, testRequest)
	if response.StatusCode != 200 || text != stream {
		t.Fatalf("ordinary reply changed: %d %q", response.StatusCode, text)
	}
}

func TestInvalidImageToolCallsEndTheTurnWithAnErrorAndNoImagePrompt(t *testing.T) {
	for _, tc := range []struct{ name, stream string }{
		{"empty prompt", toolCallStream("Drawing.", `{"prompt":"   ","shape":"square"}`)},
		{"over-long prompt", toolCallStream("Drawing.", `{"prompt":"`+strings.Repeat("a", 2001)+`","shape":"square"}`)},
		{"unknown shape", toolCallStream("Drawing.", `{"prompt":"a cat","shape":"panorama"}`)},
		{"missing shape", toolCallStream("Drawing.", `{"prompt":"a cat"}`)},
		{"extra argument", toolCallStream("Drawing.", `{"prompt":"a cat","shape":"square","seed":4}`)},
		{"malformed arguments", toolCallStream("Drawing.", `{"prompt":"a cat","shape":"squ`)},
		{"prompt not text", toolCallStream("Drawing.", `{"prompt":7,"shape":"square"}`)},
		{"other tool", strings.Replace(toolCallStream("Drawing.", `{"prompt":"a cat","shape":"square"}`), "generate_image", "search_web", 1)},
		{"second call", strings.Replace(toolCallStream("Drawing.", `{"prompt":"a cat","shape":"square"}`), `"tool_calls":[{"index":0,"function"`, `"tool_calls":[{"index":1,"function"`, 1)},
		{"cut off by the token limit", strings.Replace(toolCallStream("Drawing.", `{"prompt":"a cat","shape":"square"}`), `"finish_reason":"tool_calls"`, `"finish_reason":"length"`, 1)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := &imageUpstream{stream: tc.stream}
			response, text := chatThrough(t, imagePromptConfig(), upstream, testRequest)
			if response.StatusCode != 200 {
				t.Fatalf("%d %s", response.StatusCode, text)
			}
			if len(imagePromptEvents(t, text)) != 0 {
				t.Fatalf("an invalid call must never yield an image prompt: %s", text)
			}
			if !strings.HasSuffix(text, imageToolFailedStream) {
				t.Fatalf("an invalid call must end the turn with an error: %s", text)
			}
		})
	}
}

func TestImagePromptsStayOutOfDiagnostics(t *testing.T) {
	c := imagePromptConfig()
	c.Diagnostics = true
	prompt := "A secret garden behind the red door"
	upstream := &imageUpstream{stream: toolCallStream("Here you go.", `{"prompt":`+jsonString(prompt)+`,"shape":"square"}`)}
	_, server := testGateway(t, c, upstream)
	request := authorizedRequest(context.Background(), server.URL, testRequest)
	request.Header.Set("X-Chat-Diagnostics", "1")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(response.Body)
	text := string(raw)
	if !strings.Contains(text, "event: chat-trace") || len(imagePromptEvents(t, text)) != 1 {
		t.Fatalf("expected a trace and one image-prompt event: %s", text)
	}
	outside := strings.Replace(text, string(imagePrompt{prompt, 1024, 1024}.event()), "", 1)
	if strings.Contains(outside, "secret garden") || strings.Contains(response.Header.Get("X-Chat-Diagnostics"), "secret garden") {
		t.Fatalf("the image prompt leaked into diagnostics: %s", outside)
	}
}

type webImageUpstream struct {
	mu        sync.Mutex
	planner   any
	later     any
	final     string
	requests  []map[string]any
	finalSeen map[string]any
}

func (u *webImageUpstream) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/v1/chat/completions" {
		basicUpstream(w, r)
		return
	}
	var payload map[string]any
	_ = json.NewDecoder(r.Body).Decode(&payload)
	u.mu.Lock()
	defer u.mu.Unlock()
	u.requests = append(u.requests, payload)
	if payload["stream"] == true {
		u.finalSeen = payload
		io.WriteString(w, u.final)
		return
	}
	if u.later != nil && len(u.requests) > 1 {
		json.NewEncoder(w).Encode(u.later)
		return
	}
	json.NewEncoder(w).Encode(u.planner)
}

func toolNames(payload map[string]any) string {
	names := []string{}
	tools, _ := payload["tools"].([]any)
	for _, tool := range tools {
		names = append(names, tool.(map[string]any)["function"].(map[string]any)["name"].(string))
	}
	return strings.Join(names, ",")
}

func systemOf(payload map[string]any) string {
	return payload["messages"].([]any)[0].(map[string]any)["content"].(string)
}

const shortLineFixture = "data: {\"choices\":[{\"delta\":{\"content\":\"Drawing your cabin now.\"}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"

func webImageConfig() Config {
	c := webConfig(&fakeWeb{})
	c.ImageGenerationEnabled = true
	return c
}

func TestImageRequestDuringWebSearchIsDrawnByTheFinalAnswerCall(t *testing.T) {
	prompt := "A cozy log cabin at dusk in deep snow"
	upstream := &webImageUpstream{planner: stopFixture(10), final: toolCallStream("Drawing your cabin now.", `{"prompt":`+jsonString(prompt)+`,"shape":"landscape"}`)}
	response, text := chatThrough(t, webImageConfig(), upstream, webBody("auto"))
	if response.StatusCode != 200 || response.Header.Get("X-Chat-Web-Search") != "1" {
		t.Fatalf("%d %s", response.StatusCode, text)
	}
	if len(upstream.requests) != 2 {
		t.Fatalf("want one planning call and one final answer call, got %d", len(upstream.requests))
	}
	planner := upstream.requests[0]
	if toolNames(planner) != "search_web,read_page" {
		t.Fatalf("planning must offer only the web tools: %s", toolNames(planner))
	}
	if strings.Contains(systemOf(planner), "generate_image") || strings.Contains(systemOf(planner), "jianzhi") {
		t.Fatal("planning must not see the image instructions")
	}
	if toolNames(upstream.finalSeen) != "generate_image" || upstream.finalSeen["tool_choice"] != "auto" || upstream.finalSeen["parallel_tool_calls"] != false {
		t.Fatalf("the final answer call must offer generate_image: %v", upstream.finalSeen)
	}
	if !strings.Contains(systemOf(upstream.finalSeen), "jianzhi style") {
		t.Fatal("the final answer call lacks the image instructions")
	}
	events := imagePromptEvents(t, text)
	if len(events) != 1 || events[0]["prompt"] != prompt || events[0]["width"] != float64(1216) || events[0]["height"] != float64(832) || events[0]["version"] != float64(1) {
		t.Fatalf("want one landscape image-prompt event: %s", text)
	}
	line, event, done := strings.Index(text, "Drawing your cabin now."), strings.Index(text, "event: image-prompt"), strings.Index(text, "data: [DONE]")
	if line < 0 || line > event || event > done || !strings.Contains(text, `"outcome":"completed"`) || strings.Contains(text, "tool_calls") {
		t.Fatalf("reply must be the short line, then the image-prompt event, then [DONE], with no tool frames: %s", text)
	}
}

func TestAPictureCallWithoutAShortLineStillCompletesDuringWebSearch(t *testing.T) {
	upstream := &webImageUpstream{planner: stopFixture(10), final: toolCallStream("", `{"prompt":"a red kite","shape":"square"}`)}
	_, text := chatThrough(t, webImageConfig(), upstream, webBody("auto"))
	if len(imagePromptEvents(t, text)) != 1 || !strings.Contains(text, `"outcome":"completed"`) {
		t.Fatalf("a call without a line is still a picture: %s", text)
	}
}

func TestOrdinaryAnswersDuringWebSearchAreUnchangedWhenThePictureToolIsOffered(t *testing.T) {
	upstream := &webImageUpstream{planner: stopFixture(10), final: finalFixture}
	_, text := chatThrough(t, webImageConfig(), upstream, webBody("auto"))
	if len(imagePromptEvents(t, text)) != 0 || !strings.Contains(text, `data: {"choices":[{"delta":{"content":"Evidence [S1]"}}]}`+"\n\n") || !strings.Contains(text, `"outcome":"completed"`) {
		t.Fatalf("an ordinary answer must pass through unchanged: %s", text)
	}
}

func TestASearchCanBeFollowedByAPictureInTheSameTurn(t *testing.T) {
	upstream := &webImageUpstream{planner: toolFixture("search_web", `{"query":"log cabin styles"}`, 10), later: stopFixture(10), final: toolCallStream("Drawing a cabin like [S1].", `{"prompt":"a log cabin","shape":"square"}`)}
	_, text := chatThrough(t, webImageConfig(), upstream, webBody("required"))
	if !strings.Contains(text, "event: web-sources") || !strings.Contains(text, `"sourceId":"S1"`) || len(imagePromptEvents(t, text)) != 1 || !strings.Contains(text, `"outcome":"completed"`) {
		t.Fatalf("want sources and a picture: %s", text)
	}
	if messagesWithRole(upstream.finalSeen["messages"].([]any), "tool") != 1 {
		t.Fatalf("the final answer call keeps the search result: %v", upstream.finalSeen["messages"])
	}
}

func TestNoWebSearchCallCarriesImageInstructionsWithoutThePictureTool(t *testing.T) {
	for name, c := range map[string]Config{"image generation on": webImageConfig(), "image generation off": webConfig(&fakeWeb{})} {
		upstream := &webImageUpstream{planner: toolFixture("search_web", `{"query":"facts"}`, 10), later: stopFixture(10), final: finalFixture}
		chatThrough(t, c, upstream, webBody("auto"))
		want := 3
		if c.ImageGenerationEnabled {
			want = 4
		}
		if len(upstream.requests) != want {
			t.Fatalf("%s: want two planning calls, a final answer call and, with the picture tool on offer, the check on its short reply, got %d", name, len(upstream.requests))
		}
		for i, request := range upstream.requests {
			instructed := strings.Contains(systemOf(request), "generate_image")
			offered := strings.Contains(toolNames(request), "generate_image")
			if instructed != offered {
				t.Fatalf("%s: call %d has image instructions %v but offers the tool %v", name, i, instructed, offered)
			}
		}
		if offered := toolNames(upstream.finalSeen) == "generate_image"; offered != c.ImageGenerationEnabled {
			t.Fatalf("%s: final answer call offers the picture tool: %v", name, offered)
		}
	}
}

func TestInvalidImageToolCallDuringWebSearchEndsTheTurnWithAnError(t *testing.T) {
	valid := toolCallStream("Drawing.", `{"prompt":"a cat","shape":"square"}`)
	for name, final := range map[string]string{
		"blank prompt":     toolCallStream("Drawing.", `{"prompt":"","shape":"square"}`),
		"other tool":       strings.Replace(valid, "generate_image", "search_web", 1),
		"cut off by limit": strings.Replace(valid, `"finish_reason":"tool_calls"`, `"finish_reason":"length"`, 1),
	} {
		upstream := &webImageUpstream{planner: stopFixture(10), final: final}
		response, text := chatThrough(t, webImageConfig(), upstream, webBody("auto"))
		if response.StatusCode != 200 || len(imagePromptEvents(t, text)) != 0 {
			t.Fatalf("%s: %d %s", name, response.StatusCode, text)
		}
		if !strings.Contains(text, `"outcome":"failed","reason":"invalid_image_tool_call"`) || strings.Contains(text, `"outcome":"completed"`) || !strings.HasSuffix(text, "data: [DONE]\n\n") {
			t.Fatalf("%s: an invalid call must end the turn with an error: %s", name, text)
		}
	}
}

func TestPlanningCannotCallThePictureTool(t *testing.T) {
	for name, c := range map[string]Config{"image generation on": webImageConfig(), "image generation off": webConfig(&fakeWeb{})} {
		upstream := &webImageUpstream{planner: toolFixture("generate_image", `{"prompt":"a cat","shape":"square"}`, 10), final: shortLineFixture}
		response, text := chatThrough(t, c, upstream, webBody("auto"))
		if response.StatusCode != 200 || len(imagePromptEvents(t, text)) != 0 || !strings.Contains(text, `"reason":"invalid_tool_call"`) {
			t.Fatalf("%s: an unoffered tool must stay invalid: %d %s", name, response.StatusCode, text)
		}
		if toolNames(upstream.requests[0]) != "search_web,read_page" {
			t.Fatalf("%s: planning must offer only the web tools", name)
		}
	}
}

func TestImagePromptsStayOutOfWebSearchDiagnostics(t *testing.T) {
	c := webImageConfig()
	c.Diagnostics = true
	upstream := &webImageUpstream{planner: stopFixture(10), final: toolCallStream("Drawing.", `{"prompt":"A secret garden behind the red door","shape":"square"}`)}
	_, server := testGateway(t, c, upstream)
	request := authorizedRequest(context.Background(), server.URL, webBody("auto"))
	request.Header.Set("X-Chat-Diagnostics", "1")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(response.Body)
	text := string(raw)
	if !strings.Contains(text, "event: chat-trace") || len(imagePromptEvents(t, text)) != 1 {
		t.Fatalf("expected a trace and one image-prompt event: %s", text)
	}
	outside := strings.Replace(text, string(imagePrompt{"A secret garden behind the red door", 1024, 1024}.event()), "", 1)
	if strings.Contains(outside, "secret garden") {
		t.Fatalf("the image prompt leaked into diagnostics: %s", outside)
	}
}

func TestContentSharingAFrameWithTheToolCallIsKeptWithoutTheCall(t *testing.T) {
	stream := strings.Replace(toolCallStream("", `{"prompt":"a red kite","shape":"square"}`),
		`"delta":{"tool_calls":[{"index":0,"id"`, `"delta":{"content":"Drawing a kite.","tool_calls":[{"index":0,"id"`, 1)
	response, text := chatThrough(t, imagePromptConfig(), &imageUpstream{stream: stream}, testRequest)
	if response.StatusCode != 200 || !strings.Contains(text, `"content":"Drawing a kite."`) || strings.Contains(text, "tool_calls") || len(imagePromptEvents(t, text)) != 1 {
		t.Fatalf("%d %s", response.StatusCode, text)
	}
}
