import { isRecord } from "./narrowing";

export const IMAGE_POLL_INTERVAL_MS = 3000;
export const IMAGE_JOB_DEADLINE_MS = 15 * 60_000;
export type PictureRequest = { prompt: string; width: number; height: number; seed?: number };
export type ImageJob =
  | { status: "submitting"; submittedAt: number }
  | { status: "waiting" | "drawing"; jobId: string; seed: number; submittedAt: number }
  | { status: "done"; jobId: string; seed: number; submittedAt: number; image: string }
  | { status: "failed"; submittedAt: number; jobId?: string; seed?: number };
export type ImageJobsDeps<Handle> = {
  fetch: typeof fetch;
  schedule: (run: () => void, ms: number) => Handle;
  cancel: (handle: Handle) => void;
  now: () => number;
  onChange: (jobs: ReadonlyMap<string, ImageJob>) => void;
  onSubmitted?: (id: string, submission: { seed: number; jobId: string }) => void;
};
// Status-route replies that waiting cannot change: a bad job ID, a lost session, an unknown job,
// or picture drawing not set up. Network errors and other 5xx replies are worth polling through.
const PERMANENT_STATUS_ERRORS = new Set([400, 401, 403, 404, 503]);
const PICTURE_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

async function replyJson(response: Response) {
  try { return await response.json(); } catch { return undefined; }
}

export class ImageJobs<Handle> {
  private readonly jobs = new Map<string, ImageJob>();
  private readonly requests = new Map<string, PictureRequest>();
  private readonly timers = new Map<string, Handle>();
  private disposed = false;
  constructor(private readonly deps: ImageJobsDeps<Handle>) {}

  start(id: string, request: PictureRequest) {
    if (this.jobs.has(id) || this.disposed) return;
    this.requests.set(id, request);
    void this.submit(id);
  }

  retry(id: string) {
    if (this.jobs.get(id)?.status !== "failed" || this.disposed) return;
    void this.submit(id);
  }

  dispose() {
    this.disposed = true;
    for (const handle of this.timers.values()) this.deps.cancel(handle);
    this.timers.clear();
  }

  private set(id: string, job: ImageJob) {
    if (this.disposed) return;
    this.jobs.set(id, job);
    this.deps.onChange(new Map(this.jobs));
  }

  private async submit(id: string) {
    const request = this.requests.get(id); if (!request) return;
    const submittedAt = this.deps.now();
    this.set(id, { status: "submitting", submittedAt });
    try {
      const response = await this.deps.fetch("/api/image", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: request.prompt, width: request.width, height: request.height, seed: request.seed }) });
      const body = await replyJson(response);
      if (!response.ok || !isRecord(body) || typeof body.jobId !== "string" || !Number.isSafeInteger(body.seed)) throw new Error("Submission refused.");
      const seed = Number(body.seed);
      this.set(id, { status: "waiting", jobId: body.jobId, seed, submittedAt });
      this.deps.onSubmitted?.(id, { seed, jobId: body.jobId });
      this.schedulePoll(id);
    } catch { this.set(id, { status: "failed", submittedAt }); }
  }

  private schedulePoll(id: string) {
    if (this.disposed) return;
    this.timers.set(id, this.deps.schedule(() => { this.timers.delete(id); void this.poll(id); }, IMAGE_POLL_INTERVAL_MS));
  }

  private async poll(id: string) {
    const job = this.jobs.get(id);
    if (!job || (job.status !== "waiting" && job.status !== "drawing")) return;
    const failed: ImageJob = { status: "failed", jobId: job.jobId, seed: job.seed, submittedAt: job.submittedAt };
    const pastDeadline = () => this.deps.now() - job.submittedAt >= IMAGE_JOB_DEADLINE_MS;
    if (pastDeadline()) { this.set(id, failed); return; }
    let next: ImageJob = job;
    try {
      const response = await this.deps.fetch(`/api/image/status?job=${encodeURIComponent(job.jobId)}`, { cache: "no-store" });
      const body = await replyJson(response);
      if (PERMANENT_STATUS_ERRORS.has(response.status)) next = failed;
      else if (response.ok && isRecord(body)) {
        if (body.status === "waiting" || body.status === "drawing") next = { ...job, status: body.status };
        else if (body.status === "done" && typeof body.image === "string" && PICTURE_DATA_URL.test(body.image)) next = { ...job, status: "done", image: body.image };
        else if (body.status === "failed") next = failed;
      }
    } catch { next = job; }
    if ((next.status === "waiting" || next.status === "drawing") && pastDeadline()) next = failed;
    if (next !== job) this.set(id, next);
    if (next.status === "waiting" || next.status === "drawing") this.schedulePoll(id);
  }
}
