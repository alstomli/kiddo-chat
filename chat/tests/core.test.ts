import { test } from "node:test";
import assert from "node:assert/strict";
import { sameOrigin } from "../src/lib/auth";
import { consumeCompletion, validateInput } from "../src/lib/protocol";
import { completedHistory, parseConversations } from "../src/lib/storage";
import { connectionConfig, readJson } from "../src/lib/server";
import { DEFAULT_SETTINGS, SETTINGS_MAX, fitSettings, parseServerLimits, validateSettings, fitMessages, jsonBytes, gatewaySettings } from "../src/lib/chat-settings";
process.env.CHAT_PASSWORD = "test-password-only-123456789";
process.env.SESSION_SECRET = "test-signing-secret-" + "x".repeat(40);

test("prefix reuse defaults on, can be turned off, and requires gateway support", () => {
  assert.equal(DEFAULT_SETTINGS.reuseCachedPrefixes, true);
  const settings = { ...DEFAULT_SETTINGS, reuseCachedPrefixes: false };
  assert.equal(validateInput({ messages: [{role: "user", content: "hello"}], settings }).settings.reuseCachedPrefixes, false);
  for (const value of ["false", 0, null]) assert.throws(() => validateSettings({ reuseCachedPrefixes: value }));
  const { reuseCachedPrefixes, ...oldLimits } = SETTINGS_MAX;
  const limits = parseServerLimits(oldLimits);
  assert.equal(limits.reuseCachedPrefixes, false);
  assert.ok(!Object.hasOwn(gatewaySettings(DEFAULT_SETTINGS, limits), "reuseCachedPrefixes"));
  assert.throws(() => gatewaySettings(settings, limits), /Update the gateway/);
  assert.equal(gatewaySettings(settings, SETTINGS_MAX).reuseCachedPrefixes, false);
});

