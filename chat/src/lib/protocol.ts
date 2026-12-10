import { isRecord } from "./narrowing";
import { traceEventReader, type TraceUpdate } from "./request-trace";
import { validateSettings, jsonBytes, type ChatSettings } from "./chat-settings";
import { parseUsage, parseTimingEvent, type GatewayTimingEvent, type TokenUsage } from "./diagnostics";
import { MODEL } from "./models";
import { validateImageInput } from "./image-input";
import { imagePromptReader, parseHistoryPicture, type ImagePrompt, type ImagePromptEvent } from "./image-generation";
import { validateWebSearch, webEventReader, type WebEvent, type WebSearchRequest } from "./web-search";
const ignoreUnusableTiming = () => {};
export const STALE_TAB_ERROR = "Kiddo Chat now has one model and no adapter. Reload the page to keep chatting.";
/** A conversation turn. An assistant reply that drew a picture carries it, so the gateway can show the model its generate_image call. */
export type ChatMessage = { role: "user" | "assistant"; content: string; picture?: ImagePrompt };
export type ChatInput = { messages: ChatMessage[]; max_tokens: number; temperature: number; settings: ChatSettings; image?: string; webSearch?: WebSearchRequest };

export function validateInput(value: unknown): ChatInput {
  if (!isRecord(value)) throw new Error("Please send a message.");
  const data = value;
  if (Object.hasOwn(data, "useAdapter") || (Object.hasOwn(data, "model") && data.model !== MODEL.id)) throw new Error(STALE_TAB_ERROR);
  const webSearch = validateWebSearch(data.webSearch);
  if (Object.hasOwn(data, "docsMode") || Object.hasOwn(data, "docsPassages"))
    throw new Error("Docs mode has been removed. Send a regular chat request without docsMode or docsPassages.");
  let image: string | undefined;
  if (data.image !== undefined) {
    if (webSearch) throw new Error("Use web search and image attachments in separate messages.");
    image = validateImageInput(data.image);
  }
  if (!Array.isArray(data.messages) || !data.messages.length || data.messages.length > 800)
    throw new Error("Start a new conversation or send fewer messages.");
  const messages = data.messages.map((item: unknown, index: number): ChatMessage => {
    if (!isRecord(item)) throw new Error("Invalid conversation.");
    const m = item;
    const role = index % 2 === 0 ? "user" : "assistant";
    if (m.role !== role || typeof m.content !== "string" || !m.content.trim())
      throw new Error("Conversation messages must alternate between you and the assistant.");
    if (m.picture === undefined) return { role, content: m.content };
    if (role !== "assistant") throw new Error("Invalid conversation.");
    return { role, content: m.content, picture: parseHistoryPicture(m.picture) };
  });
  if (messages.at(-1)?.role !== "user") throw new Error("The last message must be yours.");
  const settings = validateSettings(data.settings);
  const max_tokens = data.max_tokens ?? settings.outputTokens;
  const temperature = data.temperature ?? 0.7;
  if (typeof max_tokens !== "number" || !Number.isInteger(max_tokens) || max_tokens < 128 || max_tokens > 10240)
    throw new Error("Choose a response length between 128 and 10240 tokens.");
  if (typeof temperature !== "number" || !Number.isFinite(temperature) || temperature < 0 || temperature > 1.5)
    throw new Error("Temperature must be between 0 and 1.5.");
  if (data.settings !== undefined && max_tokens !== settings.outputTokens) throw new Error("Conflicting output budget.");
  settings.outputTokens = max_tokens;
  validateSettings(settings);
  if (messages.at(-1)!.content.length > settings.inputCharacters) throw new Error("Input character limit exceeded.");
  if (messages.length > settings.historyMessages || jsonBytes(messages) > settings.historyBytes) throw new Error("History limit exceeded.");
  const input: ChatInput = { messages, max_tokens, temperature, settings,
    ...(image === undefined ? {} : { image }), ...(webSearch ? { webSearch } : {}) };
  if (jsonBytes({ ...input, stream: true }) > settings.requestBytes) throw new Error("Request byte limit exceeded.");
  return input;
}

export async function consumeCompletion(
  stream: ReadableStream<Uint8Array>, onDelta: (text: string) => void,
  onFinish?: (reason: string) => void,
  onUsage?: (usage: TokenUsage) => void,
  onTiming?: (event: GatewayTimingEvent) => void,
  onWebEvent?: (event: WebEvent) => void,
  trace?: { requestId: string; onUpdate: (update: TraceUpdate) => void },
  onImagePrompt?: (prompt: ImagePromptEvent) => void,
) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = false;
  const webEvents = webEventReader();
  const traceEvents = traceEventReader(trace?.requestId);
  const imagePrompts = imagePromptReader();
  function event(block: string) {
    const eventName = block.split(/\r?\n/).find(line => line.startsWith("event:"))?.slice(6).trim();
    const data = block.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
    if (!data) return;
    const imagePrompt = imagePrompts.read(eventName, data);
    if (imagePrompt) { onImagePrompt?.(imagePrompt); return; }
    if (eventName?.startsWith("chat-trace")) {
      const update = traceEvents.read(eventName, JSON.parse(data));
      if (update) trace!.onUpdate(update);
      return;
    }
    if (eventName?.startsWith("web-")) {
      if (onWebEvent) onWebEvent(webEvents.read(eventName, JSON.parse(data)));
      return;
    }
    if (eventName === "chat-timing") {
      try { const timing = parseTimingEvent(JSON.parse(data)); if (timing) onTiming?.(timing); } catch { ignoreUnusableTiming(); }
      return;
    }
    if (data === "[DONE]") {
      if (onWebEvent && !webEvents.complete) throw new Error("Web search ended before its result was verified. Please retry.");
      completed = true; return;
    }
    const item = JSON.parse(data);
    if (item.error) throw new Error(typeof item.error === "string" ? item.error : item.error.message ?? "The response was interrupted.");
    const usage = parseUsage(item.usage);
    if (usage) onUsage?.(usage);
    const choice = item.choices?.[0];
    if (typeof choice?.delta?.content === "string") onDelta(choice.delta.content);
    if (typeof choice?.finish_reason === "string") onFinish?.(choice.finish_reason);
  }
  try {
    while (!completed) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        if (boundary.index > 1048576) throw new Error("Stream event exceeded its limit.");
        event(buffer.slice(0, boundary.index));
        buffer = buffer.slice(boundary.index + boundary[0].length);
      }
      if (buffer.length > 1048576) throw new Error("Stream event exceeded its limit.");
      if (done) break;
    }
    if (!completed) throw new Error("The connection ended before the reply finished. You can retry.");
  } finally {
    const partial = traceEvents.pending + (buffer.trim() ? `\n[Incomplete SSE frame]\n${buffer}` : "");
    if (trace && partial) trace.onUpdate({partial,bytes:new TextEncoder().encode(partial).length+partial.length*2});
    await reader.cancel().catch(() => {}); reader.releaseLock();
  }
}
