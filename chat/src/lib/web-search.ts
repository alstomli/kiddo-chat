import { isModelId } from "./models";
import { hasOnlyKeys, isOneOf, isRecord } from "./narrowing";

export const WEB_SEARCH_HEADER = "X-Chat-Web-Search";
export const WEB_SEARCH_TIMEOUT_MS = 240_000;
export const WEB_SEARCH_UNAVAILABLE = "Web search is unavailable for this model. Replies use the model without live web evidence.";
const WEB_SEARCH_MODES = ["off", "auto", "required"] as const;
const WEB_SEARCH_OUTCOMES = ["completed", "failed", "stopped", "interrupted"] as const;
const WEB_STATUSES = ["planning", "searching", "reading", "answering"] as const;
const WEB_COMPLETE_OUTCOMES = ["completed", "failed"] as const;
const WEB_FAILURE_REASONS = ["context_limit", "model_unavailable", "tool_model_unavailable", "invalid_model_response", "invalid_model_usage", "invalid_tool_call", "search_required", "no_web_evidence", "invalid_final_stream", "incomplete_final_stream", "unexpected_final_tool"] as const;
export type WebSearchRequest = { version: 1; mode: typeof WEB_SEARCH_MODES[number] };
export type WebSource = { runId: string; sourceId: string; title: string; url: string; retrievedAt: string; evidenceKind: "search" | "page" };
export type WebSearchMetadata = { version: 1; runId: string; outcome: typeof WEB_SEARCH_OUTCOMES[number]; sources: WebSource[] };
export type WebStatus = typeof WEB_STATUSES[number];
export type WebSearchProfile = { useAdapter: boolean; available: boolean };
export function parseWebSearchProfiles(value: unknown): WebSearchProfile[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) return undefined;
  const result: WebSearchProfile[] = [];
  for (const p of value) {
    if (!p || typeof p.useAdapter !== "boolean" || typeof p.available !== "boolean" || result.some(x => x.useAdapter === p.useAdapter)) return undefined;
    result.push({ useAdapter: p.useAdapter, available: p.available });
  }
  return result;
}
export function webSearchForProfile(capability: { webSearchProfiles?: WebSearchProfile[]; webSearchAvailable?: boolean }, model: string, useAdapter?: boolean) {
  if (!isModelId(model)) return false;
  const requestedProfile = capability.webSearchProfiles?.find(p => p.useAdapter === (useAdapter ?? false));
  return requestedProfile?.available === true;
}
export type WebEvent = { version: 1; runId: string; sequence: number } & (
  { type: "web-status"; status: WebStatus } | { type: "web-sources"; sources: WebSource[] } |
  { type: "web-complete"; outcome: typeof WEB_COMPLETE_OUTCOMES[number]; reason?: string });
const runPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const sourcePattern = /^S[1-9][0-9]{0,2}$/;

export function validateWebSearch(value: unknown): WebSearchRequest | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error("Invalid web search selection.");
  if (!hasOnlyKeys(value, ["version", "mode"]) || value.version !== 1 || !isOneOf(WEB_SEARCH_MODES, value.mode))
    throw new Error("Choose a supported web search mode and version.");
  return value.mode === "off" ? undefined : { version: 1, mode: value.mode };
}

export function parseWebSources(value: unknown, runId: string): WebSource[] | undefined {
  if (!Array.isArray(value) || value.length > 10) return undefined;
  const ids = new Set<string>(); const sources: WebSource[] = [];
  for (const s of value) {
    if (!s || typeof s !== "object" || typeof s.sourceId !== "string" || !sourcePattern.test(s.sourceId) || ids.has(s.sourceId) ||
      (s.runId !== undefined && s.runId !== runId) || typeof s.title !== "string" || !s.title.trim() || s.title.length > 300 ||
      typeof s.url !== "string" || s.url.length > 2048 || /[\u0000-\u0020\u007f]/.test(s.url) ||
      typeof s.retrievedAt !== "string" || s.retrievedAt.length > 64 || !/^\d{4}-\d\d-\d\dT/.test(s.retrievedAt) || !Number.isFinite(Date.parse(s.retrievedAt)) ||
      !["search", "page"].includes(s.evidenceKind)) return undefined;
    try { const url = new URL(s.url); if (!["https:", "http:"].includes(url.protocol) || !url.hostname || url.username || url.password) return undefined; }
    catch { return undefined; }
    ids.add(s.sourceId);
    sources.push({ runId, sourceId: s.sourceId, title: s.title, url: s.url, retrievedAt: s.retrievedAt, evidenceKind: s.evidenceKind });
  }
  return sources;
}

