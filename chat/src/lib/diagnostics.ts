import { isRecord } from "./narrowing";
import { MAX_SESSION_TRACE_BYTES } from "./request-trace";
import type { RequestTrace } from "./request-trace";
import type { ChatSettings } from "./chat-settings";
import { answerModelLabel, type ModelId } from "./models";
const MAX_RETAINED_DIAGNOSTICS = 100;
const MAX_FULL_TRACES = 8;
export const DIAGNOSTICS_HEADER = "X-Chat-Diagnostics";
export type GatewayTimings = {
  contextFitMs: number | null; upstreamFirstContentMs: number | null;
  gatewayFirstContentMs: number | null; gatewayTotalMs: number | null;
};
export type GatewayTimingEvent = { version: 1; requestId: string; timings: GatewayTimings };
export type BrowserTimings = {
  firstContentMs: number | null; firstRenderMs: number | null;
  completionMs: number | null; elapsedMs: number | null;
};
export type TokenUsage = { promptTokens: number; outputTokens: number };
export type GatewayDiagnostic = {
  version: 1; requestId: string; model: string;
  inputTokensBefore: number | null; inputTokensAfter: number | null;
  lastCountedInputTokens: number | null; outputBudget: number | null;
  safetyReserve: number | null; contextBudget: number | null;
  gatewayTrimmedMessages: number; reuseCachedPrefixes: boolean | null;
};
export type DiagnosticRecord = {
  id: string; createdAt: string;
  trace?: RequestTrace;
  selectedModel?: ModelId;
  useAdapter?: boolean;
  status: "pending" | "streaming" | "completed" | "stopped" | "interrupted" | "error";
  browserOriginalMessages: number; browserSentMessages: number;
  browserOriginalBytes: number; browserSentBytes: number;
  outputBudget: number; safetyReserve: number; contextBudget: number;
  reuseCachedPrefixes: boolean;
  settings: ChatSettings; temperature: number;
  gateway: GatewayDiagnostic | null; usage: TokenUsage | null; finishReason: string | null;
  browserStartedAt?: number; browserTimings?: BrowserTimings; gatewayTimings?: GatewayTimings;
};
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function parseUsage(value: unknown): TokenUsage | null {
  if (!isRecord(value)) return null;
  return count(value.prompt_tokens) && count(value.completion_tokens)
    ? { promptTokens: value.prompt_tokens, outputTokens: value.completion_tokens } : null;
}

const isOptionalDuration = (value: unknown): value is number | null => value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0);

export function parseTimingEvent(value: unknown): GatewayTimingEvent | null {
  if (!isRecord(value)) return null;
  if (value.version !== 1 || typeof value.requestId !== "string" || !/^[a-f0-9]{32}$/.test(value.requestId) || !isRecord(value.timings)) return null;
  const { contextFitMs, upstreamFirstContentMs, gatewayFirstContentMs, gatewayTotalMs } = value.timings;
  if (!isOptionalDuration(contextFitMs) || !isOptionalDuration(upstreamFirstContentMs) || !isOptionalDuration(gatewayFirstContentMs) || !isOptionalDuration(gatewayTotalMs)) return null;
  return { version: 1, requestId: value.requestId, timings: { contextFitMs, upstreamFirstContentMs, gatewayFirstContentMs, gatewayTotalMs } };
}

export function parseDiagnosticHeader(raw: string | null): GatewayDiagnostic | null {
  if (!raw || raw.length > 4096) return null;
  try {
    const value = JSON.parse(raw);
    if (!value || value.version !== 1 || typeof value.requestId !== "string" || !/^[a-f0-9]{32}$/.test(value.requestId) || typeof value.model !== "string" || value.model.length > 256) return null;
    const numeric = ["inputTokensBefore", "inputTokensAfter", "lastCountedInputTokens", "outputBudget", "safetyReserve", "contextBudget"] as const;
    for (const key of numeric) if (value[key] !== null && !count(value[key])) return null;
    if (!count(value.gatewayTrimmedMessages) || value.gatewayTrimmedMessages % 2 !== 0 || ![true, false, null].includes(value.reuseCachedPrefixes)) return null;
    return {
      version: 1, requestId: value.requestId, model: value.model,
      inputTokensBefore: value.inputTokensBefore, inputTokensAfter: value.inputTokensAfter,
      lastCountedInputTokens: value.lastCountedInputTokens, outputBudget: value.outputBudget,
      safetyReserve: value.safetyReserve, contextBudget: value.contextBudget,
      gatewayTrimmedMessages: value.gatewayTrimmedMessages, reuseCachedPrefixes: value.reuseCachedPrefixes,
    };
  } catch { return null; }
}

