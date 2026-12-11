package gateway

import (
	"bytes"
	"context"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"testing"
)

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

func captureLog(t *testing.T) *lockedBuffer {
	t.Helper()
	captured := &lockedBuffer{}
	previous := log.Writer()
	log.SetOutput(captured)
	t.Cleanup(func() { log.SetOutput(previous) })
	return captured
}

func diagnosedChat(t *testing.T, c Config, upstream http.Handler, body string) string {
	t.Helper()
	c.Diagnostics = true
	_, server := testGateway(t, c, upstream)
	request := authorizedRequest(context.Background(), server.URL, body)
	request.Header.Set("X-Chat-Diagnostics", "1")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(response.Body)
	return string(raw)
}

func TestARejectedPictureCallRecordsWhichRuleItBrokeButNeverThePrompt(t *testing.T) {
	valid := toolCallStream("Drawing.", `{"prompt":"a secret garden","shape":"square"}`)
	for _, tc := range []struct{ name, stream, detail string }{
		{"unknown shape", toolCallStream("Drawing.", `{"prompt":"a secret garden","shape":"vertical"}`), "shape_unknown:vertical"},
		{"shape with odd characters", toolCallStream("Drawing.", `{"prompt":"a secret garden","shape":"tall (portrait) of a very secret garden indeed"}`), "shape_unknown:tall portrait of a very"},
		{"extra field", toolCallStream("Drawing.", `{"prompt":"a secret garden","shape":"square","style":"manga"}`), "field_count_3"},
		{"blank prompt", toolCallStream("Drawing.", `{"prompt":"  ","shape":"square"}`), "prompt_blank"},
		{"long prompt", toolCallStream("Drawing.", `{"prompt":"`+strings.Repeat("secret ", 300)+`","shape":"square"}`), "prompt_too_long_2099"},
		{"prompt not text", toolCallStream("Drawing.", `{"prompt":7,"shape":"square"}`), "prompt_not_string"},
		{"not an object", toolCallStream("Drawing.", `["a secret garden"]`), "arguments_not_object"},
		{"not JSON", toolCallStream("Drawing.", `{"prompt":"a secret garden"`), "arguments_not_json"},
		{"other tool", strings.Replace(valid, "generate_image", "search_web", 1), "tool_name"},
		{"cut off", strings.Replace(valid, `"finish_reason":"tool_calls"`, `"finish_reason":"length"`, 1), "finish_reason_length"},
		{"second call", strings.Replace(valid, `"tool_calls":[{"index":0,"function":{"arguments":`, `"tool_calls":[{"index":1,"function":{"arguments":`, 1), "call_index"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logged := captureLog(t)
			text := diagnosedChat(t, imagePromptConfig(), &imageUpstream{stream: tc.stream}, testRequest)
			if len(imagePromptEvents(t, text)) != 0 || !strings.Contains(text, "The picture request could not be read") {
				t.Fatalf("the call must still be rejected: %s", text)
			}
			if !strings.Contains(text, `\"detail\":\"`+tc.detail+`\"`) {
				t.Fatalf("the trace must say %q: %s", tc.detail, text)
			}
			if !strings.Contains(logged.String(), "picture call rejected: "+tc.detail+"\n") {
				t.Fatalf("the log must say %q: %q", tc.detail, logged.String())
			}
			if strings.Contains(text, "secret") || strings.Contains(logged.String(), "secret") {
				t.Fatalf("the image prompt leaked: %s %s", text, logged.String())
			}
		})
	}
}

func TestARejectedPictureCallIsLoggedWithoutDiagnostics(t *testing.T) {
	logged := captureLog(t)
	_, text := chatThrough(t, imagePromptConfig(), &imageUpstream{stream: toolCallStream("Drawing.", `{"prompt":"a cat","shape":"vertical"}`)}, testRequest)
	if !strings.Contains(text, "The picture request could not be read") || !strings.Contains(logged.String(), "picture call rejected: shape_unknown:vertical\n") {
		t.Fatalf("%s %q", text, logged.String())
	}
}

func TestARejectedPictureCallDuringWebSearchRecordsWhichRuleItBroke(t *testing.T) {
	logged := captureLog(t)
	upstream := &webImageUpstream{planner: stopFixture(10), final: toolCallStream("Drawing.", `{"prompt":"a secret garden","shape":"vertical"}`)}
	text := diagnosedChat(t, webImageConfig(), upstream, webBody("auto"))
	if !strings.Contains(text, `"outcome":"failed","reason":"invalid_image_tool_call"`) || !strings.Contains(text, `\"detail\":\"shape_unknown:vertical\"`) {
		t.Fatalf("%s", text)
	}
	if !strings.Contains(logged.String(), "picture call rejected: shape_unknown:vertical\n") || strings.Contains(text+logged.String(), "secret") {
		t.Fatalf("%s %q", text, logged.String())
	}
}

func TestAnAcceptedPictureCallLogsNothing(t *testing.T) {
	logged := captureLog(t)
	_, text := chatThrough(t, imagePromptConfig(), &imageUpstream{stream: toolCallStream("Drawing.", `{"prompt":"a cat","shape":"square"}`)}, testRequest)
	if len(imagePromptEvents(t, text)) != 1 || strings.Contains(logged.String(), "picture call") {
		t.Fatalf("%s %q", text, logged.String())
	}
}
