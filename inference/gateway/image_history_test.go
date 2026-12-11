package gateway

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

const gojoPrompt = "A vibrant manga poster of Pikachu, Naruto and Gojo Satoru, title \"Big Show!!\""

func pictureHistoryRequest(picture string) string {
	return `{"messages":[` +
		`{"role":"user","content":"Draw a manga poster"},` +
		`{"role":"assistant","content":"I'm drawing a manga poster.","picture":` + picture + `},` +
		`{"role":"user","content":"Describe Gojo in more detail"}` +
		`],"max_tokens":128,"stream":true}`
}

func portraitPicture() string {
	return `{"prompt":` + jsonString(gojoPrompt) + `,"width":832,"height":1216}`
}

func (u *imageUpstream) sentMessages(t *testing.T) []map[string]any {
	t.Helper()
	u.mu.Lock()
	defer u.mu.Unlock()
	var reply map[string]any
	for _, payload := range u.payloads {
		if payload["stream"] == true {
			reply = payload
		}
	}
	if reply == nil {
		t.Fatal("no chat request reached the model")
	}
	raw := reply["messages"].([]any)
	messages := make([]map[string]any, len(raw))
	for i, m := range raw {
		messages[i] = m.(map[string]any)
	}
	return messages
}

func TestAnEarlierPictureReachesTheModelAsItsGenerateImageCallAndResult(t *testing.T) {
	upstream := &imageUpstream{stream: toolCallStream("I'm redrawing the poster.", `{"prompt":"Gojo","shape":"portrait"}`)}
	response, text := chatThrough(t, imagePromptConfig(), upstream, pictureHistoryRequest(portraitPicture()))
	if response.StatusCode != 200 {
		t.Fatalf("%d %s", response.StatusCode, text)
	}
	messages := upstream.sentMessages(t)
	if len(messages) != 5 {
		t.Fatalf("want system, user, assistant, tool, user; got %v", messages)
	}
	assistant, result := messages[2], messages[3]
	if assistant["role"] != "assistant" || assistant["content"] != "I'm drawing a manga poster." {
		t.Fatalf("assistant turn keeps its reply text: %v", assistant)
	}
	if _, leaked := assistant["picture"]; leaked {
		t.Fatalf("the browser's picture field must not reach the model: %v", assistant)
	}
	calls, _ := assistant["tool_calls"].([]any)
	if len(calls) != 1 {
		t.Fatalf("want one tool call on the earlier reply: %v", assistant)
	}
	call := calls[0].(map[string]any)
	function := call["function"].(map[string]any)
	if call["type"] != "function" || function["name"] != "generate_image" || call["id"] == "" {
		t.Fatalf("want a generate_image function call with an id: %v", call)
	}
	var arguments map[string]any
	if err := json.Unmarshal([]byte(function["arguments"].(string)), &arguments); err != nil {
		t.Fatalf("arguments are a JSON string: %v", function["arguments"])
	}
	if len(arguments) != 2 || arguments["prompt"] != gojoPrompt || arguments["shape"] != "portrait" {
		t.Fatalf("arguments carry the saved image prompt and its shape: %v", arguments)
	}
	if result["role"] != "tool" || result["tool_call_id"] != call["id"] || result["content"] != `{"status":"drawing"}` {
		t.Fatalf("the call is answered by its tool result: %v", result)
	}
	if messages[4]["role"] != "user" || messages[4]["content"] != "Describe Gojo in more detail" {
		t.Fatalf("the new image request comes last: %v", messages[4])
	}
}

func TestAnEarlierImagePromptStaysOutOfDiagnostics(t *testing.T) {
	c := imagePromptConfig()
	c.Diagnostics = true
	upstream := &imageUpstream{stream: "data: {\"choices\":[{\"delta\":{\"content\":\"Sure.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"}
	_, server := testGateway(t, c, upstream)
	request := authorizedRequest(context.Background(), server.URL, pictureHistoryRequest(`{"prompt":"A secret garden behind the red door","width":1024,"height":1024}`))
	request.Header.Set("X-Chat-Diagnostics", "1")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(response.Body)
	if !strings.Contains(string(raw), "event: chat-trace") {
		t.Fatalf("expected a trace: %s", raw)
	}
	if strings.Contains(string(raw), "secret garden") || strings.Contains(response.Header.Get("X-Chat-Diagnostics"), "secret garden") {
		t.Fatalf("the earlier image prompt leaked into diagnostics: %s", raw)
	}
}

