import { isModelId, type ModelId } from "./models";
import { parseSourceMetadata, type SourceMetadata } from "./history-metadata";
import { isRecord } from "./narrowing";
import { parseWebMetadata, type WebSearchMetadata } from "./web-search";
import type { PictureRequest } from "./image-jobs";
export type Message = { id: string; role: "user" | "assistant"; content: string; state?: "complete" | "stopped" | "error"; note?: string; model?: ModelId; imageName?: string; docsMode?: true; docsSources?: SourceMetadata[]; searchRequested?: true; webSearch?: WebSearchMetadata; picture?: PictureRequest };
export type Conversation = { id: string; title: string; updatedAt: number; messages: Message[]; model: ModelId };
export const STORAGE_KEY = "qwen-chat.conversations.v1";

const carriesGeneratedImage = (message: unknown) =>
  typeof message === "object" && message !== null && "generatedImage" in message && message.generatedImage != null;

function withoutGeneratedImageKey(message: Message): Message {
  if (!("generatedImage" in message)) return message;
  const { generatedImage: _absent, ...rest } = message;
  return rest;
}

export const dropGeneratedImages = (messages: Message[]): Message[] =>
  messages.filter(message => !carriesGeneratedImage(message)).map(withoutGeneratedImageKey);

export function isCurrentModelChat(value: { model?: unknown; messages?: unknown }) {
  return isModelId(value.model)
    && (value.messages === undefined || (Array.isArray(value.messages) && value.messages.every(message => carriesGeneratedImage(message)
      || (isRecord(message) && (message.role !== "assistant" || isModelId(message.model))))));
}

function withoutRetiredUseAdapter<T extends { useAdapter?: unknown }>(value: T): Omit<T, "useAdapter"> {
  const { useAdapter: _retired, ...rest } = value;
  return rest;
}

export function parseConversations(raw: string | null): Conversation[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter(c => c && typeof c.id === "string" && typeof c.title === "string" && typeof c.updatedAt === "number" && Array.isArray(c.messages) && c.messages.every((m: Message) => m && typeof m.id === "string" && ["user", "assistant"].includes(m.role) && typeof m.content === "string") && isCurrentModelChat(c)).slice(0, 100).map(c => {
      const chat = withoutRetiredUseAdapter<Conversation & { useAdapter?: unknown }>(c);
      return { ...chat,
        messages: dropGeneratedImages(c.messages).map((message: Message & { useAdapter?: unknown }) => {
          const { picture: _notSavedYet, ...m } = withoutRetiredUseAdapter(message);
          return m.role === "assistant" ? { ...m, docsSources: parseSourceMetadata(m.docsSources), webSearch: parseWebMetadata(m.webSearch) } :
            { ...m, webSearch: undefined, searchRequested: m.searchRequested === true ? true : undefined, docsMode: m.docsMode === true ? true : undefined, imageName: typeof m.imageName === "string" ? m.imageName.slice(0, 160) : undefined };
        }) };
    });
  } catch { return []; }
}
export function completedHistory(messages: Message[]) {
  const result: { role: "user" | "assistant"; content: string }[] = [];
  let user: Message | undefined;
  for (const message of messages) {
    if (message.role === "user") user = message;
    else if (user && message.content && message.state !== "error") {
      result.push({ role: "user", content: user.content }, { role: "assistant", content: message.content }); user = undefined;
    }
  }
  return result;
}
