import { requestPrincipal } from "@/lib/auth";
import { jsonError } from "@/lib/server";
import { jobIdPattern } from "@/lib/image-generation";
import { imageJobStatus, imageModelConfig } from "@/lib/image-model";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const principal = await requestPrincipal(request, request.signal);
  if (!principal) return jsonError("Your session expired. Sign in to continue.", 401);
  const jobId = new URL(request.url).searchParams.get("job") ?? "";
  if (!jobIdPattern.test(jobId)) return jsonError("Unknown picture job.", 400);
  const config = imageModelConfig();
  if (!config) return jsonError("Picture drawing hasn't been set up yet.", 503);
  try { return Response.json(await imageJobStatus(config, jobId, request.signal), { headers: { "Cache-Control": "no-store" } }); }
  catch { return jsonError("The picture's progress is unavailable right now.", 502); }
}