func TestPictureDataThatAFreshCallCouldNotHaveMadeIsRejected(t *testing.T) {
	long := strings.Repeat("a", 2001)
	for name, body := range map[string]string{
		"on a user message": `{"messages":[{"role":"user","content":"Draw","picture":` + portraitPicture() + `}],"max_tokens":128,"stream":true}`,
		"unknown size":      pictureHistoryRequest(`{"prompt":"A cat","width":800,"height":600}`),
		"blank prompt":      pictureHistoryRequest(`{"prompt":"  ","width":1024,"height":1024}`),
		"untrimmed prompt":  pictureHistoryRequest(`{"prompt":" A cat","width":1024,"height":1024}`),
		"too long prompt":   pictureHistoryRequest(`{"prompt":"` + long + `","width":1024,"height":1024}`),
		"extra key":         pictureHistoryRequest(`{"prompt":"A cat","width":1024,"height":1024,"seed":7}`),
		"missing height":    pictureHistoryRequest(`{"prompt":"A cat","width":1024}`),
		"string width":      pictureHistoryRequest(`{"prompt":"A cat","width":"1024","height":1024}`),
		"not an object":     pictureHistoryRequest(`"A cat"`),
	} {
		t.Run(name, func(t *testing.T) {
			upstream := &imageUpstream{stream: toolCallStream("", `{"prompt":"x","shape":"square"}`)}
			response, text := chatThrough(t, imagePromptConfig(), upstream, body)
			if response.StatusCode != 400 {
				t.Fatalf("want 400, got %d %s", response.StatusCode, text)
			}
			if len(upstream.payloads) != 0 {
				t.Fatal("a rejected request must not reach the model")
			}
		})
	}
}

func messagesWithRole(messages []any, role string) int {
	n := 0
	for _, m := range messages {
		if m.(map[string]any)["role"] == role {
			n++
		}
	}
	return n
}

func hasToolCalls(messages []any) bool {
	for _, m := range messages {
		if _, ok := m.(map[string]any)["tool_calls"]; ok {
			return true
		}
	}
	return false
}

func TestWithoutTheToolOnOfferAnEarlierPictureStaysPlainText(t *testing.T) {
	upstream := &imageUpstream{stream: "data: {\"choices\":[{\"delta\":{\"content\":\"Sure.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"}
	response, text := chatThrough(t, testConfig(), upstream, pictureHistoryRequest(portraitPicture()))
	if response.StatusCode != 200 {
		t.Fatalf("%d %s", response.StatusCode, text)
	}
	messages := upstream.sentMessages(t)
	if len(messages) != 4 || messages[2]["content"] != "I'm drawing a manga poster." {
		t.Fatalf("want the history as plain text: %v", messages)
	}
	for _, m := range messages {
		if _, ok := m["tool_calls"]; ok || m["role"] == "tool" {
			t.Fatalf("no tool turns without the tool on offer: %v", messages)
		}
	}
}

func TestAnEarlierPictureReachesOnlyTheFinalAnswerCallAsItsCallAndResult(t *testing.T) {
	body := strings.TrimSuffix(pictureHistoryRequest(portraitPicture()), "}") + `,"webSearch":{"version":1,"mode":"auto"}}`
	upstream := &webImageUpstream{planner: stopFixture(10), final: toolCallStream("Redrawing Gojo.", `{"prompt":"Gojo","shape":"portrait"}`)}
	response, text := chatThrough(t, webImageConfig(), upstream, body)
	if response.StatusCode != 200 || len(imagePromptEvents(t, text)) != 1 {
		t.Fatalf("%d %s", response.StatusCode, text)
	}
	planner := upstream.requests[0]["messages"].([]any)
	if len(planner) != 4 || hasToolCalls(planner) || messagesWithRole(planner, "tool") != 0 {
		t.Fatalf("planning is not offered the tool, so it sees the earlier picture as plain text: %v", planner)
	}
	final := upstream.finalSeen["messages"].([]any)
	if len(final) != 5 || messagesWithRole(final, "tool") != 1 || !hasToolCalls(final[2:3]) {
		t.Fatalf("the final answer call sees the earlier call and its result: %v", final)
	}
	if call := final[2].(map[string]any)["tool_calls"].([]any)[0].(map[string]any); call["id"] != final[3].(map[string]any)["tool_call_id"] {
		t.Fatalf("the result answers the earlier call: %v", final)
	}
}

