import assert from "node:assert/strict";
import { test } from "node:test";
import { CloudHistoryStore, historyMarkdown } from "../src/lib/cloud-history";
import { isImageSeed, newPicture, type GeneratedImage } from "../src/lib/generated-image";
import { isRecord } from "../src/lib/narrowing";
import { parseConversations, type Conversation, type Message } from "../src/lib/storage";

const picture: GeneratedImage = { version: 3, prompt: "A paper-cut fox, jianzhi style", width: 832, height: 1216, seed: 42, jobId: "job-1" };
const pictureChat = (generatedImage = picture): Conversation => ({ id: "c", title: "Fox", updatedAt: 1, model: "4bit", messages: [
  { id: "u", role: "user", content: "Draw a fox" },
  { id: "a", role: "assistant", content: "Here is your fox.", state: "complete", model: "4bit", generatedImage } satisfies Message,
] });

test("an image message keeps its picture metadata through local history", () => {
  const [reloaded] = parseConversations(JSON.stringify([pictureChat()]));
  assert.deepEqual(reloaded.messages[1], { id: "a", role: "assistant", content: "Here is your fox.", state: "complete", model: "4bit", generatedImage: picture, docsSources: undefined, webSearch: undefined });
});

const usage = { bytes: 200, count: 1, maxBytes: 2000000, maxCount: 50, paused: false };
const turn = async () => { for (let n = 0; n < 12; n++) await new Promise<void>(resolve => setImmediate(resolve)); };
const retiredImage = { id: "old", role: "assistant", content: "", state: "complete", generatedImage: { version: 1, prompt: "a red fox", requestId: "request-v1", jobId: "job-v1", status: "completed" } };

test("cloud history loads image messages, drops retired ones, and saves the picture metadata back, through the picture-aware RPCs", async () => {
  const saved = pictureChat(); const calls: string[] = []; const saves: unknown[] = [];
  const records = new Map<string, string>();
  const storage = { getItem: (key: string) => records.get(key) ?? null, setItem: (key: string, value: string) => { records.set(key, value); }, removeItem: (key: string) => { records.delete(key); } };
  const store = new CloudHistoryStore("qa:user:alice", storage, async (name, args) => {
    calls.push(name);
    if (name === "list_chat_history") return { data: [{ id: saved.id, title: saved.title, updatedAt: 1, model: "4bit", revision: 1, cursor: new Date().toISOString() }], error: null };
    if (name === "get_chat_history_v3") return { data: { payload: { title: saved.title, model: "4bit", messages: [...saved.messages, retiredImage] }, revision: 1, totalMessages: 3, updatedAt: 1 }, error: null };
    if (name === "save_chat_v3") { saves.push(args?.p_payload); return { data: { status: "saved", revision: 2, evicted: [], usage }, error: null }; }
    return { data: usage, error: null };
  }, () => {}, () => {}, () => {});
  await store.refresh();
  const loaded = await store.load(saved.id);
  assert.deepEqual(loaded?.messages.map(m => m.id), ["u", "a"], "a retired image answer is still dropped");
  assert.deepEqual(loaded?.messages[1].generatedImage, picture);
  store.stage({ ...loaded!, messages: [...loaded!.messages, { id: "u2", role: "user", content: "Another one" }] }); await turn();
  assert.equal(saves.length, 1);
  assert.ok(isRecord(saves[0]) && Array.isArray(saves[0].messages));
  assert.deepEqual(saves[0].messages[1], { id: "a", role: "assistant", content: "Here is your fox.", state: "complete", model: "4bit", note: undefined, docsSources: undefined, webSearch: undefined, generatedImage: picture });
  assert.equal(calls.includes("get_chat_history_v2") || calls.includes("save_chat_v2"), false, "older RPCs refuse rows that hold pictures, so this client must not use them");
  store.dispose();
});

test("the Markdown export writes the image prompt and size of an image message, without picture bytes", () => {
  const markdown = historyMarkdown([pictureChat()]);
  assert.match(markdown, /Here is your fox\.\n\n\[Picture, 832 × 1216: A paper-cut fox, jianzhi style; picture not included\]/);
  assert.doesNotMatch(markdown, /base64|job-1/);
});

test("a new picture message carries a seed from the moment it is created, so Show again always redraws the same picture", () => {
  const imagePrompt = { version: 1 as const, prompt: "A paper-cut fox, jianzhi style", width: 832, height: 1216 };
  assert.deepEqual(newPicture(imagePrompt, () => 7), { version: 3, prompt: "A paper-cut fox, jianzhi style", width: 832, height: 1216, seed: 7 });
  const seeds = Array.from({ length: 20 }, () => newPicture(imagePrompt).seed);
  assert.ok(seeds.every(isImageSeed), "browser-chosen seeds are valid image model seeds");
  assert.ok(new Set(seeds).size > 1, "each picture gets its own seed");
  const [reloaded] = parseConversations(JSON.stringify([pictureChat(newPicture(imagePrompt, () => 4294967295))]));
  assert.equal(reloaded.messages[1].generatedImage?.seed, 4294967295, "the seed is saved with the message before any job exists");
});
