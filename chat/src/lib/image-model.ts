import { randomInt } from "node:crypto";
import { MAX_IMAGE_SEED, imagePromptText, imageSizeAllowed, jobIdPattern } from "./image-generation";
import { isImageSeed } from "./generated-image";
import { hasOnlyKeys, isRecord } from "./narrowing";

export const IMAGE_STEPS = 28;
export const IMAGE_GUIDANCE = 3.5;
export const MAX_PICTURE_BYTES = 3 * 1024 * 1024;
const MAX_SUBMIT_RESPONSE_BYTES = 16 * 1024;
const MAX_STATUS_RESPONSE_BYTES = Math.ceil(MAX_PICTURE_BYTES / 3) * 4 + 64 * 1024;
const RUNPOD_CALL_TIMEOUT_MS = 60_000;
const RUNPOD_API = "https://api.runpod.ai/v2/";
const endpointPattern = /^[a-z0-9]{1,64}$/i;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_END = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

export type ImageRequest = { prompt: string; width: number; height: number; seed?: number };
export type ImageJobStatus = { status: "waiting" | "drawing" | "failed" } | { status: "done"; image: string };
export class ImageModelError extends Error {}

export function imageModelConfig(env: Record<string, string | undefined> = process.env) {
  const key = env.RUNPOD_IMAGE_API_KEY?.trim(); const endpointId = env.RUNPOD_IMAGE_ENDPOINT_ID?.trim();
  return key && endpointId && endpointPattern.test(endpointId) ? { key, base: RUNPOD_API + endpointId } : undefined;
}
export type ImageModelConfig = NonNullable<ReturnType<typeof imageModelConfig>>;

export function parseImageRequest(value: unknown): ImageRequest {
  if (!isRecord(value) || !hasOnlyKeys(value, ["prompt", "width", "height", "seed"])) throw new Error("Send an image prompt and a size.");
  const prompt = imagePromptText(value.prompt);
  if (prompt === undefined) throw new Error("The image prompt must be 1 to 2,000 characters.");
  if (!imageSizeAllowed(value.width, value.height)) throw new Error("Choose a square, portrait or landscape size.");
  if (value.seed !== undefined && !isImageSeed(value.seed)) throw new Error("A saved seed must be a whole number from 0 to 4,294,967,295.");
  return { prompt, width: Number(value.width), height: Number(value.height), ...(value.seed === undefined ? {} : { seed: value.seed }) };
}

async function runpod(config: ImageModelConfig, path: string, limit: number, signal: AbortSignal, body?: unknown) {
  const response = await fetch(config.base + path, {
    method: body === undefined ? "GET" : "POST", cache: "no-store",
    headers: { Authorization: "Bearer " + config.key, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(RUNPOD_CALL_TIMEOUT_MS)]),
  });
  const text = await boundedText(response, limit);
  return { status: response.status, ok: response.ok, value: text === undefined ? undefined : parseJson(text) };
}

async function boundedText(response: Response, limit: number) {
  const reader = response.body?.getReader(); if (!reader) return "";
  const decoder = new TextDecoder(); let text = ""; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > limit) return undefined;
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

export async function submitImageJob(config: ImageModelConfig, request: ImageRequest, signal: AbortSignal) {
  const seed = request.seed ?? randomInt(0, MAX_IMAGE_SEED + 1);
  const input = { prompt: request.prompt, width: request.width, height: request.height, steps: IMAGE_STEPS, guidance: IMAGE_GUIDANCE, seed };
  const reply = await runpod(config, "/run", MAX_SUBMIT_RESPONSE_BYTES, signal, { input });
  if (!reply.ok || !isRecord(reply.value) || typeof reply.value.id !== "string" || !jobIdPattern.test(reply.value.id)) throw new ImageModelError("The image model did not accept the picture request.");
  return { jobId: reply.value.id, seed };
}

export async function imageJobStatus(config: ImageModelConfig, jobId: string, signal: AbortSignal): Promise<ImageJobStatus> {
  const reply = await runpod(config, "/status/" + jobId, MAX_STATUS_RESPONSE_BYTES, signal);
  if (reply.value === undefined) return { status: "failed" };
  if (reply.status === 404) return { status: "failed" };
  if (!reply.ok || !isRecord(reply.value)) throw new ImageModelError("The image model status is unavailable.");
  switch (reply.value.status) {
    case "IN_QUEUE": return { status: "waiting" };
    case "IN_PROGRESS": return { status: "drawing" };
    case "FAILED": case "CANCELLED": case "TIMED_OUT": return { status: "failed" };
    case "COMPLETED": {
      const png = completedPicture(reply.value.output);
      return png ? { status: "done", image: "data:image/png;base64," + png } : { status: "failed" };
    }
    default: throw new ImageModelError("The image model status is unavailable.");
  }
}

function completedPicture(output: unknown) {
  if (!isRecord(output) || output.error !== undefined || typeof output.image_base64 !== "string") return undefined;
  const encoded = output.image_base64;
  if (encoded.length > Math.ceil(MAX_PICTURE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) return undefined;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.byteLength > MAX_PICTURE_BYTES || !isPng(bytes)) return undefined;
  const width = bytes.readUInt32BE(16); const height = bytes.readUInt32BE(20);
  if ((output.width !== undefined && output.width !== width) || (output.height !== undefined && output.height !== height)) return undefined;
  return bytes.toString("base64");
}

function isPng(bytes: Buffer) {
  return bytes.byteLength > 45 && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)
    && bytes.readUInt32BE(8) === 13 && bytes.toString("latin1", 12, 16) === "IHDR"
    && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0
    && PNG_END.every((byte, index) => bytes[bytes.byteLength - PNG_END.length + index] === byte);
}
