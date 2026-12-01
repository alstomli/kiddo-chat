const IMAGE_DATABASE = "kiddo.generated-images.v1";
const ORIGIN_MARKER_PREFIX = "kiddo.image-origin.v1:";

type MarkerStorage = Pick<Storage, "length" | "key" | "removeItem">;
type DeletionRequest = { onsuccess: unknown; onerror: unknown; onblocked: unknown };
type DatabaseFactory = { deleteDatabase(name: string): DeletionRequest };

// Generated images were retired; remove what earlier versions left in this browser. Never throws.
export async function removeGeneratedImages({ indexedDB, localStorage }: { indexedDB?: DatabaseFactory; localStorage?: MarkerStorage }): Promise<void> {
  try {
    if (localStorage) {
      const markers: string[] = [];
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index);
        if (key?.startsWith(ORIGIN_MARKER_PREFIX)) markers.push(key);
      }
      for (const key of markers) { try { localStorage.removeItem(key); } catch { /* storage refused; leave the marker */ } }
    }
  } catch { /* storage is blocked */ }
  try {
    if (!indexedDB) return;
    await new Promise<void>(resolve => {
      const request = indexedDB.deleteDatabase(IMAGE_DATABASE);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    });
  } catch { /* deletion failed */ }
}

export function removeGeneratedImagesFromBrowser(): void {
  try { void removeGeneratedImages({ indexedDB: window.indexedDB, localStorage: window.localStorage }); } catch { /* storage is blocked */ }
}
