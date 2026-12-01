import { isRecord } from "./narrowing";
import { MODEL, type ModelId } from "./models";
export const SETTINGS_KEY = "qwen-chat.settings.v1";
export const MODEL_SETTINGS_KEY = "qwen-chat.model-settings.v1";
export const DEFAULT_SETTINGS = {
  inputCharacters: 120000,
  outputTokens: 7680,
  contextTokens: 40960,
  historyMessages: 799,
  historyBytes: 580000,
  requestBytes: 640000,
  timeoutSeconds: 2400,
  safetyTokens: 32,
  reuseCachedPrefixes: true,
};
export type ChatSettings = typeof DEFAULT_SETTINGS;
export const SETTINGS_MAX: ChatSettings = { ...DEFAULT_SETTINGS, outputTokens: 10240, safetyTokens: 4096 };
export const SETTINGS_MIN: ChatSettings = {
  inputCharacters: 1, outputTokens: 128, contextTokens: 256, historyMessages: 1,
  historyBytes: 128, requestBytes: 1024, timeoutSeconds: 1, safetyTokens: 0,
  reuseCachedPrefixes: false,
};
type NumericSetting = Exclude<keyof ChatSettings, "reuseCachedPrefixes">;
export const SETTING_FIELDS: { key: NumericSetting; label: string; help: string }[] = [
  { key: "inputCharacters", label: "Input character limit", help: "Maximum length of your newest message." },
  { key: "outputTokens", label: "Output token budget", help: "Maximum tokens generated per reply." },
  { key: "contextTokens", label: "Context token budget", help: "Input + output + safety reserve must fit." },
  { key: "historyMessages", label: "History message limit", help: "Includes the new message; oldest full exchanges are removed first." },
  { key: "historyBytes", label: "History byte limit", help: "UTF-8 size of messages sent to the model gateway." },
  { key: "requestBytes", label: "Request byte limit", help: "Total request size, including settings. May further reduce history." },
  { key: "timeoutSeconds", label: "Generation timeout (seconds)", help: "Total time allowed for a request, including queue wait, prompt processing, and streaming." },
  { key: "safetyTokens", label: "Safety reserve (tokens)", help: "Extra context space kept free." },
];

export function validateSettings(value: unknown, limits: ChatSettings = SETTINGS_MAX): ChatSettings {
  if (value === undefined) return fitSettings(DEFAULT_SETTINGS, limits);
  if (!isRecord(value)) throw new Error("Invalid chat settings.");
  const data = value;
  if (Object.keys(data).some(key => !Object.hasOwn(DEFAULT_SETTINGS, key))) throw new Error("Unknown chat setting.");
  const reuseCachedPrefixes = Object.hasOwn(data, "reuseCachedPrefixes") ? data.reuseCachedPrefixes : DEFAULT_SETTINGS.reuseCachedPrefixes;
  if (typeof reuseCachedPrefixes !== "boolean") throw new Error("Reuse cached prefixes must be on or off.");
  if (!reuseCachedPrefixes && !limits.reuseCachedPrefixes) throw new Error("Update the gateway to control prefix reuse.");
  const result = { ...DEFAULT_SETTINGS, reuseCachedPrefixes };
  for (const { key, label } of SETTING_FIELDS) {
    const candidate = Object.hasOwn(data, key) ? data[key] : DEFAULT_SETTINGS[key];
    if (typeof candidate !== "number" || !Number.isInteger(candidate) || candidate < SETTINGS_MIN[key] || candidate > limits[key])
      throw new Error(`${label} must be between ${SETTINGS_MIN[key]} and ${limits[key]}.`);
    result[key] = candidate;
  }
  if (result.outputTokens + result.safetyTokens >= result.contextTokens)
    throw new Error("Context budget must leave room for input after output and safety tokens.");
  return result;
}

export function fitSettings(value: unknown, limits: ChatSettings = SETTINGS_MAX): ChatSettings {
  const data = isRecord(value) ? value : {};
  const result = { ...DEFAULT_SETTINGS };
  result.reuseCachedPrefixes = limits.reuseCachedPrefixes && typeof data.reuseCachedPrefixes === "boolean" ? data.reuseCachedPrefixes : true;
  for (const { key } of SETTING_FIELDS) {
    const candidate = data[key];
    result[key] = Math.max(SETTINGS_MIN[key], Math.min(limits[key], typeof candidate === "number" && Number.isInteger(candidate) ? candidate : DEFAULT_SETTINGS[key]));
  }
  result.safetyTokens = Math.min(result.safetyTokens, result.contextTokens - SETTINGS_MIN.outputTokens - 1);
  if (result.outputTokens + result.safetyTokens >= result.contextTokens) {
    const reserveLeavingInputSpace = Math.floor(result.contextTokens / 4);
    result.safetyTokens = Math.min(result.safetyTokens, reserveLeavingInputSpace);
    result.outputTokens = Math.max(SETTINGS_MIN.outputTokens, Math.floor((result.contextTokens - result.safetyTokens) / 2));
  }
  result.outputTokens = Math.min(result.outputTokens, result.contextTokens - result.safetyTokens - 1);
  return result;
}

export function parseSettings(raw: string | null): ChatSettings {
  try { return fitSettings(JSON.parse(raw ?? "null")); } catch { return { ...DEFAULT_SETTINGS }; }
}

export type StoredModelSettings = Record<ModelId, ChatSettings>;
export function parseModelSettings(raw: string | null): ChatSettings {
  let value: unknown;
  try { value = JSON.parse(raw ?? "null"); } catch { value = null; }
  return isRecord(value) && value[MODEL.id] ? fitSettings(value[MODEL.id]) : { ...DEFAULT_SETTINGS };
}
export function storedModelSettings(settings: ChatSettings): StoredModelSettings {
  return { [MODEL.id]: settings };
}

export function parseServerLimits(value: unknown): ChatSettings {
  if (!isRecord(value)) throw new Error("Gateway settings are unavailable. Update the gateway first.");
  const result = { ...SETTINGS_MAX };
  result.reuseCachedPrefixes = value.reuseCachedPrefixes === true;
  for (const { key } of SETTING_FIELDS) {
    const candidate = value[key];
    if (typeof candidate !== "number" || !Number.isInteger(candidate) || candidate < SETTINGS_MIN[key]) throw new Error("Invalid gateway limits.");
    result[key] = Math.min(candidate, SETTINGS_MAX[key]);
  }
  return result;
}

export const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

export function gatewaySettings(settings: ChatSettings, limits: ChatSettings): Omit<ChatSettings, "reuseCachedPrefixes"> & { reuseCachedPrefixes?: boolean } {
  validateSettings(settings, limits);
  const { reuseCachedPrefixes, ...numeric } = settings;
  return limits.reuseCachedPrefixes ? settings : numeric;
}

export function fitMessages<T extends { role: string; content: string }>(
  messages: T[], settings: ChatSettings, temperature: number, image?: string,
): T[] {
  const result = [...messages];
  const requestOverhead = jsonBytes({ messages: [],max_tokens: settings.outputTokens, temperature, settings, image, stream: true }) - 2;
  const oversized = () => {
    if (result.length > settings.historyMessages) return true;
    const bytes = jsonBytes(result);
    return bytes > settings.historyBytes || requestOverhead + bytes > settings.requestBytes;
  };
  while (result.length > 1 && oversized()) result.splice(0, 2);
  if (oversized()) throw new Error(image
    ? "Your prompt and image exceed the history or request byte limit. Try a smaller image, shorten the prompt, or raise the limit."
    : "Your newest message exceeds the history or request byte limit. Raise the limit or shorten the message.");
  return result;
}
