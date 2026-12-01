import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { CloudHistoryStore, cloudPayload, type HistoryRpc } from "../src/lib/cloud-history";
import { parseConversations, type Conversation } from "../src/lib/storage";
import { buildInvalidRecord } from "../src/lib/shared/invalid-record";
import { isRecord } from "../src/lib/narrowing";

const turn = async () => { for (let n = 0; n < 12; n++) await new Promise<void>(resolve => setImmediate(resolve)); };
const usage = { bytes: 200, count: 1, maxBytes: 2000000, maxCount: 50, paused: false };
const fourBitChat = (): Conversation => ({ id: randomUUID(), title: "4-bit chat", updatedAt: 1, model: "4bit", messages: [
  { id: "u", role: "user", content: "question" },
  { id: "a", role: "assistant", content: "answer", state: "complete", model: "4bit" },
] });
function harness(rpc: HistoryRpc) {
  const records = new Map<string, string>(); const merges: Conversation[][] = [];
  const storage = { getItem: (key: string) => records.get(key) ?? null, setItem: (key: string, value: string) => { records.set(key, value); }, removeItem: (key: string) => { records.delete(key); } };
  const store = new CloudHistoryStore("qa:user:alice", storage, rpc, () => {}, chats => merges.push(chats), () => {});
  return { store, records, storage, merges };
}

test("a 4bit conversation round-trips through local history", () => {
  const chat = fourBitChat();
  const [loaded] = parseConversations(JSON.stringify([chat]));
  assert.equal(loaded.model, "4bit");
  assert.equal(loaded.messages[1].model, "4bit");
});

test("a conversation or answer saved without a model tag loads as bf16", () => {
  const legacy = { id: "old", title: "old", updatedAt: 1, messages: [
    { id: "u", role: "user", content: "question" },
    { id: "a", role: "assistant", content: "answer", state: "complete" },
  ] };
  const [loaded] = parseConversations(JSON.stringify([legacy]));
  assert.equal(loaded.model, "bf16");
  assert.equal(loaded.messages[1].model, "bf16");
});

test("a 4bit conversation saves to cloud history, survives a cache restore and loads back as 4bit", async () => {
  const saved: unknown[] = [];
  const { store, records, storage } = harness(async (name, args) => {
    if (name === "save_chat_v2") { saved.push(args!.p_payload); return { data: { status: "saved", revision: 1, evicted: [], usage }, error: null }; }
    return { data: usage, error: null };
  });
  const chat = fourBitChat();
  assert.equal(cloudPayload(chat).model, "4bit");
  store.stage(chat); await turn();
  assert.equal(saved.length, 1);
  const payload = saved[0]; assert.ok(isRecord(payload) && Array.isArray(payload.messages));
  assert.equal(payload.model, "4bit"); assert.equal(payload.messages[1].model, "4bit");
  assert.equal(store.entries.get(chat.id)?.state, "saved");
  store.dispose();

  const restored = new CloudHistoryStore("qa:user:alice", storage, async () => ({ data: null, error: "offline" }), () => {}, () => {}, () => {});
  assert.ok(records.get("qa:user:alice")); restored.restore();
  assert.equal(restored.entries.get(chat.id)?.chat.model, "4bit");
  restored.dispose();

  const remote = harness(async name => {
    if (name === "list_chat_history") return { data: [{ id: chat.id, title: chat.title, updatedAt: 1, model: "4bit", revision: 1, cursor: new Date().toISOString() }], error: null };
    if (name === "get_chat_history_v2") return { data: { payload, revision: 1, totalMessages: 2, updatedAt: 1 }, error: null };
    return { data: usage, error: null };
  });
  await remote.store.refresh();
  assert.equal(remote.store.entries.get(chat.id)?.chat.model, "4bit", "earlier AWQ-era 4bit rows appear again");
  const loaded = await remote.store.load(chat.id);
  assert.equal(loaded?.model, "4bit"); assert.equal(loaded?.messages[1].model, "4bit");
  remote.store.dispose();
});

test("an untagged answer takes its conversation's model", () => {
  const chat = { ...fourBitChat(), messages: [{ id: "img", role: "assistant", content: "", state: "complete" }] };
  const [loaded] = parseConversations(JSON.stringify([chat]));
  assert.equal(loaded.messages[0].model, "4bit");
});

