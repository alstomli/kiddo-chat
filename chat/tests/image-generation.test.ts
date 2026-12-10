import assert from "node:assert/strict";
import { test } from "node:test";
import { consumeCompletion } from "../src/lib/protocol";
import { validatedImagePromptStream, type ImagePromptEvent } from "../src/lib/image-generation";
import { validatedWebStream } from "../src/lib/web-search";
import { POST as chat } from "../src/app/api/chat/route";
import { POST as submitImage } from "../src/app/api/image/route";
import { GET as imageStatus } from "../src/app/api/image/status/route";
import sharp from "sharp";
import { authResponse, cookieHeader, issueSession } from "./auth-fixture";
import { SETTINGS_MAX } from "../src/lib/chat-settings";

const cabin = { version: 1, prompt: "A cozy log cabin at dusk in deep snow, warm window light", width: 832, height: 1216 };
const imageEvent = (data: unknown) => `event: image-prompt\ndata: ${JSON.stringify(data)}\n\n`;
const line = 'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Here is your cabin."},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop","index":0}]}\n\n';
const plainReply = line + imageEvent(cabin) + "data: [DONE]\n\n";
const webFrame = (name: string, sequence: number, extra = {}) => `event: ${name}\ndata: ${JSON.stringify({ version: 1, runId: "web_run_1", sequence, ...extra })}\n\n`;
const webReply = webFrame("web-status", 1, { status: "answering" }) + line + webFrame("web-complete", 2, { outcome: "completed" }) + imageEvent(cabin) + "data: [DONE]\n\n";
function bytes(text: string, split = 7) {
  const data = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < data.length; i += split) c.enqueue(data.slice(i, i + split)); c.close(); } });
}
async function promptsFrom(stream: ReadableStream<Uint8Array>, web = false) {
  const prompts: ImagePromptEvent[] = []; let text = "";
  await consumeCompletion(stream, delta => text += delta, undefined, undefined, undefined, web ? () => {} : undefined, undefined, prompt => prompts.push(prompt));
  return { prompts, text };
}

test("the browser reads one image prompt after the short line, in plain and web-search replies", async () => {
  assert.deepEqual(await promptsFrom(validatedImagePromptStream(bytes(plainReply))), { prompts: [cabin], text: "Here is your cabin." });
  assert.deepEqual(await promptsFrom(validatedImagePromptStream(validatedWebStream(bytes(webReply))), true), { prompts: [cabin], text: "Here is your cabin." });
  assert.deepEqual(await promptsFrom(validatedImagePromptStream(bytes(line + "data: [DONE]\n\n"))), { prompts: [], text: "Here is your cabin." });
});

test("image prompts outside the version 1 contract end the reply instead of reaching the card", async () => {
  const diagnosticsBetween = imageEvent(cabin) + 'event: chat-timing\ndata: {"version":1}\n\n' + "data: [DONE]\n\n";
  await assert.doesNotReject(promptsFrom(validatedImagePromptStream(bytes(line + diagnosticsBetween))), "diagnostic events may sit between the image prompt and [DONE]");
  for (const [bad, why] of [
    [{ ...cabin, version: 2 }, "unknown version"],
    [{ ...cabin, seed: 7 }, "extra field"],
    [{ ...cabin, prompt: "   " }, "blank prompt"],
    [{ ...cabin, prompt: "x".repeat(2001) }, "prompt over 2,000 code units"],
    [{ ...cabin, width: 1000, height: 1000 }, "size outside the shape table"],
    [{ ...cabin, width: 832, height: 832 }, "mixed shape"],
  ] as const) {
    await assert.rejects(promptsFrom(validatedImagePromptStream(bytes(line + imageEvent(bad) + "data: [DONE]\n\n"))), Error, why);
    await assert.rejects(promptsFrom(bytes(line + imageEvent(bad) + "data: [DONE]\n\n")), Error, `browser also refuses: ${why}`);
  }
  await assert.rejects(promptsFrom(validatedImagePromptStream(bytes(line + imageEvent(cabin) + imageEvent(cabin) + "data: [DONE]\n\n"))), Error, "at most one image prompt per reply");
  await assert.rejects(promptsFrom(validatedImagePromptStream(bytes(imageEvent(cabin) + line + "data: [DONE]\n\n"))), Error, "content after the image prompt breaks the contract");
});

