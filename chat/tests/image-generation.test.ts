import assert from "node:assert/strict";
import { test } from "node:test";
import { consumeCompletion } from "../src/lib/protocol";
import { validatedImagePromptStream, type ImagePrompt } from "../src/lib/image-generation";
import { validatedWebStream } from "../src/lib/web-search";
import { POST as chat } from "../src/app/api/chat/route";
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
  const prompts: ImagePrompt[] = []; let text = "";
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

