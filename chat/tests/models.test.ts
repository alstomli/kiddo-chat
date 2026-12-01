import { test } from "node:test";
import assert from "node:assert/strict";
import { adminIds, authResponse, cookieHeader, issueSession } from "./auth-fixture";
import { POST } from "../src/app/api/chat/route";
import { GET } from "../src/app/api/status/route";
import { MODELS } from "../src/lib/models";
import { DEFAULT_SETTINGS, SETTINGS_MAX } from "../src/lib/chat-settings";
import { DIAGNOSTICS_HEADER } from "../src/lib/diagnostics";

const RELOAD = /reload the page/i;
const requestId = "c".repeat(32);
const summary = { version: 1, requestId, model: "qwen-4bit", inputTokensBefore: 10, inputTokensAfter: 10, lastCountedInputTokens: 10, outputBudget: 7680, safetyReserve: 32, contextBudget: 40960, gatewayTrimmedMessages: 0, reuseCachedPrefixes: true };
const todayHealth = { ready: true, model: "qwen-4bit", settingsVersion: 1, accountQuotaVersion: 1, accountQuotasEnforced: true,
  limits: SETTINGS_MAX, diagnosticsVersion: 1, adapterToggleVersion: 1, adapterToggleAvailable: false,
  webSearchVersion: 1, webSearchAvailable: true, webSearch: { models: [{ model: "qwen-4bit", useAdapter: false, available: true, reason: "ready" }] } };
const { adapterToggleVersion: _version, adapterToggleAvailable: _available, ...withoutAdapterFields } = todayHealth;
const newHealth = { ...withoutAdapterFields, webSearch: { models: [{ model: "qwen-4bit", available: true, reason: "ready" }] } };

function traceFrames(effective: Record<string, unknown>) {
  const entry = { phase: "Chat", kind: "request", payload: { sent: { model: "qwen-4bit", messages: [{ role: "user", content: "hello" }], max_tokens: 7680, temperature: 0.7, stream: true }, effective } };
  return `event: chat-trace\ndata: ${JSON.stringify({ version: 1, requestId, sequence: 1, record: 1, data: JSON.stringify(entry), last: true })}\n\n`
    + `event: chat-trace-end\ndata: ${JSON.stringify({ version: 1, requestId, sequence: 2, records: 1, complete: true, reason: "completed" })}\n\n`;
}