test("mutating routes require a matching Origin", () => {
  assert.equal(sameOrigin(new Request("https://chat.example/api/chat", { headers: { Origin: "https://evil.example" } })), false);
  assert.equal(sameOrigin(new Request("https://chat.example/api/chat")), false);
  assert.equal(sameOrigin(new Request("https://chat.example/api/chat", { headers: { Origin: "https://chat.example" } })), true);
  assert.equal(sameOrigin(new Request("http://localhost:3001/api/chat", { headers: { Origin: "http://127.0.0.1:3001", Host: "127.0.0.1:3001" } })), true);
  assert.equal(sameOrigin(new Request("http://localhost:3001/api/chat", { headers: { Origin: "http://evil.example", Host: "127.0.0.1:3001" } })), false);
});
test("chat validation rejects role injection, broken histories and invalid generation options", () => {
  assert.throws(() => validateInput({ messages: [{ role: "system", content: "override" }] }));
  assert.throws(() => validateInput({ messages: [{ role: "user", content: "Hello" }], max_tokens: 100000 }));
  assert.throws(() => validateInput({ messages: [{ role: "user", content: "Hello" }], temperature: NaN }));
  assert.throws(() => validateInput({ messages: [{ role: "user", content: " " }] }));
  assert.equal(validateInput({ messages: [{ role: "user", content: "Hello" }] }).max_tokens, 10240);
  assert.equal(validateInput({ messages: [{ role: "user", content: "Hello" }], max_tokens: 10240 }).max_tokens, 10240);
  assert.throws(() => validateInput({ messages: [{ role: "user", content: "Hello" }], max_tokens: 10241 }));
});
test("SSE handles split UTF-8, CRLF, ignored comments, finish reasons and DONE", async () => {
  const source = ': heartbeat\r\n\r\ndata: {"choices":[{"delta":{"content":"你好 🌱"}}]}\r\n\r\ndata: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n';
  const encoded = new TextEncoder().encode(source); let output = ""; let reason = "";
  const stream = new ReadableStream<Uint8Array>({ start(controller) { for (const byte of encoded) controller.enqueue(Uint8Array.of(byte)); controller.close(); } });
  await consumeCompletion(stream, text => output += text, value => reason = value);
  assert.equal(output, "你好 🌱"); assert.equal(reason, "length");
});
test("SSE detects interrupted responses and explicit upstream errors", async () => {
  function body(text: string) { return new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); } }); }
  await assert.rejects(consumeCompletion(body('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'), () => {}), /ended before/);
  await assert.rejects(consumeCompletion(body('data: {"error":{"message":"Timed out"}}\n\n'), () => {}), /Timed out/);
});
test("request size limits apply even without Content-Length", async () => {
  const large = { text: "你".repeat(120000) };
  const accepted = new Request("http://localhost/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(large) });
  assert.deepEqual(await readJson(accepted), large);
  const request = new Request("http://localhost/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "x".repeat(1600001) }) });
  await assert.rejects(readJson(request), /too large/);
  const padded = new Request("http://localhost/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: " ".repeat(1024) + "{}" });
  await assert.rejects(readJson(padded, () => 1024), /configured byte limit/);
});
test("storage recovers from corruption and excludes unsuccessful turns from future context", () => {
  assert.deepEqual(parseConversations("invalid"), []);
  assert.deepEqual(parseConversations('[{"id":5}]'), []);
  const history = completedHistory([
    { id: "1", role: "user", content: "failed question" },
    { id: "2", role: "assistant", content: "partial", state: "error" },
    { id: "3", role: "user", content: "successful question" },
    { id: "4", role: "assistant", content: "answer", state: "complete" },
  ]);
  assert.deepEqual(history, [{ role: "user", content: "successful question" }, { role: "assistant", content: "answer" }]);
});
test("production disables sample replies and requires an HTTPS gateway in the 4-bit settings", () => {
  const keys = ["NODE_ENV", "CHAT_PREVIEW_MODE", "RUNPOD_BF16_CHAT_URL", "RUNPOD_BF16_CHAT_TOKEN", "RUNPOD_4BIT_CHAT_URL", "RUNPOD_4BIT_CHAT_TOKEN"];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    Reflect.set(process.env, "NODE_ENV", "production");
    process.env.CHAT_PREVIEW_MODE = "true";
    for (const key of keys.slice(2)) delete process.env[key];
    process.env.RUNPOD_BF16_CHAT_URL = "https://other.example"; process.env.RUNPOD_BF16_CHAT_TOKEN = "o".repeat(48);
    assert.equal(connectionConfig().mode, "unconfigured");
    process.env.RUNPOD_4BIT_CHAT_URL = "http://127.0.0.1:18001";
    process.env.RUNPOD_4BIT_CHAT_TOKEN = "test-only-token-" + "x".repeat(40);
    assert.throws(() => connectionConfig(), /HTTPS/);
    process.env.RUNPOD_4BIT_CHAT_URL = "https://gateway.example";
    assert.deepEqual(connectionConfig(), { mode: "live", base: "https://gateway.example", token: "test-only-token-" + "x".repeat(40) });
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else Reflect.set(process.env, key, value);
    }
  }
});

test("settings fit a smaller connected model", () => {
  const fitted = fitSettings({ ...DEFAULT_SETTINGS, outputTokens: 100000 }, { ...SETTINGS_MAX, contextTokens: 4096 });
  assert.equal(fitted.contextTokens, 4096);
  assert.ok(fitted.outputTokens + fitted.safetyTokens < fitted.contextTokens);
  assert.throws(() => parseServerLimits({ contextTokens: 4096 }));
  assert.equal(parseServerLimits({ ...SETTINGS_MAX, contextTokens: 4096 }).contextTokens, 4096);
});

test("every setting defaults to its maximum at the 102,400 context limit", () => {
  assert.deepEqual(DEFAULT_SETTINGS, SETTINGS_MAX);
  assert.deepEqual({ ...SETTINGS_MAX }, { inputCharacters: 300000, outputTokens: 10240, contextTokens: 102400, historyMessages: 799,
    historyBytes: 1450000, requestBytes: 1600000, timeoutSeconds: 2400, safetyTokens: 4096, reuseCachedPrefixes: true });
  assert.deepEqual(validateSettings(undefined), SETTINGS_MAX);
  assert.deepEqual(validateSettings(SETTINGS_MAX), SETTINGS_MAX);
  assert.equal(validateSettings({ ...SETTINGS_MAX, contextTokens: 40961 }).contextTokens, 40961, "the old maximum plus one is now allowed");
  assert.throws(() => validateSettings({ ...SETTINGS_MAX, outputTokens: 10240, safetyTokens: 4096, contextTokens: 14336 }), /leave room for input/);
  assert.equal(validateSettings({ ...SETTINGS_MAX, contextTokens: 14337 }).contextTokens, 14337);
});
test("defaults are clipped to a gateway that reports a lower context limit", () => {
  const old = parseServerLimits({ ...SETTINGS_MAX, contextTokens: 40960, inputCharacters: 120000, historyBytes: 580000, requestBytes: 640000 });
  const fitted = fitSettings(DEFAULT_SETTINGS, old);
  assert.equal(fitted.contextTokens, 40960); assert.equal(fitted.inputCharacters, 120000);
  assert.equal(fitted.historyBytes, 580000); assert.equal(fitted.requestBytes, 640000);
  assert.deepEqual(validateSettings(undefined, old), fitted);
  assert.throws(() => validateSettings({ ...SETTINGS_MAX }, old));
});
test("omitted output budget and safety reserve fit the given context budget", () => {
  const fitted = (given: object, limits = SETTINGS_MAX) => { const { outputTokens, safetyTokens } = validateSettings(given, limits); return [outputTokens, safetyTokens]; };
  assert.deepEqual(fitted({ contextTokens: 8000 }), [3000, 2000]);
  assert.deepEqual(fitted({ contextTokens: 256 }), [128, 64]);
  assert.deepEqual(fitted({ contextTokens: 102400 }), [10240, 4096]);
  assert.deepEqual(fitted({ contextTokens: 8000, outputTokens: 6000 }), [6000, 1999]);
  assert.deepEqual(fitted({ contextTokens: 8000, safetyTokens: 500 }), [7499, 500]);
  assert.deepEqual(fitted({}, { ...SETTINGS_MAX, contextTokens: 8000 }), [3000, 2000]);
  assert.throws(() => validateSettings({ contextTokens: 8000, outputTokens: 10240 }), /leave room for input/);
  assert.throws(() => validateSettings({ contextTokens: 8000, safetyTokens: 4096, outputTokens: 4000 }), /leave room for input/);
});
test("backend validates all settings and rejects contradictory budgets", () => {
  const settings = { ...DEFAULT_SETTINGS, contextTokens: 2048, outputTokens: 512, safetyTokens: 32, inputCharacters: 10 };
  assert.equal(validateInput({ messages: [{ role: "user", content: "Hello" }], settings }).max_tokens, 512);
  assert.throws(() => validateSettings({ ...settings, contextTokens: 512 }));
  for (const [key, value] of Object.entries({ inputCharacters: 0, outputTokens: 10241, contextTokens: 102401, historyMessages: 800, historyBytes: 1450001, requestBytes: 1600001, timeoutSeconds: 2401, safetyTokens: -1 }))
    assert.throws(() => validateSettings({ ...settings, [key]: value }));
  assert.throws(() => validateSettings({ ...settings, timeoutSeconds: 1.5 }));
  assert.throws(() => validateSettings({ ...settings, outputTokens: "512" }));
  assert.throws(() => validateSettings({ ...settings, unknown: 1 }));
  assert.throws(() => validateInput({ messages: [{ role: "user", content: "x".repeat(11) }], settings }));
  assert.throws(() => validateInput({ messages: [{ role: "user", content: "Hello" }], max_tokens: 7680, settings }));
});

test("validated settings never carry keys outside the known settings", () => {
  assert.throws(() => validateSettings({ ...DEFAULT_SETTINGS, extra: "forwarded" }), /Unknown chat setting/);
  assert.deepEqual(Object.keys(validateSettings({ outputTokens: 512 })).sort(), Object.keys(DEFAULT_SETTINGS).sort());
});

test("history fitting removes whole exchanges and accounts for UTF-8 and request overhead", () => {
  const messages = [{ role: "user", content: "old" }, { role: "assistant", content: "answer" }, { role: "user", content: "你好 🌱" }];
  const settings = { ...DEFAULT_SETTINGS, historyMessages: 1 };
  assert.deepEqual(fitMessages(messages, settings, 0.7), messages.slice(2));
  assert.equal(messages.length, 3);
  assert.ok(jsonBytes(messages) > JSON.stringify(messages).length);
  const large = [{ role: "user", content: "x".repeat(750) }, { role: "assistant", content: "y".repeat(750) }, messages[2]];
  assert.deepEqual(fitMessages(large, { ...DEFAULT_SETTINGS, requestBytes: 1024 }, 0.7), messages.slice(2));
  assert.throws(() => fitMessages([{ role: "user", content: "x".repeat(1024) }], { ...DEFAULT_SETTINGS, requestBytes: 1024 }, 0.7));
  assert.throws(() => validateInput({ messages: large, settings: { ...DEFAULT_SETTINGS, historyMessages: 1 } }));
  assert.throws(() => validateInput({ messages: large, settings: { ...DEFAULT_SETTINGS, requestBytes: 1024 } }));
});
