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

const retiredChats = () => {
  const base = fourBitChat();
  return {
    "a bf16 conversation": { ...base, id: randomUUID(), model: "bf16", messages: base.messages.map(m => m.role === "assistant" ? { ...m, model: "bf16" } : m) },
    "an untagged conversation": { ...base, id: randomUUID(), model: undefined },
    "a conversation with an untagged answer": { ...base, id: randomUUID(), messages: [...base.messages, { id: "u2", role: "user", content: "more" }, { id: "a2", role: "assistant", content: "old", state: "complete" }] },
    "a conversation with a bf16 answer": { ...base, id: randomUUID(), messages: [...base.messages, { id: "u2", role: "user", content: "more" }, { id: "a2", role: "assistant", content: "old", state: "complete", model: "bf16", useAdapter: true }] },
    "a conversation tagged with an unknown model": { ...base, id: randomUUID(), model: "awq" },
  };
};

test("bf16 and untagged conversations and answers are dropped from the browser cache; 4-bit ones are kept without useAdapter", () => {
  const kept = { ...fourBitChat(), useAdapter: false, messages: fourBitChat().messages.map(m => ({ ...m, useAdapter: false })) };
  for (const [name, retired] of Object.entries(retiredChats())) {
    const loaded = parseConversations(JSON.stringify([retired, kept]));
    assert.deepEqual(loaded.map(chat => chat.id), [kept.id], `${name} is dropped`);
    assert.equal(loaded[0].model, "4bit"); assert.equal(loaded[0].messages[1].model, "4bit");
    assert.equal(JSON.stringify(loaded).includes("useAdapter"), false, "useAdapter is not kept");
  }
});

test("bf16 and untagged conversations are dropped from the cloud list and cloud pages, nothing is relabeled", async () => {
  for (const [name, retired] of Object.entries(retiredChats())) {
    const listed = { id: retired.id, title: retired.title, updatedAt: 1, revision: 1, cursor: new Date().toISOString(), ...(retired.model === undefined ? {} : { model: retired.model }) };
    const { store } = harness(async rpcName => {
      if (rpcName === "list_chat_history") return { data: [listed], error: null };
      return { data: usage, error: null };
    });
    await store.refresh();
    if (retired.model === "4bit") assert.ok(store.entries.has(retired.id), `${name} is listed by its conversation tag`);
    else assert.equal(store.entries.has(retired.id), false, `${name} stays out of the cloud list`);
    store.dispose();
    const page = harness(async rpcName => {
      if (rpcName === "list_chat_history") return { data: [{ ...listed, model: "4bit" }], error: null };
      if (rpcName === "get_chat_history_v2") return { data: { payload: { title: retired.title, model: retired.model, messages: retired.messages }, revision: 1, totalMessages: retired.messages.length, updatedAt: 1 }, error: null };
      return { data: usage, error: null };
    });
    await page.store.refresh();
    assert.equal(await page.store.load(retired.id), null, `${name} is dropped from its cloud page`);
    assert.equal(page.store.entries.has(retired.id), false);
    assert.equal(page.merges.flat().some(chat => chat.id === retired.id && chat.messages.length > 0), false);
    page.store.dispose();

  }
});

test("a 4bit-listed chat rejected when opened is not listed again by later refreshes or after a reload", async () => {
  for (const [name, retired] of Object.entries(retiredChats()).filter(([, chat]) => chat.model === "4bit")) {
    const listed = { id: retired.id, title: retired.title, updatedAt: 1, revision: 1, cursor: new Date().toISOString(), model: "4bit" };
    const rpc: HistoryRpc = async rpcName => {
      if (rpcName === "list_chat_history") return { data: [listed], error: null };
      if (rpcName === "get_chat_history_v2") return { data: { payload: { title: retired.title, model: retired.model, messages: retired.messages }, revision: 1, totalMessages: retired.messages.length, updatedAt: 1 }, error: null };
      return { data: usage, error: null };
    };
    const { store, storage } = harness(rpc);
    await store.refresh();
    assert.ok(store.entries.has(retired.id), `${name} is listed by its conversation tag`);
    assert.equal(await store.load(retired.id), null);
    await store.refresh();
    assert.equal(store.entries.has(retired.id), false, `${name} stays out of the list after it was rejected on load`);
    store.dispose();
    const reloaded = new CloudHistoryStore("qa:user:alice", storage, rpc, () => {}, () => {}, () => {});
    reloaded.restore(); await reloaded.refresh();
    assert.equal(reloaded.entries.has(retired.id), false, `${name} stays out of the list after a page reload`);
    reloaded.dispose();
    const afterMigration = new CloudHistoryStore("qa:user:alice", storage, async rpcName => ({ data: rpcName === "list_chat_history" ? [] : usage, error: null }), () => {}, () => {}, () => {});
    afterMigration.restore(); await afterMigration.refresh(); afterMigration.dispose();
    assert.equal(storage.getItem("qa:user:alice:rejected-on-load"), "[]", "the remembered id is forgotten once the row is gone from cloud history");
  }
});

test("bf16 and untagged chats are dropped from the cached cloud history and its outbox", () => {
  const kept = fourBitChat();
  for (const [name, retired] of Object.entries(retiredChats())) {
    const { store, storage } = harness(async () => ({ data: null, error: "offline" }));
    const entry = (chat: unknown, payload: unknown) => ({ chat, revision: 1, loaded: true, state: "pending", createdAt: new Date().toISOString(),
      operation: { id: randomUUID(), revision: 1, payload } });
    storage.setItem("qa:user:alice", JSON.stringify([
      entry(retired, { title: retired.title, model: retired.model, messages: retired.messages }),
      entry({ ...kept }, { title: kept.title, model: retired.model, messages: retired.messages }),
      entry({ ...kept, id: randomUUID() }, { title: kept.title, model: kept.model, messages: kept.messages }),
    ]));
    store.restore();
    assert.equal(store.entries.size, 1, `${name} is dropped from the cache and from a pending write`);
    assert.equal([...store.entries.values()][0].chat.model, "4bit");
    store.dispose();
  }
});

test("every save is tagged 4bit at conversation and answer level and carries no useAdapter", async () => {
  const saved: unknown[] = [];
  const { store } = harness(async (name, args) => {
    if (name === "save_chat_v2") { saved.push(args!.p_payload); return { data: { status: "saved", revision: 1, evicted: [], usage }, error: null }; }
    return { data: usage, error: null };
  });
  const chat = buildInvalidRecord<Conversation>({ ...fourBitChat(), useAdapter: true, messages: fourBitChat().messages.map(m => ({ ...m, useAdapter: true })) });
  store.stage(chat); await turn();
  const [payload] = saved; assert.ok(isRecord(payload) && Array.isArray(payload.messages));
  assert.equal(payload.model, "4bit"); assert.equal(payload.messages[1].model, "4bit");
  assert.equal(JSON.stringify(payload).includes("useAdapter"), false);
  assert.equal(JSON.stringify(cloudPayload(chat)).includes("useAdapter"), false);
  store.dispose();
});

test("bf16 and untagged conversations are never staged for cloud history", async () => {
  let saves = 0;
  const { store } = harness(async name => { if (name === "save_chat_v2") saves++; return { data: usage, error: null }; });
  for (const retired of Object.values(retiredChats())) store.stage(buildInvalidRecord<Conversation>(retired));
  await turn();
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
