import assert from "node:assert/strict";
import { test } from "node:test";
import { clearSavedAdvancedSettings, restoreTemperature, saveTemperature } from "../src/lib/saved-settings";

const OLD_KEY = "qwen-chat.model-settings.v1";
const TEMPERATURE_KEY = "qwen-chat.settings.v1";

function fakeStorage(entries: Record<string, string>) {
  const data = new Map(Object.entries(entries));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

test("removes only that account's old saved advanced settings", () => {
  const storage = fakeStorage({
    [`${OLD_KEY}:user:alice`]: JSON.stringify({ "4bit": { contextTokens: 40960 } }),
    [`${OLD_KEY}:user:bob`]: "{}",
    [`${TEMPERATURE_KEY}:user:alice`]: JSON.stringify({ temperature: 0.2 }),
    "qwen-chat.conversations.v1:user:alice": "[]",
  });
  clearSavedAdvancedSettings("alice", storage);
  assert.deepEqual([...storage.data.keys()].sort(), [
    "qwen-chat.conversations.v1:user:alice", `${OLD_KEY}:user:bob`, `${TEMPERATURE_KEY}:user:alice`,
  ]);
});

test("ignores a storage failure while removing the old settings", () => {
  const blocked = { removeItem: () => { throw new Error("blocked"); } };
  clearSavedAdvancedSettings("alice", blocked);
  clearSavedAdvancedSettings("alice", undefined);
});

test("temperature is saved under its own key and restored, and nothing else is written", () => {
  const storage = fakeStorage({});
  saveTemperature("alice", 0.4, storage);
  assert.deepEqual([...storage.data.keys()], [`${TEMPERATURE_KEY}:user:alice`]);
  assert.equal(restoreTemperature("alice", storage), 0.4);
  assert.equal(restoreTemperature("bob", storage), undefined);
});

test("restoring ignores missing, malformed and out-of-range temperatures", () => {
  assert.equal(restoreTemperature("alice", fakeStorage({})), undefined);
  for (const raw of ["bad JSON", "null", JSON.stringify({ temperature: 9 }), JSON.stringify({ temperature: "hot" })])
    assert.equal(restoreTemperature("alice", fakeStorage({ [`${TEMPERATURE_KEY}:user:alice`]: raw })), undefined);
});