func TestWebSearchWithoutImageGenerationKeepsAnEarlierPicturePlain(t *testing.T) {
	body := strings.TrimSuffix(pictureHistoryRequest(portraitPicture()), "}") + `,"webSearch":{"version":1,"mode":"auto"}}`
	upstream := &webImageUpstream{planner: stopFixture(10), final: finalFixture}
	response, text := chatThrough(t, webConfig(&fakeWeb{}), upstream, body)
	if response.StatusCode != 200 {
		t.Fatalf("%d %s", response.StatusCode, text)
	}
	planner := upstream.requests[0]["messages"].([]any)
	if len(planner) != 4 || hasToolCalls(planner) || messagesWithRole(planner, "tool") != 0 {
		t.Fatalf("no tool turns without generate_image on offer: %v", planner)
	}
}

type contextUpstream struct{ imageUpstream }

func (u *contextUpstream) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/tokenize" {
		u.imageUpstream.ServeHTTP(w, r)
		return
	}
	var payload map[string]any
	_ = json.NewDecoder(r.Body).Decode(&payload)
	if messagesWithRole(payload["messages"].([]any), "tool") > 0 {
		io.WriteString(w, `{"count":200000}`)
		return
	}
	io.WriteString(w, `{"count":10}`)
}

func TestTrimmingDropsAnEarlierPictureCallTogetherWithItsResult(t *testing.T) {
	upstream := &contextUpstream{imageUpstream{stream: "data: {\"choices\":[{\"delta\":{\"content\":\"Sure.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"}}
	response, text := chatThrough(t, imagePromptConfig(), upstream, pictureHistoryRequest(portraitPicture()))
	if response.StatusCode != 200 || response.Header.Get("X-Context-Trimmed") != "2" {
		t.Fatalf("want the earlier pair trimmed: %d %v %s", response.StatusCode, response.Header, text)
	}
	messages := upstream.sentMessages(t)
	if len(messages) != 2 || messages[1]["content"] != "Describe Gojo in more detail" {
		t.Fatalf("want only the system prompt and the new request: %v", messages)
	}
}

func TestHealthAdvertisesThatItAcceptsPicturesInHistory(t *testing.T) {
	_, server := testGateway(t, testConfig(), http.HandlerFunc(basicUpstream))
	r, _ := http.NewRequest("GET", server.URL+"/health", nil)
	r.Header.Set("Authorization", "Bearer "+strings.Repeat("t", 32))
	response, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var health map[string]any
	if err := json.NewDecoder(response.Body).Decode(&health); err != nil {
		t.Fatal(err)
	}
	if health["imageHistoryVersion"] != float64(1) {
		t.Fatalf("want imageHistoryVersion 1: %v", health)
	}
}

type webContextUpstream struct{ webImageUpstream }

func (u *webContextUpstream) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/tokenize" {
		u.webImageUpstream.ServeHTTP(w, r)
		return
	}
	var payload map[string]any
	_ = json.NewDecoder(r.Body).Decode(&payload)
	if messagesWithRole(payload["messages"].([]any), "tool") > 0 {
		io.WriteString(w, `{"count":200000}`)
		return
	}
	io.WriteString(w, `{"count":10}`)
}

func TestWebSearchTrimmingDropsAnEarlierPictureCallTogetherWithItsResult(t *testing.T) {
	body := strings.TrimSuffix(pictureHistoryRequest(portraitPicture()), "}") + `,"webSearch":{"version":1,"mode":"auto"}}`
	upstream := &webContextUpstream{webImageUpstream{planner: stopFixture(10), final: finalFixture}}
	response, text := chatThrough(t, webImageConfig(), upstream, body)
	if response.StatusCode != 200 || response.Header.Get("X-Context-Trimmed") != "2" {
		t.Fatalf("want the earlier pair trimmed: %d %v %s", response.StatusCode, response.Header, text)
	}
	planner := upstream.requests[0]["messages"].([]any)
	if len(planner) != 2 || hasToolCalls(planner) || messagesWithRole(planner, "tool") != 0 {
		t.Fatalf("want only the system prompt and the new request: %v", planner)
	}
}
