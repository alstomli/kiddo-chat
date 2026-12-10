import { accountStorageKey } from "./account-storage";
import { MODEL_SETTINGS_KEY as LEGACY_ADVANCED_SETTINGS_KEY, SETTINGS_KEY } from "./chat-settings";

type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem">;
type Remover = Pick<Storage, "removeItem">;

function bestEffort(action: () => void): void {
  try { action(); } catch { return; }
}

export function clearSavedAdvancedSettings(userId: string, storage: Remover = localStorage): void {
  bestEffort(() => storage.removeItem(accountStorageKey(LEGACY_ADVANCED_SETTINGS_KEY, userId)));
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
