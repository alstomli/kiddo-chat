import { MAX_IMAGE_SEED, imagePromptText, imageSizeAllowed, jobIdPattern } from "./image-generation";
import { hasOnlyKeys, isRecord } from "./narrowing";

export const GENERATED_IMAGE_VERSION = 3;
export type GeneratedImage = { version: typeof GENERATED_IMAGE_VERSION; prompt: string; width: number; height: number; seed?: number; jobId?: string };

export const isImageSeed = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_IMAGE_SEED;

export function parseGeneratedImage(value: unknown): GeneratedImage | undefined {
  if (!isRecord(value) || value.version !== GENERATED_IMAGE_VERSION || !hasOnlyKeys(value, ["version", "prompt", "width", "height", "seed", "jobId"])) return undefined;
  const prompt = imagePromptText(value.prompt);
  if (prompt === undefined || prompt !== value.prompt || !imageSizeAllowed(value.width, value.height)) return undefined;
  if (value.seed !== undefined && !isImageSeed(value.seed)) return undefined;
  if (value.jobId !== undefined && (typeof value.jobId !== "string" || !jobIdPattern.test(value.jobId))) return undefined;
  return { version: GENERATED_IMAGE_VERSION, prompt, width: Number(value.width), height: Number(value.height),
    ...(value.seed === undefined ? {} : { seed: value.seed }), ...(value.jobId === undefined ? {} : { jobId: value.jobId }) };
}
