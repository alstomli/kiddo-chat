package gateway

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

type recoveryUpstream struct {
	mu                            sync.Mutex
	stream                        string
	check, forced                 any
	streamed, checks, forcedCalls []map[string]any
}

func forcesGenerateImage(payload map[string]any) bool {
	choice, _ := payload["tool_choice"].(map[string]any)
	function, _ := choice["function"].(map[string]any)
	return choice["type"] == "function" && function["name"] == "generate_image"
}

func (u *recoveryUpstream) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/v1/chat/completions" {
		basicUpstream(w, r)
		return
	}
	var payload map[string]any
	_ = json.NewDecoder(r.Body).Decode(&payload)
	u.mu.Lock()
	defer u.mu.Unlock()
	answer := func(fixture any) {
		switch value := fixture.(type) {
		case nil:
			w.WriteHeader(500)
		case string:
			io.WriteString(w, value)
		default:
			json.NewEncoder(w).Encode(value)
		}
	}
	switch {
	case payload["stream"] == true:
		u.streamed = append(u.streamed, payload)
		io.WriteString(w, u.stream)
	case payload["structured_outputs"] != nil:
		u.checks = append(u.checks, payload)
		answer(u.check)
	case forcesGenerateImage(payload):
		u.forcedCalls = append(u.forcedCalls, payload)
		answer(u.forced)
	default:
		json.NewEncoder(w).Encode(stopFixture(10))
	}
}

func (u *recoveryUpstream) counts() (checks, forced int) {
	u.mu.Lock()
	defer u.mu.Unlock()
	return len(u.checks), len(u.forcedCalls)
}

func checkAnswer(word string) any {
	return map[string]any{"choices": []any{map[string]any{"message": map[string]any{"role": "assistant", "content": word}, "finish_reason": "stop"}}, "usage": map[string]int{"completion_tokens": 1}}
}

func forcedPicture(arguments string) any {
	return toolFixture("generate_image", arguments, 20)
}

func lineStream(line string) string {
	return "data: {\"choices\":[{\"delta\":{\"content\":" + jsonString(line) + "}}]}\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
}

func withUsage(stream string, completionTokens string) string {
	return strings.Replace(stream, "data: [DONE]\n\n", "data: {\"choices\":[],\"usage\":{\"completion_tokens\":"+completionTokens+"}}\n\ndata: [DONE]\n\n", 1)
}

func midStreamRejection(line string) string {
	return strings.Replace(toolCallStream(line, `{"prompt":"a cat","shape":"square"}`), `"tool_calls":[{"index":0,"function"`, `"tool_calls":[{"index":1,"function"`, 1)
}

type recoveryPath struct {
	name                    string
	config                  func() Config
	body                    string
	answerBudget            float64
	completed, endedAsToday func(text string) bool
}

func recoveryPaths() []recoveryPath {
	return []recoveryPath{
		{"ordinary chat", imagePromptConfig, testRequest, 128,
			func(text string) bool {
				return strings.HasSuffix(text, "data: [DONE]\n\n") && !strings.Contains(text, `"error"`)
			},
			func(text string) bool { return strings.HasSuffix(text, imageToolFailedStream) }},
		{"web search", webImageConfig, webBody("auto"), 64,
			func(text string) bool {
				return strings.HasSuffix(text, "data: [DONE]\n\n") && !strings.Contains(text, `"error"`) && strings.Contains(text, `"outcome":"completed"`)
			},
			func(text string) bool {
				return strings.HasSuffix(text, interruptedStream) && strings.Contains(text, `"outcome":"failed","reason":"invalid_image_tool_call"`) && !strings.Contains(text, `"outcome":"completed"`)
			}},
	}
}

const recoveredArguments = `{"prompt":"A secret garden behind the red door","shape":"portrait"}`

func assertRecoveredPicture(t *testing.T, path recoveryPath, text string) {
	t.Helper()
	events := imagePromptEvents(t, text)
	if len(events) != 1 || events[0]["prompt"] != "A secret garden behind the red door" || events[0]["width"] != float64(832) || events[0]["height"] != float64(1216) {
		t.Fatalf("want one image-prompt event from the forced call: %s", text)
	}
	if !path.completed(text) {
		t.Fatalf("the reply must end normally, without an error: %s", text)
	}
	if strings.Contains(text, "tool_calls") || strings.Count(text, `"finish_reason":"stop"`) != 1 {
		t.Fatalf("the reply must end with one stop frame and no tool-call frames: %s", text)
	}
}