test("the chat route forwards the gateway's image prompt on automatic web-search turns and plain turns", async context => {
  const saved = { ...process.env }; let web = true;
  Object.assign(process.env, { NODE_ENV: "production", RUNPOD_4BIT_CHAT_URL: "https://gateway.example", RUNPOD_4BIT_CHAT_TOKEN: "x".repeat(48) });
  context.mock.method(globalThis, "fetch", async (...[url, init]: Parameters<typeof fetch>) => {
    const auth = authResponse(url, init); if (auth) return auth;
    if (String(url).endsWith("/health")) return Response.json({ ready: true, model: "qwen-4bit", settingsVersion: 1, accountQuotaVersion: 1, accountQuotasEnforced: true, limits: SETTINGS_MAX, webSearchVersion: 1, webSearch: { models: [{ model: "qwen-4bit", available: web }] } });
    return new Response(web ? webReply : plainReply, { headers: web ? { "X-Chat-Web-Search": "1" } : {} });
  });
  const request = () => new Request("https://chat.example/api/chat", { method: "POST", headers: { Origin: "https://chat.example", Cookie: cookieHeader(issueSession()), "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "Draw me a cabin" }] }) });
  try {
    for (const mode of [true, false]) {
      web = mode;
      const response = await chat(request());
      assert.equal(response.status, 200);
      assert.deepEqual((await promptsFrom(response.body!, mode)).prompts, [cabin], mode ? "web-search turn" : "plain turn");
    }
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});

const FAKE_KEY = "rpa_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE";
const FAKE_ENDPOINT = "fakeendpoint123";
type RunPodCall = { url: string; method: string; authorization: string | null; body: unknown };
async function withImageModel(runpod: (call: RunPodCall) => Response | Promise<Response>, body: (calls: RunPodCall[]) => Promise<void>, env: Record<string, string> = { RUNPOD_IMAGE_API_KEY: FAKE_KEY, RUNPOD_IMAGE_ENDPOINT_ID: FAKE_ENDPOINT }) {
  const saved = { ...process.env }; const calls: RunPodCall[] = [];
  delete process.env.RUNPOD_IMAGE_API_KEY; delete process.env.RUNPOD_IMAGE_ENDPOINT_ID;
  Object.assign(process.env, env);
  const original = globalThis.fetch;
  globalThis.fetch = async (...[url, init]: Parameters<typeof fetch>) => {
    const auth = authResponse(url, init); if (auth) return auth;
    if (!String(url).startsWith("https://api.runpod.ai/")) throw new Error(`Unexpected request: ${String(url)}`);
    const call = { url: String(url), method: init?.method ?? "GET", authorization: new Headers(init?.headers).get("Authorization"), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call); return runpod(call);
  };
  try { await body(calls); } finally {
    globalThis.fetch = original;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}
const signedIn = { Origin: "https://chat.example", Cookie: cookieHeader(issueSession()), "Content-Type": "application/json" };
const submitRequest = (body: unknown, headers: Record<string, string> = signedIn) => new Request("https://chat.example/api/image", { method: "POST", headers, body: JSON.stringify(body) });
const square = { prompt: "A paper-cut fox, jianzhi style", width: 1024, height: 1024 };

test("the submit route refuses callers without a signed-in session or from another origin, as the chat route does", async () => {
  await withImageModel(() => { throw new Error("RunPod must not be called"); }, async calls => {
    const anonymous = await submitImage(submitRequest(square, { Origin: "https://chat.example", "Content-Type": "application/json" }));
    assert.equal(anonymous.status, 401);
    assert.deepEqual(await anonymous.json(), { error: "Your session expired. Sign in to continue." });
    assert.equal((await submitImage(submitRequest(square, { ...signedIn, Origin: "https://evil.example" }))).status, 403);
    assert.equal(calls.length, 0);
  });
});

test("the submit route picks a seed and sends /run exactly the image prompt, size, 28 steps and guidance 3.5", async () => {
  await withImageModel(() => Response.json({ id: "job-1234-abcd", status: "IN_QUEUE" }), async calls => {
    const seeds = new Set<number>();
    for (let i = 0; i < 3; i++) {
      const response = await submitImage(submitRequest(square));
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.doesNotMatch(text, new RegExp(FAKE_KEY), "the RunPod key never reaches the browser");
      const body = JSON.parse(text);
      assert.deepEqual(Object.keys(body).sort(), ["jobId", "seed"]);
      assert.equal(body.jobId, "job-1234-abcd");
      assert.ok(Number.isInteger(body.seed) && body.seed >= 0 && body.seed <= 2 ** 32 - 1, "seed is within the endpoint's 0..2^32-1 range");
      seeds.add(body.seed);
      const call = calls.at(-1)!;
      assert.equal(call.url, `https://api.runpod.ai/v2/${FAKE_ENDPOINT}/run`);
      assert.equal(call.method, "POST");
      assert.equal(call.authorization, `Bearer ${FAKE_KEY}`);
      assert.deepEqual(call.body, { input: { ...square, steps: 28, guidance: 3.5, seed: body.seed } });
    }
    assert.ok(seeds.size > 1, "each submission draws a fresh random seed");
  });
});

test("Show again sends the saved seed, and the route draws with exactly that seed", async () => {
  await withImageModel(() => Response.json({ id: "job-again", status: "IN_QUEUE" }), async calls => {
    for (const seed of [0, 42, 2 ** 32 - 1]) {
      const response = await submitImage(submitRequest({ ...square, seed }));
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { jobId: "job-again", seed });
      assert.deepEqual(calls.at(-1)?.body, { input: { ...square, steps: 28, guidance: 3.5, seed } });
    }
  });
});

test("the submit route refuses bodies outside the image prompt contract without calling RunPod", async () => {
  await withImageModel(() => { throw new Error("RunPod must not be called"); }, async calls => {
    for (const body of [{}, { ...square, seed: -1 }, { ...square, seed: 2 ** 32 }, { ...square, seed: 1.5 }, { ...square, seed: "1" }, { ...square, seed: null }, { ...square, steps: 50 }, { ...square, prompt: " " }, { ...square, prompt: "x".repeat(2001) }, { ...square, width: 1000 }, { ...square, width: "1024" }, [square]])
      assert.equal((await submitImage(submitRequest(body))).status, 400, JSON.stringify(body).slice(0, 80));
    assert.equal(calls.length, 0);
  });
});

test("the RunPod key and endpoint come only from server-only settings and never appear in a response", async () => {
  await withImageModel(() => { throw new Error("RunPod must not be called"); }, async () => {
    const response = await submitImage(submitRequest(square));
    assert.equal(response.status, 503, "NEXT_PUBLIC_ copies of the settings are ignored");
  }, { NEXT_PUBLIC_RUNPOD_IMAGE_API_KEY: FAKE_KEY, NEXT_PUBLIC_RUNPOD_IMAGE_ENDPOINT_ID: FAKE_ENDPOINT });
  await withImageModel(() => new Response(`upstream echoed ${FAKE_KEY}`, { status: 500 }), async () => {
    const response = await submitImage(submitRequest(square));
    assert.equal(response.status, 502);
    assert.doesNotMatch(await response.text(), new RegExp(FAKE_KEY));
  });
  await withImageModel(() => Response.json({ id: "../../etc", status: "IN_QUEUE" }), async () => {
    assert.equal((await submitImage(submitRequest(square))).status, 502, "a job ID that is not a plain token is refused");
  });
});

const statusRequest = (job: string, headers: Record<string, string> = signedIn) => new Request(`https://chat.example/api/image/status?job=${encodeURIComponent(job)}`, { headers });
const realPng = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } } }).png().toBuffer();