export function diagnosticValues(record: DiagnosticRecord) {
  const g = record.gateway;
  const output = g?.outputBudget ?? record.outputBudget;
  const reserve = g?.safetyReserve ?? record.safetyReserve;
  const context = g?.contextBudget ?? record.contextBudget;
  const after = g?.inputTokensAfter ?? null;
  return {
    request_id: g?.requestId ?? record.id, created_at: record.createdAt, status: record.status,
    selected_model: record.selectedModel ? answerModelLabel(record.selectedModel, record.useAdapter) : null,
    model: g?.model ?? null, browser_messages_before: record.browserOriginalMessages,
    browser_messages_sent: record.browserSentMessages,
    browser_bytes_before: record.browserOriginalBytes, browser_bytes_sent: record.browserSentBytes,
    browser_trimmed_messages: record.browserOriginalMessages - record.browserSentMessages,
    gateway_trimmed_messages: g?.gatewayTrimmedMessages ?? null,
    input_tokens_before: g?.inputTokensBefore ?? null, input_tokens_sent: after,
    last_counted_input_tokens: g?.lastCountedInputTokens ?? null,
    removed_tokens: after !== null && g?.inputTokensBefore !== null && g?.inputTokensBefore !== undefined ? g.inputTokensBefore - after : null,
    output_budget: output, safety_reserve: reserve, context_budget: context,
    unreserved_tokens: after === null ? null : context - after - output - reserve,
    actual_prompt_tokens: record.usage?.promptTokens ?? null,
    actual_output_tokens: record.usage?.outputTokens ?? null, finish_reason: record.finishReason,
    prefix_reuse: (g?.reuseCachedPrefixes ?? record.reuseCachedPrefixes) ? "allowed" : "bypassed",
    temperature: record.temperature, input_character_limit: record.settings.inputCharacters,
    history_message_limit: record.settings.historyMessages, history_byte_limit: record.settings.historyBytes,
    request_byte_limit: record.settings.requestBytes, timeout_seconds: record.settings.timeoutSeconds,
    browser_first_content_ms: record.browserTimings?.firstContentMs ?? null,
    browser_first_render_ms: record.browserTimings?.firstRenderMs ?? null,
    browser_completion_ms: record.browserTimings?.completionMs ?? null,
    browser_elapsed_ms: record.browserTimings?.elapsedMs ?? null,
    gateway_context_fit_ms: record.gatewayTimings?.contextFitMs ?? null,
    gateway_upstream_first_content_ms: record.gatewayTimings?.upstreamFirstContentMs ?? null,
    gateway_first_content_ms: record.gatewayTimings?.gatewayFirstContentMs ?? null,
    gateway_total_ms: record.gatewayTimings?.gatewayTotalMs ?? null,
  };
}

export function diagnosticsCsv(records: DiagnosticRecord[]): string {
  return rowsToCsv(records.map(diagnosticValues));
}

export function rowsToCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]);
  const cell = (value: unknown) => {
    let text = value === null ? "" : String(value);
    if (/^[\s]*[=+\-@]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return [keys.map(cell).join(","), ...rows.map(row => keys.map(key => cell(row[key])).join(","))].join("\r\n") + "\r\n";
}

export function retainDiagnostics(records: DiagnosticRecord[]) {
  let total = records.reduce((n,r) => n + (r.trace?.bytes ?? 0),0);
  let count = records.filter(r => r.trace && !r.trace.evicted).length;
  return records.map(r => {
    if (r.trace && !r.trace.evicted && (total > MAX_SESSION_TRACE_BYTES || count > MAX_FULL_TRACES)) {
      total -= r.trace.bytes; count--;
      return {...r,trace:{...r.trace,records:[],partial:undefined,bytes:0,complete:false,reason:"session_eviction",evicted:true}};
    }
    return r;
  }).slice(-MAX_RETAINED_DIAGNOSTICS);
}
