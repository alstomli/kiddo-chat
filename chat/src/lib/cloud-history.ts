import { parseSourceMetadata } from "./history-metadata";
import { parseWebMetadata } from "./web-search";
import { isModelId, type ModelId } from "./models";
import { isOneOf, isRecord, optionalBoolean, optionalString } from "./narrowing";
import { carriesGeneratedImage, hasSupportedModels, withModelTags, type Conversation, type Message } from "./storage";

export const CLOUD_CACHE_KEY = "qwen-chat.cloud-history.v1";
export const HISTORY_NOTICE_KEY = "qwen-chat.history-notice.v1";
export const CLOUD_MAX_BYTES = 2_000_000;
export type HistoryUsage = { bytes: number; count: number; maxBytes: number; maxCount: number; paused: boolean };
const BLOCKED_STATES = ["oversized", "conflict", "deleted", "expired", "create_limited"] as const;
export const SAVE_STATES = ["saved", "saving", "pending", "local", ...BLOCKED_STATES] as const;
export type SaveState = typeof SAVE_STATES[number];
const SAVE_STATUSES = ["saved", "paused", ...BLOCKED_STATES] as const;
const UNSYNCED_STATES = [...BLOCKED_STATES, "local"] as const;
const MESSAGE_ROLES = ["user", "assistant"] as const satisfies readonly Message["role"][];
const ANSWER_STATES = ["complete", "stopped", "error"] as const satisfies readonly NonNullable<Message["state"]>[];
const HISTORY_PAGE_SIZE = 20;
const MESSAGE_PAGE_SIZE = 100;
const LOAD_FAILED = "Couldn't load this conversation. Try again.";
export type HistoryEntry = { chat: Conversation; revision: number; loaded: boolean; state: SaveState; createdAt: string; fingerprint?: string; operation?: { id: string; payload: ReturnType<typeof cloudPayload>; revision: number }; deleting?: boolean; mayExistRemotely?: boolean };
export type HistoryRpc = (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
type HistoryRow = { id: string; title: string; updatedAt: number; revision: number; cursor: unknown; model?: ModelId; useAdapter?: boolean };
type HistoryPage = { title: string; model?: ModelId; useAdapter?: boolean; messages: Message[]; pageLength: number; revision: number; totalMessages: number; updatedAt: number };
type SaveAcknowledgement = { status: "saved"; revision: number; evicted: string[]; usage?: HistoryUsage } | { status: Exclude<typeof SAVE_STATUSES[number], "saved"> };

function hasOnlySupportedModels(value: Record<string, unknown>) {
  const { model, messages } = value;
  if (messages !== undefined && !Array.isArray(messages)) return false;
  return hasSupportedModels({ model, messages });
}
function isHistoryUsage(value: unknown): value is HistoryUsage {
  return isRecord(value) && typeof value.bytes === "number" && typeof value.count === "number"
    && typeof value.maxBytes === "number" && typeof value.maxCount === "number" && typeof value.paused === "boolean";
}
function parseHistoryRow(row: Record<string, unknown>): HistoryRow {
  const { id, title, updatedAt, revision, cursor, model, useAdapter } = row;
  if (typeof id !== "string" || typeof title !== "string" || typeof updatedAt !== "number" || typeof revision !== "number") throw new Error("History unavailable");
  return { id, title, updatedAt, revision, cursor, model: isModelId(model) ? model : undefined, useAdapter: optionalBoolean(useAdapter) };
}
function parseCloudMessage(value: unknown): Message {
  if (!isRecord(value) || typeof value.id !== "string" || !isOneOf(MESSAGE_ROLES, value.role) || typeof value.content !== "string") throw new Error(LOAD_FAILED);
  const { id, content } = value;
  if (value.role === "user") return { id, role: "user", content, imageName: optionalString(value.imageName),
    docsMode: value.docsMode === true ? true : undefined, searchRequested: value.searchRequested === true ? true : undefined };
  return { id, role: "assistant", content, state: isOneOf(ANSWER_STATES, value.state) ? value.state : undefined,
    model: isModelId(value.model) ? value.model : undefined, useAdapter: optionalBoolean(value.useAdapter),
    note: optionalString(value.note), docsSources: parseSourceMetadata(value.docsSources), webSearch: parseWebMetadata(value.webSearch) };
}
function parseHistoryPage(data: Record<string, unknown>, payload: Record<string, unknown>): HistoryPage {
  const { revision, totalMessages, updatedAt } = data;
  const { title, model, useAdapter, messages } = payload;
  if (typeof revision !== "number" || typeof totalMessages !== "number" || typeof updatedAt !== "number"
    || typeof title !== "string" || !Array.isArray(messages)) throw new Error(LOAD_FAILED);
  return { title, model: isModelId(model) ? model : undefined, useAdapter: optionalBoolean(useAdapter),
    messages: messages.filter(message => !carriesGeneratedImage(message)).map(parseCloudMessage), pageLength: messages.length, revision, totalMessages, updatedAt };
}
function parseSaveAcknowledgement(data: unknown): SaveAcknowledgement {
  if (!isRecord(data) || !isOneOf(SAVE_STATUSES, data.status)) throw new Error("Invalid save response");
  const { status, revision, evicted, usage } = data;
  if (status !== "saved") return { status };
  const evictedIds = evicted ?? [];
  if (typeof revision !== "number" || !Array.isArray(evictedIds) || !evictedIds.every(id => typeof id === "string")) throw new Error("Invalid save response");
  return { status, revision, evicted: evictedIds, usage: isHistoryUsage(usage) ? usage : undefined };
}
const isSavableMessage = (message: Message) => !carriesGeneratedImage(message) && (message.role === "user" || message.state);

export function cloudPayload(chat: Conversation): Pick<Conversation, "title" | "model" | "useAdapter" | "messages"> {
  return {
    title: chat.title.slice(0, 160), model: isModelId(chat.model) ? chat.model : undefined,
    useAdapter: optionalBoolean(chat.useAdapter),
    messages: chat.messages.filter(isSavableMessage).map(m => ({
      id: m.id, role: m.role, content: m.content,
      ...(m.role === "user" ? { imageName: m.imageName?.slice(0, 160), docsMode: m.docsMode === true ? true : undefined, searchRequested: m.searchRequested === true ? true : undefined } : {
        state: m.state, model: isModelId(m.model) ? m.model : undefined,
        useAdapter: optionalBoolean(m.useAdapter),
        note: m.state === "error" ? "The reply failed. Please retry." : m.state === "stopped" ? "You stopped this reply." : undefined,
        docsSources: parseSourceMetadata(m.docsSources),
        webSearch: parseWebMetadata(m.webSearch),
      }),
    })),
  };
}
export function historyMarkdown(chats: Conversation[]) {
  return chats.map(chat => `# ${chat.title}\n\n${chat.messages.map(m => `## ${m.role === "user" ? "You" : "Assistant"}${m.model ? ` (${m.model}${m.useAdapter === true ? " + adapter" : ""})` : ""}\n\n${m.content}${m.imageName ? `\n\n[Image filename: ${m.imageName}; image not included]` : ""}${m.state ? `\n\n_State: ${m.state}_` : ""}${m.note ? `\n\n${m.note}` : ""}${m.docsSources?.map(s => `\n\n[${s.id}] ${s.heading}: ${s.url}`).join("") ?? ""}${m.webSearch ? `\n\n_${m.webSearch.sources.length ? "Web search" : "Reply"}: ${m.webSearch.outcome}_` + m.webSearch.sources.map(s => `\n\n[${s.sourceId}] ${s.title}: ${s.url} (retrieved ${s.retrievedAt}; ${s.evidenceKind})`).join("") : ""}`).join("\n\n")}`).join("\n\n---\n\n");
}
export function exportHistory(chats: Conversation[], format: "json" | "md") {
  const safe = chats.filter(hasSupportedModels).map(chat => ({ id: chat.id, updatedAt: chat.updatedAt, ...cloudPayload(chat) }));
  const blob = new Blob([format === "json" ? JSON.stringify(safe, null, 2) : historyMarkdown(safe)], { type: format === "json" ? "application/json" : "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob); const link = document.createElement("a");
  link.href = url; link.download = `kiddo-history-${new Date().toISOString().slice(0, 10)}.${format}`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export class CloudHistoryStore {
  entries = new Map<string, HistoryEntry>();
  usage: HistoryUsage = { bytes: 0, count: 0, maxBytes: CLOUD_MAX_BYTES, maxCount: 50, paused: false };
  ready = false; offline = false; durable = true; disposed = false;
  private running = false;
  private mutationEpoch = 0;
  private loads = new Map<string, Promise<Conversation | null>>();
  constructor(private key: string, private storage: Storage, private rpc: HistoryRpc,
    private changed: () => void, private merge: (chats: Conversation[], removed?: string[]) => void,
    private notify: (message: string) => void, private protectedChat: (id: string) => boolean = () => false) {}
  restore() {
    try {
      const rows: HistoryEntry[] = JSON.parse(this.storage.getItem(this.key) ?? "[]");
      if (Array.isArray(rows)) for (const e of rows) {
        if (!e?.chat?.id || !Array.isArray(e.chat.messages) || typeof e.revision !== "number"
          || !hasSupportedModels(e.chat) || (e.operation && !hasSupportedModels(e.operation.payload))) continue;
        if (e.operation && Array.isArray(e.operation.payload.messages)) e.operation = { ...e.operation,
          payload: { ...e.operation.payload, messages: e.operation.payload.messages.filter(message => !carriesGeneratedImage(message)) } };
        e.chat = withModelTags({ ...e.chat, ...cloudPayload(e.chat) });
        if (e.fingerprint !== undefined) e.fingerprint = JSON.stringify(cloudPayload(e.chat));
        this.entries.set(e.chat.id, e);
      }
      this.merge([...this.entries.values()].filter(e => !e.deleting).map(e => e.chat));
    } catch { this.durable = false; }
  }
  private persist() {
    try { this.storage.setItem(this.key, JSON.stringify([...this.entries.values()])); this.durable = true; }
    catch { this.durable = false; }
    this.changed();
  }
  async refresh() {
    const epoch = this.mutationEpoch;
    try {
      const [usage, first] = await Promise.all([this.rpc("chat_history_usage"), this.rpc("list_chat_history", { p_limit: HISTORY_PAGE_SIZE })]);
      if (this.disposed) return;
      if (usage.error || first.error || !Array.isArray(first.data)) throw new Error("History unavailable");
      const rows: unknown[] = [...first.data];
      let page: unknown[] = first.data;
      while (page.length === HISTORY_PAGE_SIZE) {
        const tail = page.at(-1);
        if (!isRecord(tail)) throw new Error("History unavailable");
        const next = await this.rpc("list_chat_history", { p_before: tail.cursor, p_before_id: tail.id, p_limit: HISTORY_PAGE_SIZE });
        if (this.disposed) return;
        if (next.error || !Array.isArray(next.data)) throw new Error("History unavailable");
        page = next.data; rows.push(...page);
      }
      const supportedRows: HistoryRow[] = [];
      for (const row of rows) {
        if (!isRecord(row)) throw new Error("History unavailable");
        if (hasOnlySupportedModels(row)) supportedRows.push(parseHistoryRow(row));
      }
      const mutatedSinceRequest = epoch !== this.mutationEpoch;
      if (mutatedSinceRequest) { this.ready = true; this.changed(); return; }
      if (isHistoryUsage(usage.data)) this.usage = usage.data;
      const ids = new Set(supportedRows.map(r => r.id)); const removed: string[] = [];
      for (const [id, entry] of this.entries) {
        if (entry.revision > 0 && !ids.has(id) && !entry.deleting) {
          if (entry.operation || entry.state !== "saved" || this.protectedChat(id)) {
            entry.state = "deleted"; entry.operation = undefined;
            this.notify("This chat was removed from cloud history. Your unsynced copy stays on this browser.");
          } else { this.entries.delete(id); removed.push(id); }
        }
      }
      for (const row of supportedRows) {
        const current = this.entries.get(row.id);
        if (current?.deleting || current?.operation || this.protectedChat(row.id) || (current && current.state !== "saved" && current.state !== "saving")) continue;
        if (!current || current.revision < row.revision) {
          this.entries.set(row.id, { chat: withModelTags({ id: row.id, title: row.title, updatedAt: row.updatedAt, messages: [], model: row.model, useAdapter: row.useAdapter }), revision: row.revision, loaded: false, state: "saved", createdAt: new Date(row.updatedAt).toISOString() });
        }
      }
      this.offline = false; this.ready = true;
      this.merge([...this.entries.values()].filter(e => !e.deleting).map(e => e.chat), removed);
      this.persist(); void this.flush();
    } catch {
      if (this.disposed) return;
      this.ready = true; this.offline = true; this.changed();
    }
  }
  async load(id: string): Promise<Conversation | null> {
    const entry = this.entries.get(id);
    if (!entry || entry.deleting) return null;
    if (entry.loaded) return entry.chat;
    const pending = this.loads.get(id); if (pending) return pending;
    const task = this.loadPages(id); this.loads.set(id, task);
    try { return await task; } finally { this.loads.delete(id); }
  }
  private async loadPages(id: string): Promise<Conversation | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      let offset = 0, revision: number | undefined, result: Conversation | undefined; let changed = false;
      do {
        const response = await this.rpc("get_chat_history_v2", { p_id: id, p_offset: offset, p_limit: MESSAGE_PAGE_SIZE });
        if (this.disposed) return null;
        if (response.error) throw new Error(LOAD_FAILED);
        if (!response.data) { this.entries.delete(id); this.merge([], [id]); this.persist(); return null; }
        if (!isRecord(response.data) || !isRecord(response.data.payload)) throw new Error(LOAD_FAILED);
        if (!hasOnlySupportedModels(response.data.payload)) { this.entries.delete(id); this.merge([], [id]); this.persist(); return null; }
        const data = parseHistoryPage(response.data, response.data.payload);
        if (revision !== undefined && revision !== data.revision) { changed = true; break; }
        revision = data.revision;
        result ??= { id, title: data.title, model: data.model, useAdapter: data.useAdapter, messages: [], updatedAt: data.updatedAt };
        result.messages.push(...data.messages); offset += data.pageLength;
        if (offset >= data.totalMessages) break;
        if (!data.pageLength) throw new Error("Incomplete history page");
      } while (true);
      if (changed) continue;
      const entry = this.entries.get(id);
      if (!entry || entry.operation || entry.deleting) return entry?.chat ?? null;
      if (entry.revision > revision!) continue;
      result = withModelTags(result!);
      entry.chat = result; entry.revision = revision!; entry.loaded = true;
      entry.fingerprint = JSON.stringify(cloudPayload(result!));
      this.merge([result!]); this.persist(); return result!;
    }
    throw new Error("This conversation keeps changing on another device. Try again.");
  }
  stage(chat: Conversation) {
    if (this.disposed || !hasSupportedModels(chat)) return;
    let entry = this.entries.get(chat.id);
    if (entry && (!entry.loaded || entry.deleting)) return;
    const payload = cloudPayload(chat), fingerprint = JSON.stringify(payload);
    if (entry?.fingerprint === fingerprint) return;
    this.mutationEpoch++;
    if (!entry) {
      entry = { chat, revision: 0, loaded: true, state: "saving", createdAt: new Date().toISOString() };
      this.entries.set(chat.id, entry);
    }
    entry.chat = { ...chat, ...payload }; entry.fingerprint = fingerprint;
    if (isOneOf(UNSYNCED_STATES, entry.state)) { this.persist(); return; }
    entry.state = this.offline ? "pending" : "saving"; this.persist(); void this.flush();
  }
  async retry() {
    for (const entry of this.entries.values()) if (entry.state === "pending") entry.state = "saving";
    this.offline = false; this.changed(); await this.flush();
  }
  async remove(id: string) {
    const entry = this.entries.get(id); if (!entry) return;
    this.mutationEpoch++;
    if (entry.revision === 0 && !entry.operation && !entry.mayExistRemotely) { this.entries.delete(id); this.persist(); return; }
    entry.deleting = true; entry.state = "saving"; this.persist(); void this.flush();
  }
  private async flush() {
    if (this.running || this.disposed || this.offline) return;
    this.running = true;
    try {
      for (const [id, entry] of this.entries) {
        if (this.disposed) break;
        if (entry.state !== "saving" && entry.state !== "pending") continue;
        while (true) {
          if (entry.deleting && !entry.operation) {
            const response = await this.rpc("delete_chat", { p_id: id });
            if (this.disposed) return;
            if (response.error) throw new Error("Delete failed");
            this.mutationEpoch++;
            if (isHistoryUsage(response.data)) this.usage = response.data;
            this.entries.delete(id); this.persist(); break;
          }
          const operation = entry.operation ?? { id: crypto.randomUUID(), payload: cloudPayload(entry.chat), revision: entry.revision };
          entry.operation = operation; entry.mayExistRemotely = true; this.persist();
          if (!this.durable) { entry.state = "pending"; this.changed(); break; }
          const response = await this.rpc("save_chat_v2", { p_id: id, p_payload: operation.payload, p_revision: operation.revision, p_operation: operation.id, p_created_at: entry.createdAt });
          if (this.disposed) return;
          if (response.error) throw new Error("Save failed");
          this.mutationEpoch++;
          const data = parseSaveAcknowledgement(response.data);
          if (data.status !== "saved") {
            if (data.status === "paused") { entry.state = "pending"; this.offline = true; this.usage = { ...this.usage, paused: true }; }
            else { entry.state = data.status; entry.operation = undefined; }
            if (entry.deleting) { entry.operation = undefined; continue; }
            this.persist(); break;
          }
          entry.revision = data.revision; entry.operation = undefined;
          if (data.usage) this.usage = data.usage;
          for (const evicted of data.evicted) {
            const old = this.entries.get(evicted);
            if (old && (old.operation || old.state !== "saved" || this.protectedChat(evicted))) { old.state = "deleted"; old.operation = undefined; }
            else this.entries.delete(evicted);
          }
          if (data.evicted.length) { this.merge([], data.evicted.filter(evicted => !this.entries.has(evicted))); this.notify(`Cloud history full. Removed ${data.evicted.length} older conversation${data.evicted.length === 1 ? "" : "s"}.`); }
          if (entry.deleting || JSON.stringify(operation.payload) !== entry.fingerprint) { this.persist(); continue; }
          entry.state = "saved"; this.persist(); break;
        }
      }
    } catch {
      if (this.disposed) return;
      this.offline = true;
      for (const entry of this.entries.values()) if (entry.state === "saving") entry.state = "pending";
      this.persist();
    } finally {
      this.running = false; if (!this.disposed) this.changed();
      if (!this.disposed && !this.offline && this.durable && [...this.entries.values()].some(entry => entry.state === "saving")) void this.flush();
    }
  }
  dispose(signOut = false) {
    if (this.disposed) return;
    this.disposed = true;
    if (signOut) {
      for (const entry of this.entries.values()) {
        if (entry.operation || entry.state === "pending" || entry.state === "saving") { entry.mayExistRemotely ||= !!entry.operation; entry.operation = undefined; entry.state = "local"; }
        entry.deleting = false;
      }
      this.persist();
    }
    this.entries.clear(); this.loads.clear();
  }
}