test("a cloud conversation saved without a model tag loads as bf16 from listings, pages and the cache", async () => {
  const id = randomUUID();
  const payload = { title: "old", messages: [{ id: "u", role: "user", content: "q" }, { id: "a", role: "assistant", content: "a", state: "complete" }] };
  const { store, storage } = harness(async name => {
    if (name === "list_chat_history") return { data: [{ id, title: "old", updatedAt: 1, revision: 1, cursor: new Date().toISOString() }], error: null };
    if (name === "get_chat_history_v2") return { data: { payload, revision: 1, totalMessages: 2, updatedAt: 1 }, error: null };
    return { data: usage, error: null };
  });
  await store.refresh();
  assert.equal(store.entries.get(id)?.chat.model, "bf16");
  const loaded = await store.load(id);
  assert.equal(loaded?.model, "bf16"); assert.equal(loaded?.messages[1].model, "bf16");
  store.dispose();
  const restored = new CloudHistoryStore("qa:user:alice", storage, async () => ({ data: null, error: "offline" }), () => {}, () => {}, () => {});
  storage.setItem("qa:user:alice", JSON.stringify([{ chat: { id, title: "old", updatedAt: 1, messages: payload.messages }, revision: 1, loaded: true, state: "saved", createdAt: new Date().toISOString() }]));
  restored.restore();
  assert.equal(restored.entries.get(id)?.chat.model, "bf16"); assert.equal(restored.entries.get(id)?.chat.messages[1].model, "bf16");
  restored.dispose();
});

test("conversations tagged with an unknown model stay out of local and cloud history", async () => {
  let saves = 0;
  const { store } = harness(async name => { if (name === "save_chat_v2") saves++; return { data: usage, error: null }; });
  const unknown = buildInvalidRecord<Conversation>({ ...fourBitChat(), model: "awq" });
  assert.deepEqual(parseConversations(JSON.stringify([unknown])), []);
  store.stage(unknown); await turn();
  assert.equal(saves, 0); assert.equal(store.entries.size, 0); store.dispose();
});

const generatedImageV1 = { version: 1, prompt: "a red fox", requestId: "request-v1", jobId: "job-v1", status: "completed" };
const generatedImageV2 = { version: 2, mode: "edit", sourceImageId: "image-v1", prompt: "make it blue", requestId: "request-v2", jobId: "job-v2", status: "completed" };
const savedWithGeneratedImages = () => ({ id: randomUUID(), title: "fox", updatedAt: 1, model: "4bit", messages: [
  { id: "u1", role: "user", content: "question" },
  { id: "a1", role: "assistant", content: "answer", state: "complete", model: "4bit" },
  { id: "image-v1", role: "assistant", content: "", state: "complete", generatedImage: generatedImageV1 },
  { id: "image-v2", role: "assistant", content: "", state: "complete", generatedImage: generatedImageV2 },
  { id: "u2", role: "user", content: "follow-up" },
  { id: "a2", role: "assistant", content: "second answer", state: "complete", model: "4bit" },
] });
const KEPT_IDS = ["u1", "a1", "u2", "a2"];
const hasGeneratedImage = (value: unknown) => JSON.stringify(value).includes("generatedImage");

test("generated-image answers of both metadata versions are dropped from local history and the rest is kept", () => {
  const [loaded] = parseConversations(JSON.stringify([savedWithGeneratedImages()]));
  assert.deepEqual(loaded.messages.map(m => m.id), KEPT_IDS);
  assert.deepEqual(loaded.messages.map(m => m.content), ["question", "answer", "follow-up", "second answer"]);
  assert.equal(hasGeneratedImage(loaded), false);
});

test("generated-image answers are dropped from cloud pages, the rest is kept, and the next save sends no image metadata", async () => {
  const saved = savedWithGeneratedImages(); const saves: unknown[] = [];
  const { store } = harness(async (name, args) => {
    if (name === "list_chat_history") return { data: [{ id: saved.id, title: saved.title, updatedAt: 1, model: "4bit", revision: 1, cursor: new Date().toISOString() }], error: null };
    if (name === "get_chat_history_v2") {
      const offset = Number(args?.p_offset);
      return { data: { payload: { title: saved.title, model: "4bit", messages: saved.messages.slice(offset, offset + 2) }, revision: 1, totalMessages: saved.messages.length, updatedAt: 1 }, error: null };
    }
    if (name === "save_chat_v2") { saves.push(args!.p_payload); return { data: { status: "saved", revision: 2, evicted: [], usage }, error: null }; }
    return { data: usage, error: null };
  });
  await store.refresh();
  const loaded = await store.load(saved.id);
  assert.ok(loaded);
  assert.deepEqual(loaded.messages.map(m => m.id), KEPT_IDS);
  assert.equal(hasGeneratedImage(loaded), false);
  store.stage({ ...loaded, messages: [...loaded.messages, { id: "u3", role: "user", content: "third" }] }); await turn();
  assert.equal(saves.length, 1);
  const payload = saves[0]; assert.ok(isRecord(payload) && Array.isArray(payload.messages));
  assert.deepEqual(payload.messages.map(m => m.id), [...KEPT_IDS, "u3"]);
  assert.equal(hasGeneratedImage(payload), false);
  store.dispose();
});

