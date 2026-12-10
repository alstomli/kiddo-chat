import { hasOnlyKeys, isRecord } from "./narrowing";

export const IMAGE_PROMPT_EVENT = "image-prompt";
export const MAX_IMAGE_PROMPT_LENGTH = 2000;
export const MAX_IMAGE_SEED = 2 ** 32 - 1;
export const jobIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const IMAGE_SIZES = [{ width: 1024, height: 1024 }, { width: 832, height: 1216 }, { width: 1216, height: 832 }] as const;
/** An image prompt and the size of the picture to draw from it: what every picture type below shares. */
export type ImagePrompt = { prompt: string; width: number; height: number };
/** The gateway's image-prompt event. */
export type ImagePromptEvent = ImagePrompt & { version: 1 };
/** What the browser submits to have a picture drawn; the server picks a seed only when none is given. */
export type PictureRequest = ImagePrompt & { seed?: number };
const INVALID_IMAGE_PROMPT = "The picture request could not be read. Please ask again.";
const MAX_EVENT_BYTES = 1048576;
const EVENTS_ALLOWED_AFTER_PROMPT = ["chat-trace", "chat-trace-end", "chat-timing"];

export function imageSizeAllowed(width: unknown, height: unknown) {
  return IMAGE_SIZES.some(size => size.width === width && size.height === height);
}

export function imagePromptText(value: unknown) {
  if (typeof value !== "string") return undefined;
  const prompt = value.trim();
  return prompt && prompt.length <= MAX_IMAGE_PROMPT_LENGTH ? prompt : undefined;
}

/** The picture an earlier reply drew, sent with that reply so the model sees its generate_image call. Exactly what a fresh call could have produced. */
export function parseHistoryPicture(value: unknown): ImagePrompt {
  if (!isRecord(value) || !hasOnlyKeys(value, ["prompt", "width", "height"])) throw new Error("Invalid conversation.");
  const prompt = imagePromptText(value.prompt);
  if (prompt === undefined || prompt !== value.prompt || !imageSizeAllowed(value.width, value.height)) throw new Error("Invalid conversation.");
  return { prompt, width: Number(value.width), height: Number(value.height) };
}

export function parseImagePrompt(value: unknown): ImagePromptEvent {
  if (!isRecord(value) || !hasOnlyKeys(value, ["version", "prompt", "width", "height"]) || value.version !== 1) throw new Error(INVALID_IMAGE_PROMPT);
  const prompt = imagePromptText(value.prompt);
  if (prompt === undefined || prompt !== value.prompt || !imageSizeAllowed(value.width, value.height)) throw new Error(INVALID_IMAGE_PROMPT);
  return { version: 1, prompt, width: Number(value.width), height: Number(value.height) };
}

export function imagePromptReader() {
  let prompt: ImagePromptEvent | undefined;
  return {
    read(eventName: string | undefined, data: string): ImagePromptEvent | undefined {
      if (eventName === IMAGE_PROMPT_EVENT) {
        if (prompt) throw new Error(INVALID_IMAGE_PROMPT);
        prompt = parseImagePrompt(JSON.parse(data));
        return prompt;
      }
      if (prompt && data && data !== "[DONE]" && !EVENTS_ALLOWED_AFTER_PROMPT.includes(eventName ?? "")) throw new Error(INVALID_IMAGE_PROMPT);
      return undefined;
    },
  };
}

export function validatedImagePromptStream(stream: ReadableStream<Uint8Array>) {
  const source = stream.getReader(); const decoder = new TextDecoder(); const encoder = new TextEncoder(); const prompts = imagePromptReader(); let buffer = "";
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let output = "";
      while (!output) {
        const { value, done } = await source.read();
        buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
        let match;
        while ((match = /\r?\n\r?\n/.exec(buffer))) {
          if (match.index > MAX_EVENT_BYTES) throw new Error("Stream event exceeded its limit.");
          const block = buffer.slice(0, match.index); buffer = buffer.slice(match.index + match[0].length);
          const lines = block.split(/\r?\n/);
          const eventName = lines.find(l => l.startsWith("event:"))?.slice(6).trim();
          const data = lines.filter(l => l.startsWith("data:")).map(l => l.slice(5).trimStart()).join("\n");
          const prompt = prompts.read(eventName, data);
          output += prompt ? `event: ${IMAGE_PROMPT_EVENT}\ndata: ${JSON.stringify(prompt)}\n\n` : block + "\n\n";
        }
        if (buffer.length > MAX_EVENT_BYTES) throw new Error("Stream event exceeded its limit.");
        if (done) {
          output += buffer; buffer = "";
          if (output) controller.enqueue(encoder.encode(output));
          controller.close(); return;
        }
      }
      controller.enqueue(encoder.encode(output));
    },
    cancel(reason) { return source.cancel(reason); },
  });
}

