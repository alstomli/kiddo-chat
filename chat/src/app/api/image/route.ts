import { requestPrincipal, sameOrigin } from "@/lib/auth";
import { jsonError, readJson } from "@/lib/server";
import { imageModelConfig, parsePictureRequest, submitImageJob } from "@/lib/image-model";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const principal = await requestPrincipal(request, request.signal);
  if (!principal) return jsonError("Your session expired. Sign in to continue.", 401);
  if (!sameOrigin(request)) return jsonError("This request isn't allowed.", 403);
  let input;
  try { input = parsePictureRequest(await readJson(request, undefined, request.signal)); }
  catch (error) { return jsonError(error instanceof Error ? error.message : "Invalid picture request.", 400); }
  const config = imageModelConfig();
  if (!config) return jsonError("Picture drawing hasn't been set up yet.", 503);
  try { return Response.json(await submitImageJob(config, input, request.signal), { headers: { "Cache-Control": "no-store" } }); }
  catch { return jsonError("The image model couldn't take the picture request. Please try again.", 502); }
}
