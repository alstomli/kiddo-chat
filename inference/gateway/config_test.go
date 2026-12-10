package gateway

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func gatewayEnvironment(t *testing.T) {
	t.Helper()
	tokenFile := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(tokenFile, []byte(strings.Repeat("t", 48)), 0600); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"MODEL_PROFILE", "SERVED_MODEL_NAME", "LORA_ADAPTER_PATH", "VLLM_BASE_MODEL_NAME", "MAX_NUM_SEQS", "CHAT_MAX_CONCURRENT", "CHAT_MAX_WAITING"} {
		t.Setenv(key, "")
		os.Unsetenv(key)
	}
	t.Setenv("CHAT_TOKEN_FILE", tokenFile)
	t.Setenv("CHAT_IMAGE_INPUT_ENABLED", "true")
}

func healthModel(t *testing.T, c Config, alias string) string {
	t.Helper()
	_, server := testGateway(t, c, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"`+alias+`","max_model_len":102400}]}`)
			return
		}
		basicUpstream(w, r)
	}))
	r, _ := http.NewRequest("GET", server.URL+"/health", nil)
	r.Header.Set("Authorization", "Bearer "+c.Token)
	response, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var health struct{ Model string }
	if err := json.NewDecoder(response.Body).Decode(&health); err != nil || response.StatusCode != 200 {
		t.Fatalf("health status %d: %v", response.StatusCode, err)
	}
	return health.Model
}

func TestDefaultConfigServesTheFourBitAlias(t *testing.T) {
	if model := healthModel(t, testConfig(), "qwen-4bit"); model != "qwen-4bit" {
		t.Fatalf("default alias: %q", model)
	}
}

func TestProfileAndAdapterSettingsDoNotChangeTheServedAlias(t *testing.T) {
	for _, tc := range []struct {
		name   string
		values map[string]string
	}{
		{"no settings", nil},
		{"profile 4bit", map[string]string{"MODEL_PROFILE": "4bit"}},
		{"profile bf16", map[string]string{"MODEL_PROFILE": "bf16"}},
		{"profile unknown", map[string]string{"MODEL_PROFILE": "unknown"}},
		{"adapter settings", map[string]string{"MODEL_PROFILE": "bf16", "LORA_ADAPTER_PATH": "fixture-adapter", "VLLM_BASE_MODEL_NAME": "qwen-bf16-base"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gatewayEnvironment(t)
			for key, value := range tc.values {
				t.Setenv(key, value)
			}
			c, err := ConfigFromEnv()
			if err != nil {
				t.Fatalf("settings must be accepted and ignored: %v", err)
			}
			if model := healthModel(t, c, "qwen-4bit"); model != "qwen-4bit" {
				t.Fatalf("served alias: %q", model)
			}
		})
	}
}

func TestServedModelNameOverridesTheDefaultAlias(t *testing.T) {
	gatewayEnvironment(t)
	t.Setenv("SERVED_MODEL_NAME", "custom-alias")
	c, err := ConfigFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if model := healthModel(t, c, "custom-alias"); model != "custom-alias" {
		t.Fatalf("served alias: %q", model)
	}
}

func TestEnvironmentFollowsEngineConcurrencyAndImageSetting(t *testing.T) {
	gatewayEnvironment(t)
	t.Setenv("MAX_NUM_SEQS", "5")
	c, err := ConfigFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if !c.ImageInput || c.Concurrency != 5 || c.QueueLimit != 15 {
		t.Fatalf("admission must follow the engine and keep image input: %+v", c)
	}
	g, err := New(c)
	if err != nil {
		t.Fatal(err)
	}
	g.Close()
}

func TestBoundedCapacityEnvironment(t *testing.T) {
	token := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(token, []byte(strings.Repeat("t", 48)), 0600); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"MAX_NUM_SEQS", "CHAT_MAX_CONCURRENT", "CHAT_MAX_WAITING", "CHAT_RATE_LIMIT_PER_MINUTE", "CHAT_USER_MAX_CONCURRENT", "CHAT_USER_MAX_WAITING", "CHAT_USER_RATE_LIMIT_PER_MINUTE"} {
		t.Setenv(key, "")
		os.Unsetenv(key)
	}
	t.Setenv("CHAT_TOKEN_FILE", token)
	cases := []struct {
		name                  string
		values                map[string]string
		active, waiting, rate int
		bad                   bool
	}{
		{"fallback", nil, 2, 6, 20, false},
		{"engine 3 sets slots", map[string]string{"MAX_NUM_SEQS": "3"}, 3, 9, 20, false},
		{"engine 4 sets slots", map[string]string{"MAX_NUM_SEQS": "4"}, 4, 12, 20, false},
		{"engine 5 sets slots", map[string]string{"MAX_NUM_SEQS": "5"}, 5, 15, 20, false},
		{"engine 6 sets slots", map[string]string{"MAX_NUM_SEQS": "6"}, 6, 18, 20, false},
		{"engine 8 sets slots", map[string]string{"MAX_NUM_SEQS": "8"}, 8, 24, 20, false},
		{"explicit active sets waiting", map[string]string{"MAX_NUM_SEQS": "8", "CHAT_MAX_CONCURRENT": "4"}, 4, 12, 20, false},
		{"production", map[string]string{"MAX_NUM_SEQS": "8", "CHAT_MAX_CONCURRENT": "8", "CHAT_MAX_WAITING": "24", "CHAT_RATE_LIMIT_PER_MINUTE": "80"}, 8, 24, 80, false},
		{"no wait", map[string]string{"CHAT_MAX_WAITING": "0", "CHAT_USER_MAX_WAITING": "0"}, 2, 0, 20, false},
	}
	for _, key := range []string{"MAX_NUM_SEQS", "CHAT_MAX_CONCURRENT", "CHAT_MAX_WAITING", "CHAT_RATE_LIMIT_PER_MINUTE", "CHAT_USER_MAX_CONCURRENT", "CHAT_USER_MAX_WAITING", "CHAT_USER_RATE_LIMIT_PER_MINUTE"} {
		for _, value := range []string{"", "-1", "1.5", "+2", " 2", "1_0", "81"} {
			cases = append(cases, struct {
				name                  string
				values                map[string]string
				active, waiting, rate int
				bad                   bool
			}{key + "=" + value, map[string]string{key: value}, 0, 0, 0, true})
		}
	}
	for _, values := range []map[string]string{
		{"MAX_NUM_SEQS": "0"}, {"MAX_NUM_SEQS": "1"}, {"MAX_NUM_SEQS": "9"}, {"CHAT_MAX_CONCURRENT": "0"},
		{"MAX_NUM_SEQS": "2", "CHAT_MAX_CONCURRENT": "8"}, {"MAX_NUM_SEQS": "8", "CHAT_MAX_CONCURRENT": "9"},
		{"CHAT_MAX_WAITING": "25"}, {"CHAT_RATE_LIMIT_PER_MINUTE": "0"},
	} {
		cases = append(cases, struct {
			name                  string
			values                map[string]string
			active, waiting, rate int
			bad                   bool
		}{"bounds", values, 0, 0, 0, true})
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for key, value := range tc.values {
				t.Setenv(key, value)
			}
			c, err := ConfigFromEnv()
			if tc.bad {
				if err == nil {
					t.Fatal("invalid capacity accepted")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if c.Concurrency != tc.active || c.QueueLimit != tc.waiting || c.RateLimit != tc.rate {
				t.Fatalf("unexpected limits: %+v", c)
			}
			if c.UserConcurrency != 1 || c.UserRateLimit != 6 || (tc.waiting > 0 && c.UserQueueLimit != 1) {
				t.Fatal("account defaults changed")
			}
		})
	}
}

func TestImageGenerationSwitchIsOffUnlessTheEnvironmentSaysTrue(t *testing.T) {
	for value, want := range map[string]bool{"": false, "false": false, "1": false, "true": true} {
		t.Run(value, func(t *testing.T) {
			gatewayEnvironment(t)
			t.Setenv("CHAT_IMAGE_GENERATION_ENABLED", value)
			c, err := ConfigFromEnv()
			if err != nil {
				t.Fatal(err)
			}
			if c.ImageGenerationEnabled != want {
				t.Fatalf("CHAT_IMAGE_GENERATION_ENABLED=%q gave %v", value, c.ImageGenerationEnabled)
			}
		})
	}
}
