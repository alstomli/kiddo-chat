import { createServerClient } from "@supabase/ssr";
import { authConfig } from "./supabase/config";
import { isVerifiedGoogleUser } from "./google-user";
import { canUseAdvancedSettings } from "./settings-access";
const leaveRefreshCookiesToProxy = () => {};
export type AuthenticatedPrincipal = { userId: string; canUseAdvancedSettings: boolean };
const canonicalUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function requestPrincipal(request: Request, signal?: AbortSignal): Promise<AuthenticatedPrincipal | null> {
  const config = authConfig();
  if (!config) return null;
  try {
    const supabase = createServerClient(config.url, config.key, {
      ...(signal ? { global: { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal }) } } : {}),
      cookies: {
      getAll: () => (request.headers.get("cookie") ?? "").split(";").map(cookie => {
        const index = cookie.indexOf("=");
        return { name: cookie.slice(0, index).trim(), value: cookie.slice(index + 1).trim() };
      }).filter(cookie => cookie.name),
      setAll: leaveRefreshCookiesToProxy,
    } });
    const { data, error } = await supabase.auth.getUser();
    if (error || !isVerifiedGoogleUser(data.user)) return null;
    const { data: active, error: sessionError } = await supabase.rpc("chat_session_active");
    if (sessionError || active !== true || !canonicalUuid.test(data.user.id)) return null;
    const userId = data.user.id.toLowerCase();
    return { userId, canUseAdvancedSettings: canUseAdvancedSettings(userId) };
  } catch { return null; }
}
export async function requestAuthenticated(request: Request) {
  return (await requestPrincipal(request)) !== null;
}
export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const source = new URL(origin);
    const target = new URL(request.url);
    const browserFacingHost = request.headers.get("host") ?? target.host;
    return source.host === browserFacingHost && source.protocol === target.protocol;
  } catch { return false; }
}