func TestARejectedPictureCallIsFollowedByOneForcedCallThatDrawsThePicture(t *testing.T) {
	for _, path := range recoveryPaths() {
		for name, stream := range map[string]string{
			"rejected when the call ends": toolCallStream("Drawing your garden.", `{"prompt":7,"shape":"portrait"}`),
			"rejected mid-stream":         midStreamRejection("Drawing your garden."),
		} {
			t.Run(path.name+"/"+name, func(t *testing.T) {
				upstream := &recoveryUpstream{stream: stream, forced: forcedPicture(recoveredArguments)}
				response, text := chatThrough(t, path.config(), upstream, path.body)
				if response.StatusCode != 200 {
					t.Fatalf("%d %s", response.StatusCode, text)
				}
				assertRecoveredPicture(t, path, text)
				line, event := strings.Index(text, "Drawing your garden."), strings.Index(text, "event: image-prompt")
				if line < 0 || line > event {
					t.Fatalf("the streamed sentence stays, ahead of the picture: %s", text)
				}
				if checks, forced := upstream.counts(); checks != 0 || forced != 1 {
					t.Fatalf("a rejected call needs no check and exactly one forced call, got %d checks and %d forced calls", checks, forced)
				}
				call, first := upstream.forcedCalls[0], upstream.streamed[0]
				if call["stream"] != false || call["parallel_tool_calls"] != false || toolNames(call) != "generate_image" {
					t.Fatalf("the forced call is one non-streamed generate_image call: %v", call)
				}
				want := append(append([]any{}, first["messages"].([]any)...), map[string]any{"role": "assistant", "content": "Drawing your garden."})
				if !reflect.DeepEqual(call["messages"], want) {
					t.Fatalf("the forced call carries the same conversation plus the streamed sentence:\n%v\n%v", call["messages"], want)
				}
				if budget, ok := call["max_tokens"].(float64); !ok || budget < 1 || budget > path.answerBudget {
					t.Fatalf("the forced call must stay inside the turn's output budget of %v: %v", path.answerBudget, call["max_tokens"])
				}
			})
		}
	}
}

func TestAForcedCallAfterARejectionWithoutASentenceAddsNoAssistantTurn(t *testing.T) {
	for _, path := range recoveryPaths() {
		upstream := &recoveryUpstream{stream: toolCallStream("", `{"prompt":7,"shape":"square"}`), forced: forcedPicture(recoveredArguments)}
		_, text := chatThrough(t, path.config(), upstream, path.body)
		assertRecoveredPicture(t, path, text)
		if !reflect.DeepEqual(upstream.forcedCalls[0]["messages"], upstream.streamed[0]["messages"]) {
			t.Fatalf("%s: with nothing streamed the forced call carries the conversation unchanged: %v", path.name, upstream.forcedCalls[0]["messages"])
		}
	}
}

func TestAShortReplyThatAnnouncesADrawingWithoutACallGetsItsPicture(t *testing.T) {
	for _, path := range recoveryPaths() {
		t.Run(path.name, func(t *testing.T) {
			upstream := &recoveryUpstream{stream: lineStream("I'm drawing your garden now."), check: checkAnswer("yes"), forced: forcedPicture(recoveredArguments)}
			response, text := chatThrough(t, path.config(), upstream, path.body)
			if response.StatusCode != 200 {
				t.Fatalf("%d %s", response.StatusCode, text)
			}
			assertRecoveredPicture(t, path, text)
			if checks, forced := upstream.counts(); checks != 1 || forced != 1 {
				t.Fatalf("want one check then one forced call, got %d and %d", checks, forced)
			}
			check, first := upstream.checks[0], upstream.streamed[0]
			constraint, _ := check["structured_outputs"].(map[string]any)
			if !reflect.DeepEqual(constraint["choice"], []any{"yes", "no"}) || check["temperature"] != float64(0) || check["stream"] != false {
				t.Fatalf("the check is one non-streamed question answered yes or no: %v", check)
			}
			if budget, ok := check["max_tokens"].(float64); !ok || budget < 1 || budget > 4 {
				t.Fatalf("the check generates a few tokens at most: %v", check["max_tokens"])
			}
			messages := check["messages"].([]any)
			sent := len(first["messages"].([]any))
			if len(messages) != sent+2 || !reflect.DeepEqual(messages[:sent], first["messages"]) || !reflect.DeepEqual(messages[sent], map[string]any{"role": "assistant", "content": "I'm drawing your garden now."}) || messages[sent+1].(map[string]any)["role"] != "user" {
				t.Fatalf("the check asks about the reply at the end of the same conversation: %v", messages)
			}
			want := append(append([]any{}, first["messages"].([]any)...), map[string]any{"role": "assistant", "content": "I'm drawing your garden now."})
			if !reflect.DeepEqual(upstream.forcedCalls[0]["messages"], want) {
				t.Fatalf("the forced call carries the conversation plus the reply, without the check question: %v", upstream.forcedCalls[0]["messages"])
			}
		})
	}
}

