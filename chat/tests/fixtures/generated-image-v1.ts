import { isOneOf, isRecord } from "../../src/lib/narrowing";

export const IMAGE_STATES = ["submitting", "queued", "generating", "completed", "failed", "cancelled", "expired"] as const;
export type ImageState = typeof IMAGE_STATES[number];
export type GeneratedImage = { version: 1; prompt: string; requestId: string; jobId?: string; status: ImageState; cancellationRequested?: boolean };
export function parseGeneratedImage(value: unknown): GeneratedImage | undefined {
  if (!isRecord(value)) return;
  const v = value;
  if (v.version !== 1 || typeof v.prompt !== "string" || !v.prompt.trim() || v.prompt.length > 2000
    || typeof v.requestId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(v.requestId)
    || !isOneOf(IMAGE_STATES, v.status)
    || (v.jobId !== undefined && (typeof v.jobId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(v.jobId)))) return;
  return { version: 1, prompt: v.prompt, requestId: v.requestId, status: v.status,
    ...(typeof v.jobId === "string" ? { jobId: v.jobId } : {}), ...(v.cancellationRequested === true ? { cancellationRequested: true } : {}) };
}
export function imagePending(image: GeneratedImage) { return ["submitting", "queued", "generating"].includes(image.status); }

export function imageFailureStatus(image: GeneratedImage, httpStatus: number): ImageState {
  if (httpStatus === 410) return "expired";
  if ([400,403,404].includes(httpStatus) || (!image.jobId && [409,429].includes(httpStatus))) return "failed";
  return image.status;
}
