const IMAGE_DATABASE = "kiddo.generated-images.v1";
const ORIGIN_MARKER_PREFIX = "kiddo.image-origin.v1:";

type MarkerStorage = Pick<Storage, "length" | "key" | "removeItem">;
type DeletionRequest = { onsuccess: unknown; onerror: unknown; onblocked: unknown };
type DatabaseFactory = { deleteDatabase(name: string): DeletionRequest };

type BrowserHost = { readonly indexedDB?: DatabaseFactory; readonly localStorage?: MarkerStorage };

const ignoringFailure = <T>(action: () => T): T | undefined => {
  try { return action(); } catch { return undefined; }
};

function removeOriginMarkers(localStorage: MarkerStorage) {
  const markers: string[] = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (key?.startsWith(ORIGIN_MARKER_PREFIX)) markers.push(key);
  }
  for (const key of markers) ignoringFailure(() => localStorage.removeItem(key));
}

function deleteImageDatabase(indexedDB: DatabaseFactory) {
  return new Promise<void>(resolve => {
    const request = indexedDB.deleteDatabase(IMAGE_DATABASE);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
}

export async function removeGeneratedImages({ indexedDB, localStorage }: { indexedDB?: DatabaseFactory; localStorage?: MarkerStorage }): Promise<void> {
  if (localStorage) ignoringFailure(() => removeOriginMarkers(localStorage));
  if (indexedDB) await deleteImageDatabase(indexedDB).catch(() => undefined);
}

export function removeGeneratedImagesFromBrowser(host: BrowserHost = window): Promise<void> {
  return removeGeneratedImages({
    indexedDB: ignoringFailure(() => host.indexedDB),
    localStorage: ignoringFailure(() => host.localStorage),
  });
}