func TestAShortReplyThatAnnouncesNoDrawingGetsTheCheckAndNothingElse(t *testing.T) {
	for _, path := range recoveryPaths() {
		stream := lineStream("Paris is the capital of France.")
		quiet := &recoveryUpstream{stream: stream, check: checkAnswer("no")}
		_, text := chatThrough(t, path.config(), quiet, path.body)
		unchecked := path.config()
		unchecked.ImageGenerationEnabled = false
		_, plain := chatThrough(t, unchecked, &recoveryUpstream{stream: stream}, path.body)
		if checks, forced := quiet.counts(); checks != 1 || forced != 0 {
			t.Fatalf("%s: want one check and no forced call, got %d and %d", path.name, checks, forced)
		}
		if withoutRunID(text) != withoutRunID(plain) || len(imagePromptEvents(t, text)) != 0 {
			t.Fatalf("%s: the person must see the reply exactly as without the check:\n%q\n%q", path.name, text, plain)
		}
	}
}

func withoutRunID(text string) string {
	frames := []string{}
	for _, frame := range strings.Split(text, "\n\n") {
		if strings.Contains(frame, `"runId"`) {
			var event map[string]any
			_ = json.Unmarshal(eventData([]byte(frame)), &event)
			delete(event, "runId")
			raw, _ := json.Marshal(event)
			frame = strings.SplitN(frame, "\n", 2)[0] + "\ndata: " + string(raw)
		}
		frames = append(frames, frame)
	}
	return strings.Join(frames, "\n\n")
}

func TestRepliesThatNeedNoRecoveryTriggerNeitherTheCheckNorAForcedCall(t *testing.T) {
	for _, path := range recoveryPaths() {
		notOffered := path.config()
		notOffered.ImageGenerationEnabled = false
		for _, tc := range []struct {
			name, stream string
			config       Config
		}{
			{"long reply", lineStream("I'm drawing it now. " + strings.Repeat("a", 400)), path.config()},
			{"valid call", toolCallStream("Drawing.", `{"prompt":"a cat","shape":"square"}`), path.config()},
			{"reply cut off by the token limit", strings.Replace(lineStream("Drawing"), `"finish_reason":"stop"`, `"finish_reason":"length"`, 1), path.config()},
			{"tool not offered", lineStream("I'm drawing your garden now."), notOffered},
		} {
			upstream := &recoveryUpstream{stream: tc.stream, check: checkAnswer("yes"), forced: forcedPicture(recoveredArguments)}
			_, text := chatThrough(t, tc.config, upstream, path.body)
			if checks, forced := upstream.counts(); checks != 0 || forced != 0 {
				t.Fatalf("%s/%s: got %d checks and %d forced calls: %s", path.name, tc.name, checks, forced, text)
			}
			if strings.Contains(text, "secret garden") {
				t.Fatalf("%s/%s: no recovered picture expected: %s", path.name, tc.name, text)
			}
		}
	}
}

func TestAFailedCheckLeavesTheReplyAsItWas(t *testing.T) {
	for _, path := range recoveryPaths() {
		stream := lineStream("I'm drawing your garden now.")
		_, want := chatThrough(t, path.config(), &recoveryUpstream{stream: stream, check: checkAnswer("no")}, path.body)
		for name, check := range map[string]any{
			"model error":        nil,
			"not JSON":           "data: nonsense\n\n",
			"neither yes nor no": checkAnswer("maybe"),
			"no choices":         map[string]any{"choices": []any{}},
		} {
			upstream := &recoveryUpstream{stream: stream, check: check, forced: forcedPicture(recoveredArguments)}
			_, text := chatThrough(t, path.config(), upstream, path.body)
			if _, forced := upstream.counts(); forced != 0 || withoutRunID(text) != withoutRunID(want) {
				t.Fatalf("%s/%s: the reply must stand unchanged with no forced call (%d made): %q", path.name, name, forced, text)
			}
		}
	}
}

