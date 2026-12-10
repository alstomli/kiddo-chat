import assert from "node:assert/strict";
import { test } from "node:test";
import { validateInput } from "../src/lib/protocol";
import { completedHistory, type Message } from "../src/lib/storage";
import { POST as chat } from "../src/app/api/chat/route";
import { authResponse, cookieHeader, issueSession } from "./auth-fixture";
import { SETTINGS_MAX } from "../src/lib/chat-settings";

const poster = { prompt: "A vibrant manga poster of Pikachu, Naruto and Gojo Satoru", width: 832, height: 1216 };
const followUp = [
  { role: "user", content: "Draw a manga poster" },
  { role: "assistant", content: "I'm drawing a manga poster.", picture: poster },
  { role: "user", content: "Describe Gojo in more detail" },
];

test("history sent to the model carries the picture an earlier reply drew", () => {
  const messages: Message[] = [
    { id: "u1", role: "user", content: "Draw a manga poster" },
    { id: "a1", role: "assistant", content: "I'm drawing a manga poster.", generatedImage: { version: 3, ...poster, seed: 42, jobId: "job-1" } },
    { id: "u2", role: "user", content: "Thanks! What is Gojo's power?" },
    { id: "a2", role: "assistant", content: "Infinity." },
  ];
  assert.deepEqual(completedHistory(messages), [
    { role: "user", content: "Draw a manga poster" },
    { role: "assistant", content: "I'm drawing a manga poster.", picture: poster },
    { role: "user", content: "Thanks! What is Gojo's power?" },
    { role: "assistant", content: "Infinity." },
  ]);
});

test("a request keeps a valid picture on an assistant reply and refuses any other picture", () => {
  assert.deepEqual(validateInput({ messages: followUp }).messages, followUp);
  for (const [picture, why] of [
    [{ ...poster, prompt: "   " }, "blank prompt"],
    [{ ...poster, prompt: " padded" }, "untrimmed prompt"],
    [{ ...poster, prompt: "x".repeat(2001) }, "prompt over 2,000 code units"],
    [{ ...poster, width: 800, height: 600 }, "size outside the shape table"],
    [{ ...poster, seed: 7 }, "extra field"],
    ["A poster", "not an object"],
  ] as const) {
    assert.throws(() => validateInput({ messages: [followUp[0], { ...followUp[1], picture }, followUp[2]] }), Error, why);
  }
  assert.throws(() => validateInput({ messages: [{ role: "user", content: "Draw", picture: poster }] }), Error, "picture on a user message");
});

test("the chat route passes earlier pictures on only to a gateway that accepts them", async context => {
  const saved = { ...process.env }; let accepts = true; const sent: { body?: { messages: unknown[] } } = {};
  const sentMessages = () => sent.body?.messages;
  Object.assign(process.env, { NODE_ENV: "production", RUNPOD_4BIT_CHAT_URL: "https://gateway.example", RUNPOD_4BIT_CHAT_TOKEN: "x".repeat(48) });
  context.mock.method(globalThis, "fetch", async (...[url, init]: Parameters<typeof fetch>) => {
    const auth = authResponse(url, init); if (auth) return auth;
    if (String(url).endsWith("/health")) return Response.json({ ready: true, model: "qwen-4bit", settingsVersion: 1, accountQuotaVersion: 1, accountQuotasEnforced: true, limits: SETTINGS_MAX, ...(accepts ? { imageHistoryVersion: 1 } : {}) });
    sent.body = JSON.parse(String(init?.body));
    return new Response('data: {"choices":[{"delta":{"content":"Sure."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  const request = () => new Request("https://chat.example/api/chat", { method: "POST", headers: { Origin: "https://chat.example", Cookie: cookieHeader(issueSession()), "Content-Type": "application/json" }, body: JSON.stringify({ messages: followUp }) });
  try {
    for (const mode of [true, false]) {
      accepts = mode; delete sent.body;
      const response = await chat(request());
      assert.equal(response.status, 200);
      await response.text();
      assert.deepEqual(sentMessages(), mode ? followUp : followUp.map(({ role, content }) => ({ role, content })), mode ? "gateway accepts pictures" : "older gateway");
    }
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});
