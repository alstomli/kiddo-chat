import { isRecord } from "./narrowing";
import { DEFAULT_SETTINGS, SETTINGS_MAX, fitSettings, type ChatSettings } from "./chat-settings";

export function canUseAdvancedSettings(userId: string) {
  return userId === "71fd4edb-4aeb-472c-a96b-3b2fdeb4f285"
    || userId === "d06b78ab-e282-4760-8698-884ec5b5fc85";
}

export function settingsForAccess(value: unknown, allowed: boolean, limits: ChatSettings = SETTINGS_MAX) {
  return fitSettings(allowed ? value : DEFAULT_SETTINGS, limits);
}

export function inputForAccess(value: unknown, allowed: boolean, limits: ChatSettings = SETTINGS_MAX): unknown {
  if (allowed || !isRecord(value)) return value;
  const settings = settingsForAccess(undefined, false, limits);
  return { ...value, settings, max_tokens: settings.outputTokens };
}
