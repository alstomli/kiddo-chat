import { isRecord } from "./narrowing";
import { DEFAULT_SETTINGS, SETTINGS_MAX, fitSettings, type ChatSettings } from "./chat-settings";
import { DEFAULT_MODEL, hasAdapter, isModelId, type ModelId } from "./models";

export function canUseAdvancedSettings(userId: string) {
  return userId === "71fd4edb-4aeb-472c-a96b-3b2fdeb4f285"
    || userId === "d06b78ab-e282-4760-8698-884ec5b5fc85";
}

export function settingsForAccess(value: unknown, allowed: boolean, limits: ChatSettings = SETTINGS_MAX) {
  return fitSettings(allowed ? value : DEFAULT_SETTINGS, limits);
}

export function adapterForAccess(model: ModelId, value: boolean | undefined, allowed: boolean) {
  return hasAdapter(model) ? allowed ? value : false : undefined;
}

export function inputForAccess(value: unknown, allowed: boolean, limits: ChatSettings = SETTINGS_MAX): unknown {
  if (allowed || !isRecord(value)) return value;
  const data = value;
  const settings = settingsForAccess(undefined, false, limits);
  const model = data.model ?? DEFAULT_MODEL;
  return { ...data, settings, max_tokens: settings.outputTokens,
    useAdapter: isModelId(model) && !hasAdapter(model) ? undefined : false };
}
