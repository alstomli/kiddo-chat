import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ImageCard } from "../src/components/image-card";
import type { GeneratedImage } from "../src/lib/generated-image";
import { IMAGE_JOB_DEADLINE_MS, IMAGE_POLL_INTERVAL_MS, ImageJobs, type ImageJob } from "../src/lib/image-jobs";

const picture = { prompt: "A paper-cut fox, jianzhi style", width: 1024, height: 1024 };

function harness(replies: Record<string, Array<() => Response | Promise<Response>>>) {
  let clock = 1_000_000; const timers: { at: number; run: () => void }[] = []; const requests: { url: string; body?: unknown }[] = [];
  let latest: ReadonlyMap<string, ImageJob> = new Map(); const submissions: [string, { seed: number; jobId: string }][] = [];
  const jobs = new ImageJobs({
    fetch: async (...[url, init]: Parameters<typeof fetch>) => {
      const key = String(url).startsWith("/api/image/status") ? "status" : String(url);
      requests.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const next = replies[key]?.shift(); if (!next) throw new Error(`No fake reply for ${String(url)}`);
      return next();
    },
    schedule: (run, ms) => { const timer = { at: clock + ms, run }; timers.push(timer); return timer; },
    cancel: handle => { const index = timers.findIndex(timer => timer === handle); if (index >= 0) timers.splice(index, 1); },
    now: () => clock,
    onChange: jobs => { latest = jobs; },
    onSubmitted: (id, submission) => submissions.push([id, submission]),
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  async function advance(ms: number) {
    clock += ms;
    for (let due = timers.filter(timer => timer.at <= clock); due.length; due = timers.filter(timer => timer.at <= clock)) {
      for (const timer of due) { timers.splice(timers.indexOf(timer), 1); timer.run(); }
      await settle(); await settle();
    }
  }
  return { jobs, requests, submissions, advance, settle, get latest() { return latest; }, get elapsed() { return clock - 1_000_000; }, get pending() { return timers.length; } };
}
const submitted = () => Response.json({ jobId: "job-1", seed: 42 });
const state = (status: string, extra = {}) => () => Response.json({ status, ...extra });

test("a picture moves from waiting for GPU to drawing to done, polling every few seconds", async () => {
  const h = harness({ "/api/image": [submitted], status: [state("waiting"), state("drawing"), state("done", { image: "data:image/png;base64,AAAA" })] });
  h.jobs.start("m1", picture); await h.settle(); await h.settle();
  assert.deepEqual(h.requests[0], { url: "/api/image", body: picture });
  assert.equal(h.latest.get("m1")?.status, "waiting");
  assert.deepEqual(h.submissions, [["m1", { seed: 42, jobId: "job-1" }]], "the seed and job are reported so history can keep them");
  assert.ok(IMAGE_POLL_INTERVAL_MS >= 1000 && IMAGE_POLL_INTERVAL_MS <= 10_000, "polls every few seconds");
  await h.advance(IMAGE_POLL_INTERVAL_MS); assert.equal(h.latest.get("m1")?.status, "waiting");
  assert.equal(h.requests[1].url, "/api/image/status?job=job-1");
  await h.advance(IMAGE_POLL_INTERVAL_MS); assert.equal(h.latest.get("m1")?.status, "drawing");
  await h.advance(IMAGE_POLL_INTERVAL_MS);
  assert.deepEqual(h.latest.get("m1"), { status: "done", jobId: "job-1", seed: 42, submittedAt: 1_000_000, image: "data:image/png;base64,AAAA" });
  assert.equal(h.pending, 0, "polling stops once the picture arrives");
});

test("a transient polling error keeps polling, and 15 minutes after submission the card fails", async () => {
  const h = harness({ "/api/image": [submitted], status: [
    () => new Response("down", { status: 502 }), () => { throw new TypeError("network"); },
    ...Array.from({ length: 400 }, () => state("waiting")),
  ] });
  h.jobs.start("m1", picture); await h.settle(); await h.settle();
  await h.advance(IMAGE_POLL_INTERVAL_MS); await h.advance(IMAGE_POLL_INTERVAL_MS);
  assert.equal(h.latest.get("m1")?.status, "waiting", "errors while polling are not failures");
  await h.advance(IMAGE_POLL_INTERVAL_MS); assert.equal(h.latest.get("m1")?.status, "waiting");
  while (h.pending && h.latest.get("m1")?.status === "waiting") await h.advance(IMAGE_POLL_INTERVAL_MS);
  assert.equal(h.latest.get("m1")?.status, "failed");
  assert.equal(IMAGE_JOB_DEADLINE_MS, 15 * 60_000);
  assert.ok(h.elapsed >= 15 * 60_000 && h.elapsed < 15 * 60_000 + 2 * IMAGE_POLL_INTERVAL_MS, `fails at the 15-minute mark, not ${h.elapsed} ms`);
  assert.equal(h.pending, 0);
});

test("nothing retries on its own; Try again submits one new job", async () => {
  const h = harness({ "/api/image": [() => new Response("no", { status: 502 }), submitted], status: [state("failed")] });
  h.jobs.start("m1", picture); await h.settle(); await h.settle();
  assert.equal(h.latest.get("m1")?.status, "failed");
  await h.advance(60 * 60_000);
  assert.equal(h.requests.length, 1, "a failed submission is not resubmitted automatically");
  h.jobs.start("m1", picture); await h.settle();
  assert.equal(h.requests.length, 1, "starting an existing card again does nothing");
  h.jobs.retry("m1"); await h.settle(); await h.settle();
  assert.equal(h.requests.length, 2); assert.equal(h.requests[1].url, "/api/image");
  await h.advance(IMAGE_POLL_INTERVAL_MS);
  assert.equal(h.latest.get("m1")?.status, "failed", "the image model reported failure");
  await h.advance(60 * 60_000);
  assert.equal(h.requests.length, 3, "a failed job is never resubmitted without a click");
});

test("Show again submits one new job with the saved image prompt, size and seed, and nothing else", async () => {
  const h = harness({ "/api/image": [() => Response.json({ jobId: "job-2", seed: 42 })] });
  const saved: GeneratedImage = { version: 3, ...picture, seed: 42, jobId: "job-1" };
  h.jobs.start("m1", saved); await h.settle(); await h.settle();
  assert.deepEqual(h.requests, [{ url: "/api/image", body: { ...picture, seed: 42 } }]);
  assert.deepEqual(h.submissions, [["m1", { seed: 42, jobId: "job-2" }]]);
});

test("a signed-out poll fails instead of polling forever", async () => {
  const h = harness({ "/api/image": [submitted], status: [() => Response.json({ error: "Your session expired. Sign in to continue." }, { status: 401 })] });
  h.jobs.start("m1", picture); await h.settle(); await h.settle();
  await h.advance(IMAGE_POLL_INTERVAL_MS);
  assert.equal(h.latest.get("m1")?.status, "failed"); assert.equal(h.pending, 0);
});

test("a status reply that cannot change by waiting ends the card at once", async () => {
  for (const status of [400, 401, 403, 404, 503]) {
    const h = harness({ "/api/image": [submitted], status: [() => Response.json({ error: "No." }, { status })] });
    h.jobs.start("m1", picture); await h.settle(); await h.settle();
    await h.advance(IMAGE_POLL_INTERVAL_MS);
    assert.equal(h.latest.get("m1")?.status, "failed", `status ${status}`);
    assert.equal(h.pending, 0, `status ${status} stops polling`);
  }
});

test("a gateway or server error while polling keeps polling", async () => {
  for (const status of [500, 502, 504]) {
    const h = harness({ "/api/image": [submitted], status: [() => new Response("down", { status }), state("drawing")] });
    h.jobs.start("m1", picture); await h.settle(); await h.settle();
    await h.advance(IMAGE_POLL_INTERVAL_MS);
    assert.equal(h.latest.get("m1")?.status, "waiting", `status ${status}`);
    await h.advance(IMAGE_POLL_INTERVAL_MS);
    assert.equal(h.latest.get("m1")?.status, "drawing", `status ${status} polls again`);
  }
});

test("a poll that comes due after the 15-minute deadline fails the card without asking again", async () => {
  const h = harness({ "/api/image": [submitted], status: [state("waiting")] });
  h.jobs.start("m1", picture); await h.settle(); await h.settle();
  await h.advance(IMAGE_JOB_DEADLINE_MS + IMAGE_POLL_INTERVAL_MS);
  assert.equal(h.latest.get("m1")?.status, "failed");
  assert.equal(h.requests.length, 1, "no status request is sent once the deadline has passed");
  assert.equal(h.pending, 0);
});

const render = (job: ImageJob | undefined) => renderToStaticMarkup(createElement(ImageCard, { picture, job, onRetry: () => {}, onShowAgain: () => {} }));

test("the card shows Waiting for GPU, then Drawing, with the prompt collapsed", () => {
  for (const job of [{ status: "submitting", submittedAt: 1 }, { status: "waiting", jobId: "j", seed: 1, submittedAt: 1 }] satisfies (ImageJob | undefined)[]) {
    const html = render(job);
    assert.match(html, /Waiting for GPU/);
    assert.doesNotMatch(html, /<img|Download|Try again/);
    assert.match(html, /<details[^>]*><summary[^>]*>Prompt<\/summary>/);
    assert.doesNotMatch(html, /<details[^>]*\bopen\b/, "the prompt section starts collapsed");
    assert.match(html, /A paper-cut fox, jianzhi style/);
  }
  assert.match(render({ status: "drawing", jobId: "j", seed: 1, submittedAt: 1 }), /Drawing/);
});

test("the finished card shows the picture with Download and the prompt", () => {
  const html = render({ status: "done", jobId: "j", seed: 1, submittedAt: 1, image: "data:image/png;base64,AAAA" });
  assert.match(html, /<img[^>]*src="data:image\/png;base64,AAAA"/);
  assert.match(html, /<img[^>]*width="1024"[^>]*height="1024"|<img[^>]*height="1024"[^>]*width="1024"/);
  assert.match(html, /<a[^>]*href="data:image\/png;base64,AAAA"[^>]*download="[^"]+\.png"[^>]*>.*Download/);
  assert.match(html, /<summary[^>]*>Prompt<\/summary>/);
  assert.doesNotMatch(html, /Waiting for GPU|Drawing|Try again/);
});

test("a failed card offers Try again", () => {
  const html = render({ status: "failed", submittedAt: 1 });
  assert.match(html, /<button[^>]*>.*Try again.*<\/button>/);
  assert.doesNotMatch(html, /<img|Download/);
});

test("a card with no picture in memory, as after a reload, offers Show again with the prompt and draws nothing on its own", () => {
  const html = render(undefined);
  assert.match(html, /<button[^>]*>.*Show again.*<\/button>/);
  assert.match(html, /A paper-cut fox, jianzhi style/);
  assert.doesNotMatch(html, /<img|Download|Try again|Waiting for GPU|Drawing/);
  assert.match(html, /aria-busy="false"/, "an idle card is not busy");
});
