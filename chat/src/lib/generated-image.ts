import { MAX_IMAGE_SEED, imagePromptText, imageSizeAllowed, jobIdPattern, type ImagePrompt, type PictureRequest } from "./image-generation";
import { hasOnlyKeys, isRecord } from "./narrowing";

export const GENERATED_IMAGE_VERSION = 3;
/** The picture metadata saved on an image message; picture bytes are never saved. */
export type GeneratedImage = PictureRequest & { version: typeof GENERATED_IMAGE_VERSION; jobId?: string };

export const isImageSeed = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_IMAGE_SEED;

// Any 32-bit unsigned value is a valid image model seed.
const randomImageSeed = () => globalThis.crypto.getRandomValues(new Uint32Array(1))[0];

/** The picture metadata of a new image message. Its seed is chosen here, before any job exists, so the message can be saved with it at once. */
export function newPicture({ prompt, width, height }: ImagePrompt, seed: () => number = randomImageSeed): GeneratedImage {
  return { version: GENERATED_IMAGE_VERSION, prompt, width, height, seed: seed() };
}

export function parseGeneratedImage(value: unknown): GeneratedImage | undefined {
  if (!isRecord(value) || value.version !== GENERATED_IMAGE_VERSION || !hasOnlyKeys(value, ["version", "prompt", "width", "height", "seed", "jobId"])) return undefined;
  const prompt = imagePromptText(value.prompt);
  if (prompt === undefined || prompt !== value.prompt || !imageSizeAllowed(value.width, value.height)) return undefined;
  if (value.seed !== undefined && !isImageSeed(value.seed)) return undefined;
  if (value.jobId !== undefined && (typeof value.jobId !== "string" || !jobIdPattern.test(value.jobId))) return undefined;
  return { version: GENERATED_IMAGE_VERSION, prompt, width: Number(value.width), height: Number(value.height),
    ...(value.seed === undefined ? {} : { seed: value.seed }), ...(value.jobId === undefined ? {} : { jobId: value.jobId }) };
}