type GatewayCall = { url: string; body: Record<string, unknown> | null; token: string | null };
type Gateway = { health: Record<string, unknown>; trace: string; calls: GatewayCall[] };
async function withGateway(run: (gateway: Gateway) => Promise<void>) {
  const saved = { ...process.env }; const fetcher = globalThis.fetch;
  const gateway: Gateway = { health: { ...todayHealth }, trace: "", calls: [] };
  try {
    Object.assign(process.env, { NODE_ENV: "production", CHAT_PREVIEW_MODE: "false", CHAT_DIAGNOSTICS_ENABLED: "true",
      RUNPOD_4BIT_CHAT_URL: "https://four.example", RUNPOD_4BIT_CHAT_TOKEN: "f".repeat(48) });
    globalThis.fetch = async (input, init) => {
      const auth = authResponse(input, init, { userId: adminIds[0] }); if (auth) return auth;
      const url = String(input); assert.ok(url.startsWith("https://four.example/"), `unexpected destination ${url}`);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      gateway.calls.push({ url, body, token: new Headers(init?.headers).get("Authorization") });
      if (url.endsWith("/health")) return Response.json(gateway.health);
      const web = body?.webSearch ? 'event: web-complete\ndata: {"version":1,"runId":"run","sequence":1,"outcome":"completed"}\n\n' : "";
      return new Response(`${gateway.trace}${web}data: {"choices":[{"delta":{"content":"4bit fixture"}}]}\n\ndata: [DONE]\n\n`, { headers: {
        "Content-Type": "text/event-stream", ...(body?.webSearch ? { "X-Chat-Web-Search": "1" } : {}),
        ...(gateway.trace ? { [DIAGNOSTICS_HEADER]: JSON.stringify(summary) } : {}) } });
    };
    await run(gateway);
  } finally {
    globalThis.fetch = fetcher;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}
const headers = () => ({ Origin: "https://chat.example", Cookie: cookieHeader(issueSession(adminIds[0])).split(";")[0], "Content-Type": "application/json" });
const chat = (extra: Record<string, unknown> = {}, extraHeaders: Record<string, string> = {}) => POST(new Request("https://chat.example/api/chat", { method: "POST",
  headers: { ...headers(), ...extraHeaders }, body: JSON.stringify({ messages: [{ role: "user", content: "hello" }], settings: DEFAULT_SETTINGS, ...extra }) }));
const status = async (query = "") => (await GET(new Request(`https://chat.example/api/status${query}`, { headers: headers() }))).json();

test("the Chat app knows one model, the 4-bit base behind the qwen-4bit alias", () => {
  assert.deepEqual(MODELS.map(model => [model.id, model.label, model.alias]), [["4bit", "Qwen3.8-27B-4bit", "qwen-4bit"]]);
});

test("a stale tab naming an adapter choice or another model is asked to reload, and nothing reaches the gateway", async () => {
  await withGateway(async gateway => {
    for (const stale of [{ useAdapter: true }, { useAdapter: false }, { useAdapter: null }, { model: "bf16" }, { model: "bf16", useAdapter: false },
      { model: "qwen-4bit" }, { model: null }, { model: 4 }, { model: "4bit", useAdapter: false }]) {
      const response = await chat(stale);
      assert.equal(response.status, 400, JSON.stringify(stale));
      assert.match((await response.json()).error, RELOAD);
    }
    assert.equal(gateway.calls.length, 0, "a refused request must not reach the gateway");
  });
});

test("a model of 4bit from an older tab is accepted and ignored; no model or useAdapter is forwarded", async () => {
  await withGateway(async gateway => {
    for (const extra of [{}, { model: "4bit" }]) {
      const response = await chat({ ...extra, base: "https://attacker.example", token: "never use" });
      assert.equal(response.status, 200); assert.match(await response.text(), /4bit fixture/);
      const sent = gateway.calls.at(-1)!;
      assert.equal(sent.url, "https://four.example/v1/chat/completions"); assert.equal(sent.token, "Bearer " + "f".repeat(48));
      for (const key of ["model", "useAdapter", "base", "token"]) assert.equal(Object.hasOwn(sent.body ?? {}, key), false, `${key} must not be forwarded`);
    }
  });
});

test("gateway health is accepted with and without the old adapter fields, so the Chat app can ship first", async () => {
  await withGateway(async gateway => {
    for (const health of [todayHealth, newHealth]) {
      gateway.health = health;
      const body = await status();
      assert.equal(body.ready, true); assert.equal(body.webSearchAvailable, true);
      assert.equal(body.webSearchModel?.available, true, "web search stays on for the 4-bit base");
      assert.equal(Object.hasOwn(body, "adapterToggleAvailable"), false);
      const response = await chat();
      assert.equal(response.status, 200); await response.text();
      assert.deepEqual(gateway.calls.at(-1)!.body?.webSearch, { version: 1, mode: "auto" });
    }
  });
});

test("an adapter-only web search entry does not turn on web search for the base", async () => {
  await withGateway(async gateway => {
    gateway.health = { ...todayHealth, webSearch: { models: [{ model: "qwen-4bit", useAdapter: true, available: true }] } };
    const response = await chat();
    assert.equal(response.status, 200); await response.text();
    assert.equal(gateway.calls.at(-1)!.body?.webSearch, undefined);
  });
});

test("request traces are accepted with and without effective.useAdapter", async () => {
  await withGateway(async gateway => {
    for (const effective of [{ useAdapter: false, settings: { outputTokens: 7680 }, reuseCachedPrefixes: true }, { settings: { outputTokens: 7680 }, reuseCachedPrefixes: true }]) {
      gateway.trace = traceFrames(effective);
      const response = await chat({}, { [DIAGNOSTICS_HEADER]: "1" });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.match(text, /chat-trace-end/); assert.match(text, /4bit fixture/);
    }
    gateway.trace = traceFrames({ useAdapter: "no", settings: {}, reuseCachedPrefixes: true });
    const response = await chat({}, { [DIAGNOSTICS_HEADER]: "1" });
    await assert.rejects(response.text(), "a malformed adapter field still fails trace validation");
  });
});

test("the status route takes no model parameter and still requires the qwen-4bit alias", async () => {
  await withGateway(async gateway => {
    gateway.health = newHealth;
    for (const query of ["", "?model=bf16", "?model=other"]) {
      const body = await status(query);
      assert.equal(body.ready, true, query); assert.equal(body.model, "4bit");
    }
    for (const alias of ["qwen-bf16", "qwen", undefined]) {
      gateway.health = { ...newHealth, model: alias };
      assert.equal((await status()).ready, false);
      const before = gateway.calls.filter(call => call.body).length;
      assert.notEqual((await chat()).status, 200);
      assert.equal(gateway.calls.filter(call => call.body).length, before, "an unverified alias must not receive the chat");
    }
  });
});

test("only the RUNPOD_4BIT_CHAT settings connect the gateway", async () => {
  await withGateway(async gateway => {
    delete process.env.RUNPOD_4BIT_CHAT_TOKEN;
    Object.assign(process.env, { RUNPOD_BF16_CHAT_URL: "https://four.example", RUNPOD_BF16_CHAT_TOKEN: "b".repeat(48) });
    assert.equal((await chat()).status, 503);
    assert.equal((await status()).mode, "unconfigured");
    assert.equal(gateway.calls.length, 0);
  });
});

test("cancelling a reply aborts its upstream", async () => {
  await withGateway(async gateway => {
    gateway.health = { ...newHealth, webSearchAvailable: false, webSearch: undefined };
    let upstreamSignal: AbortSignal | null | undefined; let cancelled = false;
    const fixture = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      if (String(input).endsWith("/v1/chat/completions")) {
        upstreamSignal = init?.signal;
        return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')); }, cancel() { cancelled = true; } }));
      }
      return fixture(input, init);
    };
    const response = await chat();
    assert.equal(response.status, 200);
    const reader = response.body!.getReader(); await reader.read(); await reader.cancel();
    assert.equal(upstreamSignal?.aborted, true); assert.equal(cancelled, true);
  });
});
