import { isRecord } from "./narrowing";
const REFERENCE_SIZE = 1024;
const MAX_SAVED_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_REFERENCE_JPEG_BYTES = 2 * 1024 * 1024;
export const REFERENCE_MAX_BYTES = 3 * 1024 * 1024;
export const IMAGE_REQUEST_MAX_BYTES = 4 * 1024 * 1024 + 16 * 1024;
export type ImageReference = { sourceImageId: string; dataUrl: string };
export function referenceEditingAvailable(value: unknown) {
  if (!isRecord(value)) return false;
  return value.enabled === true && value.version === 1 && value.maxReferenceImages === 1 && value.width === REFERENCE_SIZE && value.height === REFERENCE_SIZE
    && value.maxImageBytes === REFERENCE_MAX_BYTES && value.maxRequestBytes === IMAGE_REQUEST_MAX_BYTES
    && Array.isArray(value.mimeTypes) && value.mimeTypes.includes("image/png") && value.mimeTypes.includes("image/jpeg");
}

export async function prepareImageReference(blob: Blob, sourceImageId: string, signal: AbortSignal): Promise<ImageReference> {
  signal.throwIfAborted();
  if (blob.type !== "image/png" || blob.size > MAX_SAVED_IMAGE_BYTES) throw new Error("This saved image can't be used as a reference.");
  const bitmap = await createImageBitmap(blob);
  let encoded: Blob | null = null;
  try {
    if (bitmap.width !== REFERENCE_SIZE || bitmap.height !== REFERENCE_SIZE) throw new Error("The saved image has unexpected dimensions.");
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = REFERENCE_SIZE;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("This browser couldn't prepare the reference image.");
    context.fillStyle = "#ffffff"; context.fillRect(0, 0, REFERENCE_SIZE, REFERENCE_SIZE); context.drawImage(bitmap, 0, 0);
    for (const quality of [0.9, 0.8, 0.7, 0.6, 0.5]) {
      signal.throwIfAborted();
      encoded = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
      if (encoded?.type === "image/jpeg" && encoded.size <= MAX_REFERENCE_JPEG_BYTES) break;
    }
    if (!encoded || encoded.type !== "image/jpeg" || encoded.size > MAX_REFERENCE_JPEG_BYTES) throw new Error("The reference image is too large. Try a different saved image.");
  } finally { bitmap.close(); }
  signal.throwIfAborted();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader(); const abort = () => reader.abort();
    signal.addEventListener("abort", abort, { once: true });
    const cleanup = () => signal.removeEventListener("abort", abort);
    reader.onload = () => { cleanup(); resolve(String(reader.result)); };
    reader.onerror = () => { cleanup(); reject(new Error("The reference image could not be read.")); };
    reader.onabort = () => { cleanup(); reject(new DOMException("Aborted", "AbortError")); };
    reader.readAsDataURL(encoded!);
  });
  signal.throwIfAborted();
  return { sourceImageId, dataUrl };
}
