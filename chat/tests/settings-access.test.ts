import assert from "node:assert/strict";
import { test } from "node:test";
import { requestAuthenticated, requestPrincipal } from "../src/lib/auth";
import { canUseAdvancedSettings, inputForAccess, settingsForAccess } from "../src/lib/settings-access";
import { DEFAULT_SETTINGS, SETTINGS_MAX, fitSettings, type ChatSettings } from "../src/lib/chat-settings";
import { parseModelSettings } from "../src/lib/chat-settings";
import { validateInput } from "../src/lib/protocol";
import { DIAGNOSTICS_HEADER } from "../src/lib/diagnostics";
import { POST } from "../src/app/api/chat/route";
import { GET } from "../src/app/api/status/route";
import { adminIds, authResponse, cookieHeader, issueSession, user } from "./auth-fixture";

const messages = [{ role: "user", content: "Hello" }];
const sse = 'data: {"choices":[{"delta":{"content":"fixture"}}]}\n\ndata: [DONE]\n\n';
const smallLimits: ChatSettings = { inputCharacters: 50, outputTokens: 512, contextTokens: 2048,
  historyMessages: 3, historyBytes: 1500, requestBytes: 2400, timeoutSeconds: 20, safetyTokens: 16, reuseCachedPrefixes: true };