test("the status route requires a signed-in session and a plain job ID", async () => {
  await withImageModel(() => { throw new Error("RunPod must not be called"); }, async calls => {
    assert.equal((await imageStatus(statusRequest("job-1", { Origin: "https://chat.example" }))).status, 401);
    for (const job of ["", "../run", "a/b", "x".repeat(200)]) assert.equal((await imageStatus(statusRequest(job))).status, 400, job);
    assert.equal(calls.length, 0);
  });
});

test("the status route maps RunPod job states to waiting, drawing, done with a validated PNG, or failed", async () => {
  const png = await realPng(64, 32);
  let reply: unknown = {};
  await withImageModel(() => Response.json(reply), async calls => {
    const status = async () => {
      const response = await imageStatus(statusRequest("job-1234"));
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.doesNotMatch(text, new RegExp(FAKE_KEY));
      return JSON.parse(text);
    };
    reply = { id: "job-1234", status: "IN_QUEUE" }; assert.deepEqual(await status(), { status: "waiting" });
    assert.equal(calls[0].url, `https://api.runpod.ai/v2/${FAKE_ENDPOINT}/status/job-1234`);
    assert.equal(calls[0].authorization, `Bearer ${FAKE_KEY}`);
    reply = { id: "job-1234", status: "IN_PROGRESS" }; assert.deepEqual(await status(), { status: "drawing" });
    reply = { id: "job-1234", status: "COMPLETED", output: { image_base64: png.toString("base64"), prompt: "p", width: 64, height: 32, steps: 28, guidance: 3.5, seed: 9 } };
    assert.deepEqual(await status(), { status: "done", image: "data:image/png;base64," + png.toString("base64") });
    for (const failed of ["FAILED", "CANCELLED", "TIMED_OUT"]) { reply = { id: "job-1234", status: failed }; assert.deepEqual(await status(), { status: "failed" }, failed); }
    for (const [output, why] of [
      [{ error: "prompt must be a non-empty string" }, "the endpoint's own error"],
      [{ image_base64: Buffer.from("GIF89a not a png at all, just bytes").toString("base64") }, "not a PNG"],
      [{ image_base64: "%%%not-base64%%%" }, "not base64"],
      [{ image_base64: png.toString("base64"), width: 1024, height: 1024 }, "PNG size disagrees with the reported size"],
      [undefined, "no output"],
    ] as const) { reply = { id: "job-1234", status: "COMPLETED", output }; assert.deepEqual(await status(), { status: "failed" }, why); }
  });
});

test("the status route bounds what it reads and returns, and reports unknown states as temporarily unavailable", async () => {
  const huge = Buffer.alloc(5 * 1024 * 1024, 1).toString("base64");
  let reply: Response | undefined;
  await withImageModel(() => reply!, async () => {
    reply = Response.json({ status: "COMPLETED", output: { image_base64: huge } });
    const tooLarge = await imageStatus(statusRequest("job-1"));
    assert.deepEqual(await tooLarge.json(), { status: "failed" }, "a picture over the response bound fails instead of being relayed");
    reply = Response.json({ status: "SOMETHING_NEW" });
    assert.equal((await imageStatus(statusRequest("job-1"))).status, 502, "an unknown state is transient so the card keeps polling");
    reply = new Response("busy", { status: 503 });
    assert.equal((await imageStatus(statusRequest("job-1"))).status, 502);
  });
});
