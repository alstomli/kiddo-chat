import { accountStorageKey } from "./account-storage";
import { MODEL_SETTINGS_KEY, SETTINGS_KEY } from "./chat-settings";

// Advanced settings are no longer saved, so only temperature has a browser key.
// MODEL_SETTINGS_KEY survives here only so the old saved value can be removed.
type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem">;
type Remover = Pick<Storage, "removeItem">;

export function clearSavedAdvancedSettings(userId: string, storage: Remover | undefined = globalThis.localStorage): void {
  try { storage?.removeItem(accountStorageKey(MODEL_SETTINGS_KEY, userId)); } catch { /* storage may be blocked; the old value is harmless */ }
}

export function restoreTemperature(userId: string, storage: Reader = localStorage): number | undefined {
  try {
    const temperature = JSON.parse(storage.getItem(accountStorageKey(SETTINGS_KEY, userId)) ?? "null")?.temperature;
    return typeof temperature === "number" && Number.isFinite(temperature) && temperature >= 0 && temperature <= 1.5 ? temperature : undefined;
  } catch { return undefined; }
}

export function saveTemperature(userId: string, temperature: number, storage: Writer = localStorage): void {
  storage.setItem(accountStorageKey(SETTINGS_KEY, userId), JSON.stringify({ temperature }));
}