async function gatewayFixture(run: (fixture: {
  auth: Parameters<typeof authResponse>[2]; limits: ChatSettings;
  calls: { url: string; headers: Headers; body?: ReturnType<typeof validateInput> }[];
  request: (body?: object, headers?: Record<string, string>, cookieUserId?: string) => Request;
}) => Promise<void>) {
  const savedEnv = { ...process.env }; const savedFetch = globalThis.fetch;
  Object.assign(process.env, { NODE_ENV: "production",
    RUNPOD_4BIT_CHAT_URL: "https://four.example", RUNPOD_4BIT_CHAT_TOKEN: "f".repeat(48), CHAT_DIAGNOSTICS_ENABLED: "true" });
  const initialAuth: Parameters<typeof authResponse>[2] = {};
  const initialCalls: { url: string; headers: Headers; body?: ReturnType<typeof validateInput> }[] = [];
  const fixture = { auth: initialAuth, limits: { ...SETTINGS_MAX }, calls: initialCalls,
    request: (body: object = {}, headers: Record<string, string> = {}, cookieUserId = user.id) => new Request("https://chat.example/api/chat", {
      method: "POST", headers: { Origin: "https://chat.example", Cookie: cookieHeader(issueSession(cookieUserId)), "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ messages, ...body }),
    }),
  };
  globalThis.fetch = async (input, init) => {
    const auth = authResponse(input, init, fixture.auth); if (auth) return auth;
    const url = String(input); const headers = new Headers(init?.headers);
    fixture.calls.push({ url, headers, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith("/health")) return Response.json({ ready: true, model: "qwen-4bit",
      settingsVersion: 1, accountQuotaVersion: 1, accountQuotasEnforced: true, limits: fixture.limits, diagnosticsVersion: 1 });
    return new Response(sse);
  };
  try { await run(fixture); }
  finally {
    globalThis.fetch = savedFetch;
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
  }
}

test("only the two verified account IDs grant advanced access; metadata, headers and cached identity cannot", async () => {
  assert.equal(canUseAdvancedSettings(user.id), false);
  for (const id of adminIds) assert.equal(canUseAdvancedSettings(id), true);
  await gatewayFixture(async fixture => {
    const request = fixture.request({}, { "X-User-Id": adminIds[0], "X-Admin": "true" }, adminIds[0]);
    fixture.auth = { userMetadata: { role: "admin", canUseAdvancedSettings: true, id: adminIds[0] } };
    assert.deepEqual(await requestPrincipal(request), { userId: user.id, canUseAdvancedSettings: false });
    assert.equal(await requestAuthenticated(request), true);
    for (const id of adminIds) {
      fixture.auth = { userId: id };
      assert.deepEqual(await requestPrincipal(request), { userId: id, canUseAdvancedSettings: true });
      for (const rejected of [{ confirmed: false }, { google: false }, { active: false }, { invalid: true }]) {
        fixture.auth = { userId: id, ...rejected };
        assert.equal(await requestPrincipal(request), null);
        assert.equal(await requestAuthenticated(request), false);
      }
    }
  });
});

test("restored preferences cannot override normal account defaults", () => {
  const preferences = parseModelSettings(JSON.stringify({ "4bit": { ...DEFAULT_SETTINGS, outputTokens: 256, reuseCachedPrefixes: false } }));
  assert.deepEqual(settingsForAccess(preferences, false, smallLimits), fitSettings(DEFAULT_SETTINGS, smallLimits));
  assert.equal(settingsForAccess(preferences, false).reuseCachedPrefixes, true);
  assert.equal(settingsForAccess(preferences, true).outputTokens, 256);
});

test("normal crafted requests replace every restricted field and fit defaults to gateway limits", async () => {
  await gatewayFixture(async fixture => {
    fixture.limits = smallLimits;
    const expected = fitSettings(DEFAULT_SETTINGS, smallLimits);
    for (const settings of [null, "forged", [], { unknown: true }, { ...SETTINGS_MAX, reuseCachedPrefixes: false },
      { inputCharacters: -1, outputTokens: "bad", timeoutSeconds: 0, safetyTokens: Infinity }]) {
      for (const model of [undefined, "4bit"]) {
        const response = await POST(fixture.request({ model, settings, max_tokens: "forged",
          canUseAdvancedSettings: true, isAdmin: true, userId: adminIds[0], temperature: 1.2 }));
        assert.equal(response.status, 200, await response.clone().text()); await response.text();
        const sent = fixture.calls.at(-1)!.body!;
        const effective = sent.settings;
        assert.deepEqual({ ...effective, timeoutSeconds: expected.timeoutSeconds }, expected);
        assert.ok(effective.timeoutSeconds <= expected.timeoutSeconds && effective.timeoutSeconds >= expected.timeoutSeconds - 1);
        assert.equal(sent.max_tokens, expected.outputTokens);
        assert.equal(Object.hasOwn(sent, "model"), false); assert.equal(sent.temperature, 1.2);
        assert.equal(fixture.calls.at(-1)!.headers.get("X-Chat-User-Id"), user.id);
        assert.equal(Object.hasOwn(sent, "isAdmin"), false);
      }
    }
    for (const settings of [undefined, { outputTokens: 128, inputCharacters: 1 }]) {
      const response = await POST(fixture.request({ settings, max_tokens: 10240 }));
      assert.equal(response.status, 200); await response.text();
      assert.equal(fixture.calls.at(-1)!.body!.max_tokens, expected.outputTokens);
    }
    const sentCount = fixture.calls.filter(call => call.body).length;
    for (const body of [{ messages: [{ role: "user", content: "x".repeat(51) }] },
      { messages: [messages[0], { role: "assistant", content: "reply" }, messages[0], { role: "assistant", content: "reply" }, messages[0]] },
      { temperature: 2 }, { docsMode: false }]) assert.equal((await POST(fixture.request(body))).status, 400);
    assert.equal(fixture.calls.filter(call => call.body).length, sentCount);
    fixture.limits = { ...smallLimits, reuseCachedPrefixes: false };
    const response = await POST(fixture.request({ settings: { reuseCachedPrefixes: false } }));
    assert.equal(response.status, 200); await response.text();
    assert.equal(Object.hasOwn(fixture.calls.at(-1)!.body!.settings, "reuseCachedPrefixes"), false, "Old gateways keep their default prefix reuse behavior");
    const before = fixture.calls.length;
    assert.equal((await POST(fixture.request({ ignored: "x".repeat(SETTINGS_MAX.requestBytes) }))).status, 400);
    assert.equal(fixture.calls.length, before, "Raw oversized JSON must not reach a gateway");
  });
});

test("accounts without advanced access receive the maximum defaults and send them", async () => {
  assert.equal(settingsForAccess({ ...DEFAULT_SETTINGS, contextTokens: 2048 }, false).contextTokens, 102400);
  assert.deepEqual(settingsForAccess({ ...DEFAULT_SETTINGS, outputTokens: 256 }, false), SETTINGS_MAX);
  await gatewayFixture(async fixture => {
    const response = await POST(fixture.request({ settings: { ...DEFAULT_SETTINGS, contextTokens: 2048, outputTokens: 256 } }));
    assert.equal(response.status, 200); await response.text();
    const sent = fixture.calls.at(-1)!.body!;
    assert.deepEqual({ ...sent.settings, timeoutSeconds: SETTINGS_MAX.timeoutSeconds }, SETTINGS_MAX);
    assert.equal(sent.settings.contextTokens, 102400); assert.equal(sent.max_tokens, 10240);
  });
});

test("normal requests that still carry an adapter choice are refused before the gateway", async () => {
  await gatewayFixture(async fixture => {
    for (const useAdapter of [true, false, "false", null]) assert.equal((await POST(fixture.request({ useAdapter }))).status, 400);
    assert.equal(fixture.calls.filter(call => call.body).length, 0);
  });
});

test("normal diagnostics requests are denied and status remains unavailable despite stale admin cookie", async () => {
  await gatewayFixture(async fixture => {
    const headers = { [DIAGNOSTICS_HEADER]: "1", "X-Admin": "true" };
    assert.equal((await POST(fixture.request({ canUseAdvancedSettings: true }, headers, adminIds[0]))).status, 403);
    assert.equal(fixture.calls.length, 0);
    const request = fixture.request({}, {}, adminIds[0]);
    const status = await GET(new Request("https://chat.example/api/status", { headers: request.headers }));
    assert.equal(status.headers.get("Cache-Control"), "no-store");
    const body = await status.json();
    assert.equal(body.diagnosticsAvailable, false); assert.equal(body.diagnosticsVersion, 0);
  });
});

test("both admins preserve numeric, prefix and diagnostic controls with strict validation", async () => {
  await gatewayFixture(async fixture => {
    for (const userId of adminIds) {
      fixture.auth = { userId };
      const settings = { ...DEFAULT_SETTINGS, outputTokens: 512, timeoutSeconds: 30, reuseCachedPrefixes: false };
      const response = await POST(fixture.request({ settings, max_tokens: 512 }, { [DIAGNOSTICS_HEADER]: "1" }, userId));
      assert.equal(response.status, 200); await response.text();
      const sent = fixture.calls.at(-1);
      assert.ok(sent?.body, "the gateway should have received the chat request");
      const sentBody = sent.body;
      const effectiveSettings = sentBody.settings;
      assert.deepEqual({ ...effectiveSettings, timeoutSeconds: settings.timeoutSeconds }, settings);
      assert.ok(effectiveSettings.timeoutSeconds <= 30 && effectiveSettings.timeoutSeconds >= 29);
      assert.equal(sent.headers.get("X-Chat-User-Id"), userId);
      assert.equal(sentBody.max_tokens, 512); assert.equal(sent.headers.get(DIAGNOSTICS_HEADER), "1");
      const status = await GET(new Request("https://chat.example/api/status", { headers: fixture.request({}, {}, userId).headers }));
      assert.equal((await status.json()).diagnosticsAvailable, true);
      const before = fixture.calls.filter(call => call.body).length;
      for (const body of [{ settings: null }, { settings: { unknown: true } }, { settings, max_tokens: 256 },
        { useAdapter: false }, { model: "bf16" }, { settings: { ...settings, outputTokens: 10241 } }]) {
        assert.equal((await POST(fixture.request(body, {}, userId))).status, 400);
      }
      fixture.limits = smallLimits;
      assert.equal((await POST(fixture.request({ settings }, {}, userId))).status, 400);
      assert.equal(fixture.calls.filter(call => call.body).length, before);
      fixture.limits = { ...SETTINGS_MAX };
    }
  });
});

test("normal policy leaves regular message validation in force", () => {
  assert.throws(() => validateInput(inputForAccess({ messages, docsPassages: [] }, false)), /removed/);
  assert.throws(() => validateInput(inputForAccess({ messages, model: "unknown" }, false)), /reload the page/i);
  assert.throws(() => validateInput(inputForAccess({ messages, temperature: "hot" }, false)), /Temperature/);
});