export function parseWebMetadata(value: unknown): WebSearchMetadata | undefined {
  if (!isRecord(value)) return undefined;
  if (value.version !== 1 || typeof value.runId !== "string" || !runPattern.test(value.runId) || !isOneOf(WEB_SEARCH_OUTCOMES, value.outcome)) return undefined;
  const sources = parseWebSources(value.sources, value.runId);
  return sources ? { version: 1, runId: value.runId, outcome: value.outcome, sources } : undefined;
}

export function webEventReader() {
  let runId: string | undefined; let sequence = -1; let complete = false; let registry: WebSource[] = [];
  return {
    get complete() { return complete; },
    read(type: string, value: unknown): WebEvent {
      if (!isRecord(value) || value.version !== 1 || typeof value.runId !== "string" || !runPattern.test(value.runId) ||
        (runId && runId !== value.runId) || !Number.isSafeInteger(value.sequence) || Number(value.sequence) <= sequence || complete)
        throw new Error("The web search response could not be verified. Please retry.");
      const base = { version: 1 as const, runId: value.runId, sequence: Number(value.sequence) };
      let event: WebEvent;
      if (type === "web-status" && isOneOf(WEB_STATUSES, value.status))
        event = { ...base, type, status: value.status };
      else if (type === "web-sources") {
        const sources = parseWebSources(value.sources, value.runId);
        if (!sources || registry.some(old => !sources.some(s => s.sourceId === old.sourceId && s.url === old.url)))
          throw new Error("The web search sources could not be verified. Please retry.");
        registry = sources; event = { ...base, type, sources };
      } else if (type === "web-complete" && isOneOf(WEB_COMPLETE_OUTCOMES, value.outcome)) {
        complete = true;
        event = { ...base, type, outcome: value.outcome, ...(value.outcome === "failed" && isOneOf(WEB_FAILURE_REASONS, value.reason) ? { reason: value.reason } : {}) };
      } else throw new Error("The web search response could not be verified. Please retry.");
      runId = value.runId; sequence = Number(value.sequence); return event;
    },
  };
}

export function validatedWebStream(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder(); const encoder = new TextEncoder(); const events = webEventReader(); let buffer = "";
  return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        if (match.index > 1048576) throw new Error("Web search stream exceeded its event limit.");
        const block = buffer.slice(0, match.index); buffer = buffer.slice(match.index + match[0].length);
        const type = block.split(/\r?\n/).find(l => l.startsWith("event:"))?.slice(6).trim();
        const data = block.split(/\r?\n/).filter(l => l.startsWith("data:")).map(l => l.slice(5).trimStart()).join("\n");
        if (type?.startsWith("web-")) {
          const event = events.read(type, JSON.parse(data));
          const { type: _type, ...safe } = event;
          controller.enqueue(encoder.encode(`event: ${type}\ndata: ${JSON.stringify(safe)}\n\n`));
        } else {
          if (data === "[DONE]" && !events.complete) throw new Error("Web search ended before its result was verified.");
          controller.enqueue(encoder.encode(block + "\n\n"));
        }
      }
      if (buffer.length > 1048576) throw new Error("Web search stream exceeded its event limit.");
    },
    flush() { if (buffer.trim() || !events.complete) throw new Error("Web search ended before its result was verified."); },
  }));
}