func TestAFailedOrInvalidForcedCallEndsTheTurnAsARejectedCallDoesToday(t *testing.T) {
	cutOff := forcedPicture(recoveredArguments).(map[string]any)
	cutOff["choices"].([]any)[0].(map[string]any)["finish_reason"] = "length"
	twoCalls := forcedPicture(recoveredArguments).(map[string]any)
	message := twoCalls["choices"].([]any)[0].(map[string]any)["message"].(map[string]any)
	message["tool_calls"] = append(message["tool_calls"].([]any), message["tool_calls"].([]any)[0])
	for _, path := range recoveryPaths() {
		for _, first := range []struct {
			name, stream string
			check        any
		}{
			{"after a rejected call", toolCallStream("Drawing.", `{"prompt":7,"shape":"square"}`), nil},
			{"after an announced drawing", lineStream("I'm drawing your garden now."), checkAnswer("yes")},
		} {
			for name, forced := range map[string]any{
				"model error":       nil,
				"not JSON":          "data: nonsense\n\n",
				"no call":           stopFixture(10),
				"invalid arguments": forcedPicture(`{"prompt":"a secret garden","shape":"portrait","seed":4}`),
				"other tool":        toolFixture("search_web", `{"query":"a secret garden"}`, 10),
				"cut off":           cutOff,
				"two calls":         twoCalls,
			} {
				upstream := &recoveryUpstream{stream: first.stream, check: first.check, forced: forced}
				response, text := chatThrough(t, path.config(), upstream, path.body)
				if response.StatusCode != 200 || len(imagePromptEvents(t, text)) != 0 || !path.endedAsToday(text) {
					t.Fatalf("%s/%s/%s: the turn must end as a rejected call ends today: %s", path.name, first.name, name, text)
				}
				if _, calls := upstream.counts(); calls != 1 {
					t.Fatalf("%s/%s/%s: at most one recovery per turn, got %d forced calls", path.name, first.name, name, calls)
				}
			}
		}
	}
}

func TestRecoveryIsLoggedAndTracedWithoutTheImagePrompt(t *testing.T) {
	for _, path := range recoveryPaths() {
		for _, tc := range []struct {
			name, stream  string
			check, forced any
			logged        []string
			recorded      string
		}{
			{"recovered after a rejection", toolCallStream("Drawing.", `{"prompt":"a secret garden","shape":"vertical"}`), nil, forcedPicture(recoveredArguments),
				[]string{"picture call rejected: shape_unknown:vertical\n", "picture call recovered (rejected call)\n"}, `\"outcome\":\"recovered\"`},
			{"recovered after an announcement", lineStream("I'm drawing it now."), checkAnswer("yes"), forcedPicture(recoveredArguments),
				[]string{"picture call recovered (no call)\n"}, `\"outcome\":\"recovered\"`},
			{"recovery failed", toolCallStream("Drawing.", `{"prompt":"a secret garden","shape":"vertical"}`), nil, forcedPicture(`{"prompt":"a secret garden","shape":"portrait","seed":4}`),
				[]string{"picture call rejected: shape_unknown:vertical\n", "picture call recovery failed (rejected call): field_count_3\n"}, `\"detail\":\"field_count_3\"`},
			{"forced call unavailable", lineStream("I'm drawing it now."), checkAnswer("yes"), nil,
				[]string{"picture call recovery failed (no call): model_unavailable\n"}, `\"detail\":\"model_unavailable\"`},
		} {
			t.Run(path.name+"/"+tc.name, func(t *testing.T) {
				logged := captureLog(t)
				upstream := &recoveryUpstream{stream: tc.stream, check: tc.check, forced: tc.forced}
				text := diagnosedChat(t, path.config(), upstream, path.body)
				for _, line := range tc.logged {
					if !strings.Contains(logged.String(), line) {
						t.Fatalf("the log must say %q: %q", line, logged.String())
					}
				}
				if !strings.Contains(text, `\"kind\":\"recovery\"`) || !strings.Contains(text, tc.recorded) || !strings.Contains(text, `\"phase\":\"Picture recovery\"`) {
					t.Fatalf("the trace must record the forced call and its outcome %s: %s", tc.recorded, text)
				}
				if (tc.check != nil) != strings.Contains(text, `\"phase\":\"Picture check\"`) {
					t.Fatalf("the trace shows the check exactly when one was made: %s", text)
				}
				outside := text
				for _, event := range imagePromptEvents(t, text) {
					outside = strings.Replace(outside, string(imagePrompt{event["prompt"].(string), 832, 1216}.event()), "", 1)
				}
				if strings.Contains(outside, "secret") || strings.Contains(logged.String(), "secret") {
					t.Fatalf("the image prompt leaked into the trace or the log: %s %q", outside, logged.String())
				}
			})
		}
	}
}

