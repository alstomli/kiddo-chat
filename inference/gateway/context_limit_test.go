package gateway

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

func upstreamServing(contextLimit int) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			fmt.Fprintf(w, `{"data":[{"id":"qwen-4bit","max_model_len":%d}]}`, contextLimit)
			return
		}
		basicUpstream(w, r)
	})
}

func healthLimits(t *testing.T, engineContext int) map[string]any {
	t.Helper()
	_, server := testGateway(t, testConfig(), upstreamServing(engineContext))
	r, _ := http.NewRequest("GET", server.URL+"/health", nil)
	r.Header.Set("Authorization", "Bearer "+strings.Repeat("t", 32))
	response, e := http.DefaultClient.Do(r)
	if e != nil {
		t.Fatal(e)
	}
	defer response.Body.Close()
	var health struct {
		Limits map[string]any `json:"limits"`
	}
	if e := json.NewDecoder(response.Body).Decode(&health); e != nil {
		t.Fatal(e)
	}
	return health.Limits
}

func TestLimitsReportTheContextLimitOrTheLowerEngineLimit(t *testing.T) {
	if got := healthLimits(t, 102400)["contextTokens"]; got != float64(102400) {
		t.Fatalf("engine at the limit: %v", got)
	}
	if got := healthLimits(t, 65536)["contextTokens"]; got != float64(65536) {
		t.Fatalf("engine below the limit: %v", got)
	}
	if got := healthLimits(t, 262144)["contextTokens"]; got != float64(102400) {
		t.Fatalf("engine above the limit: %v", got)
	}
	limits := healthLimits(t, 102400)
	for k, want := range map[string]float64{"inputCharacters": 300000, "historyBytes": 1450000, "requestBytes": 1600000, "historyMessages": 799, "outputTokens": 10240, "timeoutSeconds": 2400, "safetyTokens": 4096} {
		if limits[k] != want {
			t.Fatalf("%s: %v, want %v", k, limits[k], want)
		}
	}
}

func chatStatus(t *testing.T, url, body string) int {
	t.Helper()
	response, e := http.DefaultClient.Do(authorizedRequest(context.Background(), url, body))
	if e != nil {
		t.Fatal(e)
	}
	defer response.Body.Close()
	io.Copy(io.Discard, response.Body)
	return response.StatusCode
}

func TestRequestBodyCapIs1600000Bytes(t *testing.T) {
	_, server := testGateway(t, testConfig(), upstreamServing(102400))
	padded := func(n int) string { return testRequest + strings.Repeat(" ", n-len(testRequest)) }
	if got := chatStatus(t, server.URL, padded(1600000)); got != 200 {
		t.Fatalf("1,600,000 bytes: status %d", got)
	}
	if got := chatStatus(t, server.URL, padded(1600001)); got != 413 {
		t.Fatalf("1,600,001 bytes: status %d", got)
	}
}

func TestMessageLimitIs300000Characters(t *testing.T) {
	_, server := testGateway(t, testConfig(), upstreamServing(102400))
	message := func(n int) string {
		return `{"messages":[{"role":"user","content":"` + strings.Repeat("a", n) + `"}],"max_tokens":128,"stream":true}`
	}
	if got := chatStatus(t, server.URL, message(300000)); got != 200 {
		t.Fatalf("300,000 characters: status %d", got)
	}
	if got := chatStatus(t, server.URL, message(300001)); got != 400 {
		t.Fatalf("300,001 characters: status %d", got)
	}
}

func TestBudgetAboveTheContextLimitIsRefused(t *testing.T) {
	_, server := testGateway(t, testConfig(), upstreamServing(102400))
	with := func(budget int) string {
		return fmt.Sprintf(`{"messages":[{"role":"user","content":"hello"}],"max_tokens":128,"stream":true,"settings":{"contextTokens":%d,"outputTokens":128}}`, budget)
	}
	if got := chatStatus(t, server.URL, with(102400)); got != 200 {
		t.Fatalf("budget at the limit: status %d", got)
	}
	if got := chatStatus(t, server.URL, with(102401)); got != 400 {
		t.Fatalf("budget above the limit: status %d", got)
	}
	_, small := testGateway(t, testConfig(), upstreamServing(65536))
	if got := chatStatus(t, small.URL, with(102400)); got != 400 {
		t.Fatalf("budget above the engine's limit: status %d", got)
	}
}

func TestRequestsWithoutSettingsGetTheMaximums(t *testing.T) {
	for _, tc := range []struct {
		name    string
		value   any
		present bool
	}{{"absent", nil, false}, {"empty", map[string]any{}, true}} {
		s, e := validateSettings(tc.value, tc.present, 102400)
		if e != nil {
			t.Fatal(tc.name, e)
		}
		want := map[string]int{"contextTokens": 102400, "outputTokens": 10240, "safetyTokens": 4096, "inputCharacters": 300000, "historyBytes": 1450000, "requestBytes": 1600000, "historyMessages": 799, "timeoutSeconds": 2400}
		for k, n := range want {
			if s.ints[k] != n {
				t.Fatalf("%s: %s = %d, want %d", tc.name, k, s.ints[k], n)
			}
		}
	}
	if s, e := validateSettings(nil, false, 65536); e != nil || s.ints["contextTokens"] != 65536 {
		t.Fatalf("engine below the limit: %v %v", s.ints, e)
	}
}
