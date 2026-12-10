"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ImageJobs, type ImageJob } from "./image-jobs";
import type { PictureRequest } from "./image-generation";

export function useImageJobs(onSubmitted: (messageId: string, submission: { seed: number; jobId: string }) => void) {
  const [jobs, setJobs] = useState<ReadonlyMap<string, ImageJob>>(() => new Map());
  const runner = useRef<ImageJobs<ReturnType<typeof setTimeout>> | null>(null);
  const submissionListener = useRef(onSubmitted);
  useEffect(() => { submissionListener.current = onSubmitted; }, [onSubmitted]);
  useEffect(() => {
    const current = new ImageJobs({
      fetch: (...args) => fetch(...args),
      schedule: (run, ms) => setTimeout(run, ms),
      cancel: handle => clearTimeout(handle),
      now: () => Date.now(),
      onChange: setJobs,
      onSubmitted: (id, submission) => submissionListener.current(id, submission),
    });
    runner.current = current;
    return () => { current.dispose(); if (runner.current === current) runner.current = null; };
  }, []);
  const start = useCallback((messageId: string, request: PictureRequest) => runner.current?.start(messageId, request), []);
  const retry = useCallback((messageId: string) => runner.current?.retry(messageId), []);
  return { jobs, start, retry };
}