func TestTheForcedCallSpendsOnlyWhatTheReplyLeftOfTheOutputBudget(t *testing.T) {
	for _, path := range recoveryPaths() {
		rejected := toolCallStream("Drawing.", `{"prompt":7,"shape":"square"}`)
		spent := float64(len("Drawing.") + len(`{"prompt":7,"shape":"square"}`))
		for _, tc := range []struct {
			name, stream string
			check        any
			want         float64
		}{
			{"reported usage after a rejection", withUsage(rejected, "50"), nil, path.answerBudget - 50},
			{"reported usage after the check", withUsage(lineStream("I'm drawing it now."), "9"), checkAnswer("yes"), path.answerBudget - 9 - 4},
			{"no usage reported", rejected, nil, path.answerBudget - spent},
		} {
			upstream := &recoveryUpstream{stream: tc.stream, check: tc.check, forced: forcedPicture(recoveredArguments)}
			_, text := chatThrough(t, path.config(), upstream, path.body)
			if _, forced := upstream.counts(); forced != 1 {
				t.Fatalf("%s/%s: want a forced call: %s", path.name, tc.name, text)
			}
			if got := upstream.forcedCalls[0]["max_tokens"]; got != tc.want {
				t.Fatalf("%s/%s: forced call max_tokens = %v, want %v", path.name, tc.name, got, tc.want)
			}
		}
		spentOut := &recoveryUpstream{stream: withUsage(rejected, "128"), forced: forcedPicture(recoveredArguments)}
		_, text := chatThrough(t, path.config(), spentOut, path.body)
		if _, forced := spentOut.counts(); forced != 0 || !path.endedAsToday(text) {
			t.Fatalf("%s: with the budget spent there is no forced call and the turn ends as today: %s", path.name, text)
		}
	}
}

func TestTheForcedCallWithoutReportedUsageIsCappedForLargeBudgets(t *testing.T) {
	for _, path := range recoveryPaths() {
		body := strings.Replace(path.body, `"max_tokens":128`, `"max_tokens":8192`, 1)
		upstream := &recoveryUpstream{stream: toolCallStream("Drawing.", `{"prompt":7,"shape":"square"}`), forced: forcedPicture(recoveredArguments)}
		chatThrough(t, path.config(), upstream, body)
		if _, forced := upstream.counts(); forced != 1 || upstream.forcedCalls[0]["max_tokens"] != float64(1024) {
			t.Fatalf("%s: want one forced call capped at 1024 tokens: %v", path.name, upstream.forcedCalls)
		}
	}
}

func TestTheForcedCallKeepsTheTurnsAdmissionSlotAndEndsWithTheTurn(t *testing.T) {
	for _, path := range recoveryPaths() {
		t.Run(path.name, func(t *testing.T) {
			started, cancelled := make(chan struct{}), make(chan struct{})
			inner := &recoveryUpstream{stream: toolCallStream("Drawing.", `{"prompt":7,"shape":"square"}`)}
			g, server := testGateway(t, path.config(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				raw, _ := io.ReadAll(r.Body)
				var payload map[string]any
				_ = json.Unmarshal(raw, &payload)
				if r.URL.Path == "/v1/chat/completions" && forcesGenerateImage(payload) {
					close(started)
					<-r.Context().Done()
					close(cancelled)
					return
				}
				r.Body = io.NopCloser(strings.NewReader(string(raw)))
				inner.ServeHTTP(w, r)
			}))
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			response, err := http.DefaultClient.Do(authorizedRequest(ctx, server.URL, path.body))
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			select {
			case <-started:
			case <-time.After(3 * time.Second):
				t.Fatal("the forced call did not start")
			}
			if active := g.admission.snapshot()["activeRequests"]; active != 1 {
				t.Fatalf("the forced call runs inside the turn's admission slot, active = %d", active)
			}
			cancel()
			select {
			case <-cancelled:
			case <-time.After(3 * time.Second):
				t.Fatal("the forced call must end when the turn's context ends")
			}
			deadline := time.Now().Add(3 * time.Second)
			for g.admission.snapshot()["activeRequests"] != 0 {
				if time.Now().After(deadline) {
					t.Fatal("admission slot leaked")
				}
				time.Sleep(time.Millisecond)
			}
		})
	}
}