test("generated-image answers are dropped from the cloud cache, including a pending write, before the next save", async () => {
  const saved = buildInvalidRecord<Conversation>(savedWithGeneratedImages()); const saves: unknown[] = [];
  const { store, storage } = harness(async (name, args) => {
    if (name === "save_chat_v2") { saves.push(args!.p_payload); return { data: { status: "saved", revision: 2, evicted: [], usage }, error: null }; }
    return { data: usage, error: null };
  });
  const operation = { id: randomUUID(), revision: 1, payload: { title: saved.title, model: saved.model, messages: saved.messages } };
  const fingerprint = JSON.stringify(operation.payload);
  storage.setItem("qa:user:alice", JSON.stringify([{ chat: saved, revision: 1, loaded: true, state: "pending", createdAt: new Date().toISOString(), fingerprint, operation }]));
  store.restore();
  const restored = store.entries.get(saved.id)?.chat;
  assert.deepEqual(restored?.messages.map(m => m.id), KEPT_IDS);
  assert.equal(hasGeneratedImage(restored), false);
  await store.retry(); await turn();
  assert.equal(saves.length, 1);
  assert.equal(hasGeneratedImage(saves[0]), false);
  assert.equal(store.entries.get(saved.id)?.state, "saved");
  store.dispose();
});

test("a conversation still holding a generated-image answer in memory saves without it", async () => {
  const saves: unknown[] = [];
  const { store } = harness(async (name, args) => {
    if (name === "save_chat_v2") { saves.push(args!.p_payload); return { data: { status: "saved", revision: 1, evicted: [], usage }, error: null }; }
    return { data: usage, error: null };
  });
  store.stage(buildInvalidRecord<Conversation>(savedWithGeneratedImages())); await turn();
  const payload = saves[0]; assert.ok(isRecord(payload) && Array.isArray(payload.messages));
  assert.deepEqual(payload.messages.map(m => m.id), KEPT_IDS);
  assert.equal(hasGeneratedImage(payload), false);
  store.dispose();
});

test("a message whose generatedImage is null is kept without the key, locally and in the next save", async () => {
  const saved = { ...savedWithGeneratedImages(), messages: [
    { id: "u1", role: "user", content: "question", generatedImage: null },
    { id: "a1", role: "assistant", content: "answer", state: "complete", model: "4bit", generatedImage: null },
  ] };
  const [loaded] = parseConversations(JSON.stringify([saved]));
  assert.deepEqual(loaded.messages.map(m => m.id), ["u1", "a1"]);
  assert.equal(hasGeneratedImage(loaded), false);
  const saves: unknown[] = [];
  const { store, storage } = harness(async (name, args) => {
    if (name === "save_chat_v2") { saves.push(args!.p_payload); return { data: { status: "saved", revision: 2, evicted: [], usage }, error: null }; }
    return { data: usage, error: null };
  });
  const chat = buildInvalidRecord<Conversation>(saved);
  const operation = { id: randomUUID(), revision: 1, payload: { title: saved.title, model: saved.model, messages: saved.messages } };
  storage.setItem("qa:user:alice", JSON.stringify([{ chat, revision: 1, loaded: true, state: "pending", createdAt: new Date().toISOString(), fingerprint: JSON.stringify(operation.payload), operation }]));
  store.restore();
  await store.retry(); await turn();
  assert.equal(saves.length, 1);
  const [payload] = saves; assert.ok(isRecord(payload) && Array.isArray(payload.messages));
  assert.deepEqual(payload.messages.map(m => m.id), ["u1", "a1"]);
  assert.equal(hasGeneratedImage(saves[0]), false);
  store.dispose();
});
