export const MODEL = { id: "4bit", label: "Qwen3.8-27B-4bit", alias: "qwen-4bit" } as const;
export const MODELS = [MODEL] as const;
export type ModelId = typeof MODEL.id;
export function isModelId(value: unknown): value is ModelId {
  return value === MODEL.id;
}
