import { hasOnlyKeys, isOneOf, isRecord } from "./narrowing";
const TRACE_PHASES = ["Chat", "Final answer", "Planning 1", "Planning 2", "Planning 3", "Planning 4"] as const;
const TRACE_KINDS = ["request", "response", "tool", "failure"] as const;
export const MAX_TRACE_BYTES = 64 * 1024 * 1024;
export const MAX_SESSION_TRACE_BYTES = 192 * 1024 * 1024;
export type TraceEntry = { phase: typeof TRACE_PHASES[number]; kind: typeof TRACE_KINDS[number]; payload: Record<string, unknown> };
export type RequestTrace = { version: 1; requestId: string; records: TraceEntry[]; complete: boolean; reason: string; bytes: number; evicted?: boolean; partial?: string };
export type TraceUpdate = {partial: string; bytes: number} | { entry: TraceEntry; bytes: number } | { complete: boolean; reason: string };
const bytes = (s: string) => new TextEncoder().encode(s).length;
const PRIVATE_FIELD = /^(?:authorization|cache_salt|reasoning.*|api[_-]?key|access[_-]?token|password)$/i;
const REQUEST_FIELDS = ["model", "messages", "tools", "tool_choice", "parallel_tool_calls", "stream", "stream_options", "max_tokens", "temperature", "chat_template_kwargs"];
const MESSAGE_ROLES = ["system", "user", "assistant", "tool"] as const;
function requireKeys(record: Record<string, unknown>, allowed: readonly string[]) {
  if (!hasOnlyKeys(record, allowed)) throw new Error("Unexpected trace field.");
}
function rejectPrivateFields(value: unknown, depth = 0) {
  if (depth > 32) throw new Error("Trace nesting limit exceeded.");
  if (Array.isArray(value)) { for (const item of value) rejectPrivateFields(item, depth + 1); }
  else if (isRecord(value)) for (const [key, item] of Object.entries(value)) {
    if (PRIVATE_FIELD.test(key)) throw new Error("Unexpected private trace field.");
    rejectPrivateFields(item, depth + 1);
  }
}
function validateToolCalls(value: unknown) {
  if (!Array.isArray(value)) throw new Error("Invalid tool calls.");
  for (const call of value) {
    if (!isRecord(call)) throw new Error("Invalid tool call.");
    requireKeys(call, ["id", "type", "index", "function"]);
    if (call.function !== undefined) {
      if (!isRecord(call.function)) throw new Error("Invalid tool function.");
      requireKeys(call.function, ["name", "arguments"]);
      for (const field of Object.values(call.function)) if (typeof field !== "string") throw new Error("Invalid tool function text.");
    }
  }
}
function validateRequestMessages(messages: unknown[]) {
  for (const message of messages) {
    if (!isRecord(message) || !isOneOf(MESSAGE_ROLES, message.role) || !(typeof message.content === "string" || message.content === null || Array.isArray(message.content))) throw new Error("Invalid model message.");
    requireKeys(message, ["role", "content", "tool_calls", "tool_call_id"]);
    if (message.tool_calls !== undefined) validateToolCalls(message.tool_calls);
    if (Array.isArray(message.content)) for (const part of message.content) {
      if (!isRecord(part) || !(part.type === "text" && typeof part.text === "string" || part.type === "image_url" && part.placeholder === "[binary image omitted]" && part.image_url === undefined)) throw new Error("Invalid image placeholder.");
    }
  }
}
function validateRequestPayload(payload: Record<string, unknown>) {
  const sent = payload.sent;
  if (!isRecord(sent) || !hasOnlyKeys(sent, REQUEST_FIELDS)) throw new Error("Unexpected model request field.");
  if (typeof sent.model !== "string" || !sent.model || !Array.isArray(sent.messages) || !sent.messages.length || sent.messages.length > 820 || typeof sent.max_tokens !== "number" || !Number.isSafeInteger(sent.max_tokens) || sent.max_tokens < 1 || typeof sent.temperature !== "number" || !Number.isFinite(sent.temperature) || typeof sent.stream !== "boolean") throw new Error("Invalid model request.");
  validateRequestMessages(sent.messages);
  if (!isRecord(payload.effective) || (payload.effective.useAdapter !== undefined && typeof payload.effective.useAdapter !== "boolean") || typeof payload.effective.reuseCachedPrefixes !== "boolean" || !isRecord(payload.effective.settings)) throw new Error("Invalid effective settings.");
}
function validateResponseChoices(choices: unknown) {
  if (choices !== undefined && !Array.isArray(choices)) throw new Error("Invalid model response.");
  if (!Array.isArray(choices)) return;
  for (const choice of choices) {
    if (!isRecord(choice)) throw new Error("Invalid response choice.");
    requireKeys(choice, ["index", "finish_reason", "message", "delta"]);
    for (const key of ["message", "delta"]) if (choice[key] !== undefined) {
      const message = choice[key];
      if (!isRecord(message)) throw new Error("Invalid response message.");
      requireKeys(message, ["role", "content", "tool_calls"]);
      if (message.tool_calls !== undefined) validateToolCalls(message.tool_calls);
      if (message.content !== undefined && message.content !== null && typeof message.content !== "string") throw new Error("Invalid response text.");
    }
  }
}
function validateUsage(usage: unknown) {
  if (usage === undefined) return;
  if (!isRecord(usage)) throw new Error("Invalid trace usage.");
  requireKeys(usage, ["prompt_tokens", "completion_tokens", "total_tokens"]);
}
function allowedPayloadFields(kind: typeof TRACE_KINDS[number]) {
  return kind === "request" ? ["sent", "effective"] : kind === "response" ? ["choices", "usage", "failure"] : kind === "tool" ? ["call", "result"] : ["reason", "status"];
}
function entry(value: unknown): TraceEntry {
  if (!isRecord(value) || !isOneOf(TRACE_PHASES, value.phase) || !isOneOf(TRACE_KINDS, value.kind) || !isRecord(value.payload) || !hasOnlyKeys(value, ["phase", "kind", "payload"])) throw new Error("Invalid trace record.");
  rejectPrivateFields(value.payload);
  if (!hasOnlyKeys(value.payload, allowedPayloadFields(value.kind))) throw new Error("Unexpected trace payload.");
  if (value.kind === "request") validateRequestPayload(value.payload);
  if (value.kind === "response") validateResponseChoices(value.payload.choices);
  validateUsage(value.payload.usage);
  if (value.kind === "tool" && (!isRecord(value.payload.call) || !(isRecord(value.payload.result) || Array.isArray(value.payload.result)))) throw new Error("Invalid tool result.");
  if (value.kind === "failure" && (typeof value.payload.reason !== "string" || value.payload.reason.length > 256)) throw new Error("Invalid trace failure.");
  return { phase: value.phase, kind: value.kind, payload: value.payload };
}
export function traceEventReader(requestId?: string) {
  let sequence = 0, record = 1, buffer = "", total = 0, ended = false;
  return { get pending() { return buffer; }, read(type: string, value: unknown): TraceUpdate | undefined {
    if (!requestId || !isRecord(value) || value.version !== 1 || value.requestId !== requestId || value.sequence !== sequence + 1 || ended) throw new Error("The request trace could not be verified.");
    sequence++;
    if (type === "chat-trace-end") {
      if (buffer || value.records !== record - 1 || typeof value.complete !== "boolean" || typeof value.reason !== "string" || value.reason.length > 128 || !hasOnlyKeys(value, ["version", "requestId", "sequence", "records", "complete", "reason"])) throw new Error("Invalid trace completion.");
      ended = true; return { complete: value.complete, reason: value.reason };
    }
    if (type !== "chat-trace" || value.record !== record || typeof value.data !== "string" || bytes(value.data) > 4096 || typeof value.last !== "boolean" || !hasOnlyKeys(value, ["version", "requestId", "sequence", "record", "data", "last"])) throw new Error("Invalid trace chunk.");
    total += bytes(value.data); if (total > MAX_TRACE_BYTES) throw new Error("Request trace exceeded its byte limit.");
    buffer += value.data;
    if (!value.last) return;
    const size = bytes(buffer) + buffer.length * 2;
    const parsed = entry(JSON.parse(buffer)); buffer = ""; record++;
    return { entry: parsed, bytes: size };
  } };
}
export function parseFailureTrace(value: unknown, requestId?: string): RequestTrace {
  if (!requestId || !isRecord(value) || value.version !== 1 || value.requestId !== requestId || value.complete !== false || typeof value.reason !== "string" || value.reason.length > 128 || !Array.isArray(value.records)) throw new Error("Invalid failure trace.");
  const raw = JSON.stringify(value.records);
  if (bytes(raw) > MAX_TRACE_BYTES) throw new Error("Request trace exceeded its byte limit.");
  return { version: 1, requestId, records: value.records.map(entry), complete: false, reason: value.reason, bytes: bytes(raw) + raw.length * 2 };
}
export function validatedTraceStream(stream: ReadableStream<Uint8Array>, requestId?: string) {
  const reader = traceEventReader(requestId), decoder = new TextDecoder("utf-8", { fatal: true }), encoder = new TextEncoder(); let buffer = ""; let pendingFrames: string[] = []; let framedBytes = 0;
  return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true }); let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, match.index); buffer = buffer.slice(match.index + match[0].length);
        if (bytes(block) > 1048576) throw new Error("Stream event exceeded its limit.");
        const type = block.split(/\r?\n/).find(l => l.startsWith("event:"))?.slice(6).trim();
        if (type?.startsWith("chat-trace")) {
          if (bytes(block) > 32768) throw new Error("Trace event exceeded its limit.");
          const data = block.split(/\r?\n/).filter(l => l.startsWith("data:")).map(l => l.slice(5).trimStart()).join("\n");
          pendingFrames.push(block + "\n\n"); framedBytes += bytes(block) + 2;
          if (framedBytes > MAX_TRACE_BYTES * 3) throw new Error("Framed trace exceeded its limit.");
          const update = reader.read(type, JSON.parse(data));
          if (update) {
            for (const frame of pendingFrames) controller.enqueue(encoder.encode(frame));
            pendingFrames = []; framedBytes = 0;
          }
          continue;
        }
        controller.enqueue(encoder.encode(block + "\n\n"));
      }
      if (bytes(buffer) > 1048576) throw new Error("Stream event exceeded its limit.");
    },
    flush() { buffer += decoder.decode(); if (buffer.trim() || pendingFrames.length) throw new Error("Incomplete stream event."); },
  }));
}

export async function readFailureTrace(response: Response, requestId: string, signal?: AbortSignal) {
  const reader = response.body!.getReader(); const decoder = new TextDecoder("utf-8", {fatal:true}); let text = "", size = 0;
  try {
    while (true) {
      signal?.throwIfAborted(); const {value,done} = await reader.read(); if (done) break;
      size += value.byteLength; if (size > MAX_TRACE_BYTES + 4096) throw new Error("Failure trace exceeded its limit.");
      text += decoder.decode(value, {stream:true});
    }
    text += decoder.decode(); const value = JSON.parse(text);
    return value.trace ? parseFailureTrace(value.trace,requestId) : undefined;
  } finally { await reader.cancel().catch(() => {});reader.releaseLock(); }
}
