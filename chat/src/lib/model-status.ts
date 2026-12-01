import type { ChatSettings } from "./chat-settings";
import type { ImageInputLimits } from "./image-input";
import type { WebSearchModel } from "./web-search";

export type Connection = {
  mode: "checking" | "live" | "preview" | "unconfigured";
  ready: boolean; limits?: ChatSettings; error?: string; diagnosticsAvailable?: boolean;
  lastVerifiedLimits?: ChatSettings;
  imageInput?: ImageInputLimits;
  webSearchAvailable?: boolean;
  webSearchModel?: WebSearchModel;
};

export function initialConnection(): Connection {
  return { mode: "checking", ready: false };
}
export function updateConnection(current: Connection, next: Connection): Connection {
  const lastVerifiedLimits = next.mode === "live" && next.ready && next.limits
    ? next.limits : current.lastVerifiedLimits;
  return { ...next, lastVerifiedLimits };
}

export function statusRequests(receive: (status: Connection) => void,
  unauthorized: () => void, fetcher: typeof fetch = fetch) {
  let disposed = false; let version = 0; let current: AbortController | undefined;
  return {
    async refresh() {
      const request = ++version;
      current?.abort(); current = new AbortController();
      try {
        const response = await fetcher("/api/status", { cache: "no-store", signal: current.signal });
        if (disposed || request !== version) return;
        if (response.status === 401) { unauthorized(); return; }
        const body = await response.json();
        if (disposed || request !== version) return;
        if (!response.ok) throw new Error("Model status could not be verified.");
        receive(body);
      } catch {
        if (!disposed && request === version) receive({ mode: "live", ready: false });
      }
    },
    dispose() { disposed = true; version++; current?.abort(); },
  };
}
