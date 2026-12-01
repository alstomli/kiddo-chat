import assert from "node:assert/strict";
import { test } from "node:test";
import { removeGeneratedImages, removeGeneratedImagesFromBrowser } from "../src/lib/image-cleanup";

function fakeStorage(entries: Record<string, string>) {
  const data = new Map(Object.entries(entries));
  return {
    data,
    get length() { return data.size; },
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => { data.delete(key); },
  };
}
function fakeIndexedDB(outcome: "success" | "error" | "blocked" | "throw") {
  const deleted: string[] = [];
  return {
    deleted,
    deleteDatabase(name: string) {
      if (outcome === "throw") throw new Error("denied");
      deleted.push(name);
      const request: { onsuccess: (() => void) | null; onerror: (() => void) | null; onblocked: (() => void) | null } = { onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => request[outcome === "success" ? "onsuccess" : outcome === "error" ? "onerror" : "onblocked"]?.());
      return request;
    },
  };
}

test("deletes the generated-image database and only the image origin markers", async () => {
  const storage = fakeStorage({
    "kiddo.image-origin.v1:user-1:req-1": "origin",
    "kiddo.image-origin.v1:user-2:req-2": "origin",
    "kiddo.chat.history": "[]",
    "kiddo.settings": "{}",
  });
  const idb = fakeIndexedDB("success");
  await removeGeneratedImages({ indexedDB: idb, localStorage: storage });
  assert.deepEqual(idb.deleted, ["kiddo.generated-images.v1"]);
  assert.deepEqual([...storage.data.keys()].sort(), ["kiddo.chat.history", "kiddo.settings"]);
});

test("does nothing and does not throw when there is nothing to remove", async () => {
  const storage = fakeStorage({ "kiddo.settings": "{}" });
  await removeGeneratedImages({ indexedDB: fakeIndexedDB("success"), localStorage: storage });
  assert.deepEqual([...storage.data.keys()], ["kiddo.settings"]);
});

test("does not throw when storage is blocked or deletion fails", async () => {
  const blockedStorage = { get length(): number { throw new Error("blocked"); }, key: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
  for (const outcome of ["error", "blocked", "throw"] as const) {
    await removeGeneratedImages({ indexedDB: fakeIndexedDB(outcome), localStorage: blockedStorage });
  }
  await removeGeneratedImages({ indexedDB: undefined, localStorage: undefined });
  const throwingRemove = { ...fakeStorage({ "kiddo.image-origin.v1:u:r": "origin" }), removeItem: () => { throw new Error("nope"); } };
  await removeGeneratedImages({ indexedDB: fakeIndexedDB("success"), localStorage: throwingRemove });
});

test("still removes markers when the database deletion fails", async () => {
  const storage = fakeStorage({ "kiddo.image-origin.v1:u:r": "origin", "keep": "1" });
  await removeGeneratedImages({ indexedDB: fakeIndexedDB("throw"), localStorage: storage });
  assert.deepEqual([...storage.data.keys()], ["keep"]);
});

const blockedGlobal = (name: string) => { throw new Error(`${name} is blocked`); };

test("deletes the database in a browser that blocks localStorage", async () => {
  const idb = fakeIndexedDB("success");
  await removeGeneratedImagesFromBrowser({ indexedDB: idb, get localStorage(): never { return blockedGlobal("localStorage"); } });
  assert.deepEqual(idb.deleted, ["kiddo.generated-images.v1"]);
});

test("removes the origin markers in a browser that blocks indexedDB", async () => {
  const storage = fakeStorage({ "kiddo.image-origin.v1:u:r": "origin", "keep": "1" });
  await removeGeneratedImagesFromBrowser({ get indexedDB(): never { return blockedGlobal("indexedDB"); }, localStorage: storage });
  assert.deepEqual([...storage.data.keys()], ["keep"]);
});
