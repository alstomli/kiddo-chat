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
					io.WriteString(w, `{"data":[{"id":"`+tc.config.Model+`","max_model_len":40960}]}`)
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
	for _, want := range []string{"generate_image", "only when the person asks", "standalone", "whole conversation", "attached an image, describe", "jianzhi style", "paper-cut", "square", "portrait", "landscape"} {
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
