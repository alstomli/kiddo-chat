"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ImageJobs, type ImageJob, type PictureRequest } from "./image-jobs";

export function useImageJobs(onSeed: (messageId: string, seed: number) => void) {
  const [jobs, setJobs] = useState<ReadonlyMap<string, ImageJob>>(() => new Map());
  const runner = useRef<ImageJobs<ReturnType<typeof setTimeout>> | null>(null);
  const seedListener = useRef(onSeed);
  useEffect(() => { seedListener.current = onSeed; }, [onSeed]);
  useEffect(() => {
    const current = new ImageJobs({
      fetch: (...args) => fetch(...args),
      schedule: (run, ms) => setTimeout(run, ms),
      cancel: handle => clearTimeout(handle),
      now: () => Date.now(),
      onChange: setJobs,
      onSeed: (id, seed) => seedListener.current(id, seed),
    });
    runner.current = current;
    return () => { current.dispose(); if (runner.current === current) runner.current = null; };
  }, []);
  const start = useCallback((messageId: string, request: PictureRequest) => runner.current?.start(messageId, request), []);
  const retry = useCallback((messageId: string) => runner.current?.retry(messageId), []);
  return { jobs, start, retry };
}
