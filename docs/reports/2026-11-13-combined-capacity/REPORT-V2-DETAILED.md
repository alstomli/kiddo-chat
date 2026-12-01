# Qwen base load test results and practical capacity

Version 2 · November 13, 2026 · Same saved measurements, no new inference.


## The result and what it means for your service

The combined configuration improved decoding speed substantially for short and medium requests. It improved long-request performance more modestly. It did not remove the growing first-token delay as more long or medium prompts arrive together.

| Decision | Result | Meaning |
| --- | --- | --- |
| Did all work complete? | 2,583 / 2,583 benchmark outcomes succeeded | 29 canonical scenarios, including warmups; the excluded correctness flush also passed. |
| Short requests, 512 input / 128 output | Highest tested passing concurrency: 32 → 64 | C64 now meets the original TTFT and approximate TPOT targets. |
| Medium requests, 2,048 / 256 | Validated concurrency remains 8 | C16 first-token p95 is 5.24 seconds and its sample is only 96 outcomes. |
| Both short and medium workloads | Common validated concurrency remains 8 | This is an intersection of separate workload tests, not a mixed-traffic guarantee. |
| 100 simultaneous users | Acceptable performance not established | A successful 128-request burst is different from sustained service within latency targets. |
| Current production admission | Restored to 2 concurrent requests | Benchmark concurrency limits were temporary; public gateway limits were not raised. |

The original qualification rule is at least 100 outcomes, at least 99% success, p95 TTFT no more than 5 seconds, and p95 approximate TPOT no more than 100 ms. It has no per-token stall limit. Therefore a passing result does not guarantee perfectly smooth streaming. No statistical confidence interval or repeated-run uncertainty estimate was collected; values below are observations from one historical run and one combined run.


## Direct evidence for faster decoding

The direct comparable output-phase metric is approximate TPOT: the time per output token averaged within each response, followed by a percentile across responses. Less time per output token means faster observed streaming over that output phase. The comparison below uses the same metric in both runs. It does not substitute aggregate throughput for a per-request decoding measurement.

This is evidence for faster observed output generation, not a measurement of isolated GPU decode-kernel execution time. It includes interruptions during output generation, including scheduling or prefill interference. Historical native ITL histograms are unavailable, so a before/after server ITL claim cannot be made.


## Short request results

Short requests show a large reduction in output time per token at C8, with smaller reductions as concurrency rises. Short C64 now passes both request-level latency targets, although individual long token gaps remain.

| Case | Old TPOT p95 ms | New TPOT p95 ms | Less time per token | Old E2E p95 s | New E2E p95 s |
| --- | --- | --- | --- | --- | --- |
| validate-short-8 | 82.40 | 43.03 | 47.8% | 11.25 | 6.06 |
| short-boundary-32 | 89.86 | 62.05 | 30.9% | 13.51 | 9.11 |
| short-boundary-64 | 108.23 | 85.14 | 21.3% | 18.01 | 13.74 |

![Short requests before and after](D:/AILearn/images-in-chat/2026-11-13-combined-b/v2/short-requests-before-after.png)


## Medium request results

Medium requests provide the clearest evidence: at the 100-request C8 validation, time per token nearly halves while first-token delay stays about the same. The complete response arrives much sooner. At higher concurrency, first-token waiting still prevents a higher validated capacity.

| Case | Old TPOT p95 ms | New TPOT p95 ms | Less time per token | Old E2E p95 s | New E2E p95 s |
| --- | --- | --- | --- | --- | --- |
| medium-sweep-1 | 75.66 | 39.73 | 47.5% | 19.77 | 10.56 |
| medium-sweep-2 | 91.56 | 41.71 | 54.4% | 24.11 | 11.31 |
| medium-sweep-4 | 89.77 | 42.58 | 52.6% | 24.27 | 12.21 |
| medium-sweep-8 | 94.07 | 43.96 | 53.3% | 26.36 | 13.56 |
| medium-sweep-16 | 103.37 | 53.44 | 48.3% | 30.91 | 17.92 |
| medium-sweep-32 | 118.80 | 82.75 | 30.3% | 40.02 | 29.83 |
| medium-sweep-64 | 153.78 | 131.98 | 14.2% | 59.71 | 52.88 |
| validate-medium-8 | 81.10 | 43.92 | 45.8% | 23.22 | 13.53 |

![Medium requests before and after](D:/AILearn/images-in-chat/2026-11-13-combined-b/v2/medium-requests-before-after.png)


## Long request results

Long requests improve more modestly. Prompt processing and interruptions occupy a larger part of the response. Long C32 has no CPU reload or preemption, while long C64 has both; this is not a controlled comparison isolating their individual costs.

| Case | Old TPOT p95 ms | New TPOT p95 ms | Less time per token | Old E2E p95 s | New E2E p95 s |
| --- | --- | --- | --- | --- | --- |
| long-boundary-32 | 151.99 | 131.86 | 13.2% | 86.15 | 75.22 |
| long-boundary-64 | 199.32 | 180.46 | 9.5% | 176.73 | 151.62 |

![Long requests before and after](D:/AILearn/images-in-chat/2026-11-13-combined-b/v2/long-requests-before-after.png)

For the 100-request validations, p95 approximate TPOT falls 47.8% for short C8 and 45.8% for medium C8. At long C64 it falls only 9.5%. This is why the conclusion says decoding improved substantially for short and medium requests, with more modest gains for long requests. These percentages describe the per-request-average metric at p95; they are not a percentage increase in aggregate throughput or a measured CUDA-only speedup.


## How to read the measurements

| Term | Plain meaning | Important detail |
| --- | --- | --- |
| C64 | The load generator allows up to 64 outstanding requests. | Some can wait while others run. It does not mean 64 requests execute every GPU step. |
| TTFT | Time from the scheduled request start until its first content arrives. | Includes relevant client waiting, server scheduling and prompt processing; it is not pure prefill time. |
| ITL | The time between consecutive generated tokens, measured by the server. | New ITL histograms are qualified by exact token-interval counts. Historical matching histograms are unavailable. |
| Approximate TPOT | For each response, time between its first and last content chunks divided by output tokens minus one. | The p95 is over these per-request averages. It is not p95 ITL. |
| E2E | Time from scheduled request start until the full response completes. | A user can see a fast first token but still wait a long time for the full answer. |
| p50 / p95 / p99 | 50%, 95% or 99% of the measured values are at or below this percentile. | ITL percentiles use token intervals; client latency percentiles use successful requests. |
| Output tokens/s | Total output tokens divided by scenario elapsed time, including request drain. | Aggregate pod throughput, not the token speed of one user. |
| Preemption | An unfinished request is paused and GPU cache blocks are released under pressure. | It can later resume using restored cached state or recomputation. The pause can create a token gap. |

In a closed-loop test, a completion frees a slot for another request until the arrival window ends. Faster execution can therefore complete more requests using the same controls. The four fixed-arrival tests instead replay exactly the same historical request IDs, timing and workload choices. Long C32 and C64 are single waves of exactly 32 and 64 requests.


## The configurations and workloads compared

| Setting | First test | Combined test |
| --- | --- | --- |
| Model tested | Qwen base, BF16 | Same base model and prompt generator; base alias only |
| Execution | Eager | FULL_DECODE_ONLY CUDA graphs; prompt processing is not converted to full graphs by this mode |
| CPU KV offload | Disabled | Native OffloadingConnector, 64 GiB configured |
| Sequence ceiling / batched token ceiling | 256 / 8,192 | 256 / 8,192 |
| Context limit / GPU memory budget | 40,960 / 0.90 | 40,960 / 0.90 |
| Model weight CPU offload | 0 | 0; CPU KV offload is separate from model-weight offload |
| GPU cache | Exact original pool not recorded | 663 blocks, 34,065,088,512 bytes = 31.73 GiB |
| CPU cache mapped | None for native offload | 1,337 chunks, 68,695,359,488 bytes = 63.98 GiB |
| Other allocations | LoRA and vision allocations retained | Retained; adapter and image requests were not benchmarked |

Hardware: one NVIDIA RTX PRO 6000 Blackwell Server Edition GPU, with 97,887 MiB reported device memory. Cache bytes above are reserved/mapped cache pools, not total model memory. GPU cache percentage uses the GPU cache pool as its denominator, not all GPU VRAM. A later 667-block historical reference is not proof of the first run’s pool size.

| Workload | Input tokens | Output tokens | Purpose |
| --- | --- | --- | --- |
| Short | 512 | 128 | Small concurrent requests |
| Medium | 2,048 | 256 | Concurrency sweep and 100-request validation |
| Long | 8,192 | 512 | Prompt pressure and cache capacity |
| Mixed | 50% short / 35% medium / 15% long | By selected workload | Shared scheduling under varied request lengths |

This is a combined-feature comparison against the saved November 11 baseline, not a fresh baseline rerun. Both features changed together, so the test cannot assign an exact percentage of improvement to CPU offload versus CUDA graphs. Only the private base-model API was measured; public networking, browser streaming and gateway capacity were not benchmarked.


## Before and after for every measured workload

Arrows show historical → combined results. TTFT and E2E are in seconds; approximate TPOT is in milliseconds. Warmups are listed separately in the scenario explorer and are excluded from capacity conclusions.

Medium concurrency sweep

| Scenario | Outcomes | Output tok/s | Throughput change | TTFT p95 s | Approx TPOT p95 ms | E2E p95 s |
| --- | --- | --- | --- | --- | --- | --- |
| medium-sweep-1 | 7 → 12 | 13.25 → 24.40 | +84.2% | 0.50 → 0.45 | 75.66 → 39.73 | 19.77 → 10.56 |
| medium-sweep-2 | 10 → 17 | 22.68 → 43.31 | +90.9% | 0.82 → 0.71 | 91.56 → 41.71 | 24.11 → 11.31 |
| medium-sweep-4 | 16 → 32 | 42.77 → 84.45 | +97.4% | 1.43 → 1.35 | 89.77 → 42.58 | 24.27 → 12.21 |
| medium-sweep-8 | 32 → 56 | 78.93 → 151.60 | +92.1% | 2.68 → 2.72 | 94.07 → 43.96 | 26.36 → 13.56 |
| medium-sweep-16 | 63 → 96 | 140.11 → 241.94 | +72.7% | 5.43 → 5.24 | 103.37 → 53.44 | 30.91 → 17.92 |
| medium-sweep-32 | 96 → 128 | 249.70 → 344.27 | +37.9% | 10.60 → 10.62 | 118.80 → 82.75 | 40.02 → 29.83 |
| medium-sweep-64 | 147 → 184 | 338.12 → 432.82 | +28.0% | 21.53 → 20.97 | 153.78 → 131.98 | 59.71 → 52.88 |

Validation and request length boundaries

| Scenario | Outcomes | Output tok/s | Throughput change | TTFT p95 s | Approx TPOT p95 ms | E2E p95 s |
| --- | --- | --- | --- | --- | --- | --- |
| validate-medium-8 | 100 → 100 | 88.00 → 147.07 | +67.1% | 2.59 → 2.63 | 81.10 → 43.92 | 23.22 → 13.53 |
| validate-short-8 | 100 → 100 | 92.10 → 164.93 | +79.1% | 0.79 → 0.67 | 82.40 → 43.03 | 11.25 → 6.06 |
| short-boundary-32 | 192 → 288 | 305.60 → 454.97 | +48.9% | 2.81 → 2.66 | 89.86 → 62.05 | 13.51 → 9.11 |
| long-boundary-32 | 32 → 32 | 190.05 → 217.55 | +14.5% | 44.48 → 44.23 | 151.99 → 131.86 | 86.15 → 75.22 |
| short-boundary-64 | 320 → 384 | 518.25 → 641.36 | +23.8% | 5.41 → 4.79 | 108.23 → 85.14 | 18.01 → 13.74 |
| long-boundary-64 | 64 → 64 | 185.18 → 215.87 | +16.6% | 133.20 → 123.25 | 199.32 → 180.46 | 176.73 → 151.62 |

Mixed traffic and fixed arrivals

| Scenario | Outcomes | Output tok/s | Throughput change | TTFT p95 s | Approx TPOT p95 ms | E2E p95 s |
| --- | --- | --- | --- | --- | --- | --- |
| mixed-boundary | 263 → 289 | 293.66 → 366.81 | +24.9% | 22.25 → 21.07 | 246.85 → 216.47 | 86.75 → 79.63 |
| open-loop-0.5 | 80 → 80 | 132.06 → 153.11 | +15.9% | 2.07 → 2.08 | 113.81 → 74.27 | 51.44 → 31.18 |
| open-loop-0.8 | 121 → 121 | 190.26 → 218.83 | +15.0% | 2.71 → 2.71 | 131.42 → 97.04 | 57.12 → 41.18 |
| open-loop-1 | 147 → 147 | 232.64 → 263.75 | +13.4% | 2.80 → 2.75 | 154.59 → 109.31 | 65.41 → 46.60 |
| open-loop-1.2 | 181 → 181 | 283.55 → 316.13 | +11.5% | 4.00 → 3.48 | 191.61 → 154.44 | 77.76 → 59.52 |

At medium C8, throughput improves by 67.1% and p95 approximate TPOT drops from 81.10 to 43.92 ms, while TTFT remains about 2.6 seconds. At short C64, TTFT improves from 5.41 to 4.79 seconds and approximate TPOT from 108.23 to 85.14 ms, bringing this case below both targets. Long C64 full-response p95 improves from 176.73 to 151.62 seconds, but it remains unsuitable for a five-second first-token target.


## Token streaming and the stalls hidden by average TPOT

| Scenario | Mean ITL ms | p50 ms | p95 ms | p99 ms | Intervals over 1 s | Fraction |
| --- | --- | --- | --- | --- | --- | --- |
| validate-short-8 | 42.34 | 42.50 | 44.78 | 44.99 | 0 / 12,700 | 0.000% |
| validate-medium-8 | 43.27 | 42.51 | 44.79 | 44.99 | 0 / 25,500 | 0.000% |
| short-boundary-32 | 52.31 | 49.12 | 54.57 | 59.81 | 18 / 36,576 | 0.049% |
| short-boundary-64 | 75.17 | 57.73 | 63.42 | 856.55 | 393 / 48,768 | 0.806% |
| warm-shape-128 | 146.32 | 81.87 | 884.09 | 2,161.64 | 1,447 / 32,640 | 4.433% |
| long-boundary-32 | 96.25 | 62.47 | 64.90 | 1,979.24 | 471 / 16,352 | 2.880% |
| long-boundary-64 | 137.28 | 71.19 | 1,057.28 | 2,213.58 | 1,700 / 32,704 | 5.198% |

Across all canonical scenarios, 555,241 server intervals match the expected output-token intervals. These are per-token measurements. Histogram percentile estimates are interpolations, not exact individual gap durations: long C64 p95 and p99 both fall in the broad 1,000–2,500 ms bucket. Short C64 p99 falls in the 750–1,000 ms bucket. The per-scenario detail below includes those bounds.

A response can have an average of 85 ms per token and still pause for more than one second occasionally. Short C64 has 393 such intervals (0.806%); long C64 has 1,700 (5.198%). These counts are intervals, not counts of affected users. The current data do not identify which request experienced each stall or isolate each stall’s cause.


## GPU activity cache pressure and waiting requests

| Scenario | GPU busy mean | Memory controller busy mean | GPU KV peak | Server waiting peak | Preemptions |
| --- | --- | --- | --- | --- | --- |
| natural-stop-validation | 96.77% | 82.26% | 1.21% | 0 | 0 |
| medium-sweep-1 | 98.76% | 86.76% | 0.91% | 0 | 0 |
| medium-sweep-2 | 98.80% | 82.66% | 1.81% | 0 | 0 |
| medium-sweep-4 | 98.76% | 79.23% | 3.63% | 0 | 0 |
| medium-sweep-8 | 98.78% | 79.15% | 9.97% | 1 | 0 |
| medium-sweep-16 | 98.73% | 75.18% | 16.92% | 7 | 0 |
| medium-sweep-32 | 98.48% | 70.16% | 32.33% | 25 | 0 |
| medium-sweep-64 | 98.80% | 66.06% | 61.48% | 58 | 0 |
| warm-shape-128 | 98.47% | 65.26% | 100.00% | 121 | 2 |
| mixed-boundary | 99.11% | 65.97% | 78.70% | 51 | 0 |
| open-loop-0.5 | 98.35% | 76.97% | 18.13% | 1 | 0 |
| open-loop-0.8 | 97.91% | 72.08% | 30.66% | 4 | 0 |
| open-loop-1 | 98.32% | 69.66% | 49.55% | 4 | 0 |
| open-loop-1.2 | 98.09% | 69.27% | 61.48% | 4 | 0 |
| validate-medium-8 | 99.35% | 79.13% | 9.67% | 1 | 0 |
| validate-short-8 | 98.32% | 82.04% | 4.83% | 0 | 0 |
| short-boundary-32 | 98.56% | 75.65% | 19.34% | 15 | 0 |
| long-boundary-32 | 98.48% | 65.55% | 73.26% | 30 | 0 |
| short-boundary-64 | 98.49% | 71.08% | 38.67% | 48 | 0 |
| long-boundary-64 | 99.16% | 66.13% | 99.85% | 62 | 4 |

These are approximately one-second sampled resource values. A sampled peak can miss a shorter event. Near-100% GPU utilization means the GPU was busy during almost all sampled time; it does not identify compute versus memory bandwidth saturation. Memory-controller busy percentage is not a bandwidth measurement in GB/s. SM-active and DRAM-active profiling were not available.

The medium C16 case fails the TTFT target while peak GPU KV occupancy is only 16.92%, with zero preemptions and zero CPU loads. Medium C64 reaches 20.97-second TTFT p95 while peak GPU KV occupancy is 61.48%, also without preemption. Therefore insufficient KV capacity cannot explain all of the first-token slowdown. Scheduling and prompt-processing contention are the stronger interpretation for those cases, though separate phase-level profiling would be needed to isolate their costs.

Long C64 is different: GPU KV occupancy reaches 99.85%, with four preemptions and actual CPU restores. Cache pressure contributes in this scenario alongside long-prompt processing. Long C32 already has 44.23-second TTFT p95 at 73.26% GPU KV and zero preemptions, showing that long first-token delays do not require a full KV pool.


## What CPU offloading actually did

| Scenario | Preemptions | CPU load bytes | CPU loads GB | CPU stores GB | Backend load time counter ms |
| --- | --- | --- | --- | --- | --- |
| warm-shape-128 | 2 | 513,409,024 | 0.513 | 32.858 | 9.834 |
| long-boundary-64 | 4 | 2,670,985,216 | 2.671 | 46.178 | 49.845 |

CPU-to-GPU loads total 3,184,394,240 bytes (3.184 GB) across these two pressure cases. Loads confirm retrieval happened. Their coexistence with preemptions and unique request salts supports scenario-level resume evidence. It does not prove which request was restored or how much time restoration saved relative to recomputation.

The backend load-time counter sums to about 9.834 ms in warm C128 and 49.845 ms in long C64. Those are native transfer timing counters, not end-to-end request delays, not an isolated CPU-restored versus GPU-resident comparison, and not proof that a user waited exactly that long. Transfer scheduling, waiting and overlap can differ from what the backend timer measures.

During uninterrupted decoding, active state is on the GPU; this setup does not read all active KV state from CPU RAM for every token. CPU offloading can affect ITL when a paused request is restored, and background stores or loads can compete for resources. It does not make GPU compute faster or expand the amount of active state that fits on the GPU at one instant.

All other canonical scenarios recorded zero CPU-load bytes, including the medium C8 case with the large decoding improvement. Retrieval therefore cannot explain that improvement. CUDA graphs are the likely main contributor to that improvement, but this combined experiment does not isolate their causal gain or CPU-store overhead.

The prompt host-hit counter remains zero even in the two pressure cases because preempted resumes are excluded from admission hit-by-source accounting in the pinned engine. Likewise, the CPU usage/read/write gauges measure active transfer pins and unfinished transfers, not retained CPU-cache occupancy. Zero idle gauges do not mean the CPU cache has no stored entries. Cumulative bytes moved are not simultaneous memory occupancy.


## Practical conclusions and limits

| Service objective | What this run supports | What it does not establish |
| --- | --- | --- |
| Serve small prompts concurrently | Short C64 passes the original request-level targets with 384 successes. | A guarantee that every token gap stays under 100 ms or one second. |
| Serve medium prompts quickly | Medium C8 passes with 100 successes; decoding is substantially faster. | A higher validated medium concurrency; C16 is above the TTFT target. |
| Handle long bursts without failures | Long C64 completes all 64 requests, with real CPU KV restoration. | Interactive five-second TTFT or a sustained long-prompt capacity claim. |
| Serve 100 users | The system can finish a 128-request pressure wave. | 100 simultaneous users meeting the tested latency targets. Logged-in users and outstanding inference requests are different. |
| Choose the next optimization | First-token delay still limits medium/long workloads despite faster decode. | That increasing only CPU KV memory will solve the delay; most delayed medium cases do not perform CPU loads. |

For this pod, keep the observed decoding improvement in mind when setting capacity expectations, but define a separate streaming-stall target if smooth output matters. Any future capacity increase should be validated against the intended prompt mix and gateway limits. This report makes no new configuration changes and does not recommend an exact replica count or hardware purchase from these measurements alone.


## Every scenario and its screenshots

Expand a scenario in the HTML edition to see all client latency percentiles, native ITL bucket bounds, resource statistics, transfer counters, and its four actual Grafana screenshots. Warmups are clearly marked. Times below are America/New_York; dashboard windows include 30 seconds of padding on each side and can include neighboring activity. Raw per-scenario metrics, rather than rolling dashboard quantiles, support the numerical comparisons.


### warm-short

warmup; workload short; concurrency ceiling 1; 2 outcomes, 2 successful; elapsed 10.60 seconds. Actual interval: 2026-11-13T17:28:34-05:00 to 2026-11-13T17:28:45-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 70.24 | 0.25 | 70.24 | 0.37 | 70.24 | 0.38 |
| E2E seconds | 81.06 | 5.30 | 81.06 | 5.41 | 81.06 | 5.42 |
| Approx TPOT ms | 85.23 | 39.74 | 85.23 | 39.74 | 85.23 | 39.74 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 37.53 | 35.00–40.00 |
| p95 | 39.81 | 35.00–40.00 |
| p99 | 40.77 | 40.00–45.00 |

Native ITL mean 39.74 ms; 254 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 0 bytes; backend load-time counter 0.000 ms; backend store-time counter 0.000 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 90.00 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 80.10 | 89.00 | 89.00 |
| gpu_memory_mib | 86,557.00 | 86,557.00 | 86,557.00 |
| gpu_power_watts | 347.32 | 390.02 | 394.29 |
| gpu_sm_clock_mhz | 2,318.70 | 2,341.75 | 2,362.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 0.90 | 1.00 | 1.00 |
| num_requests_waiting | 0.00 | 0.00 | 0.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 0.54%, p95 0.60%, peak 0.60%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0001-warm-short__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0001-warm-short__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0001-warm-short__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0001-warm-short__TPOT.jpg)


### warm-medium

warmup; workload medium; concurrency ceiling 1; 2 outcomes, 2 successful; elapsed 21.07 seconds. Actual interval: 2026-11-13T17:29:08-05:00 to 2026-11-13T17:29:29-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 0.55 | 0.39 | 0.57 | 0.41 | 0.58 | 0.42 |
| E2E seconds | 23.05 | 10.53 | 24.97 | 10.56 | 25.14 | 10.57 |
| Approx TPOT ms | 88.23 | 39.75 | 95.67 | 39.80 | 96.33 | 39.80 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 37.68 | 35.00–40.00 |
| p95 | 41.36 | 40.00–45.00 |
| p99 | 44.27 | 40.00–45.00 |

Native ITL mean 39.76 ms; 510 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 513,409,024 bytes; backend load-time counter 0.000 ms; backend store-time counter 10.172 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 95.00 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 82.50 | 90.00 | 90.00 |
| gpu_memory_mib | 86,863.00 | 86,863.00 | 86,863.00 |
| gpu_power_watts | 366.29 | 419.33 | 446.18 |
| gpu_sm_clock_mhz | 2,365.75 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 0.90 | 1.00 | 1.00 |
| num_requests_waiting | 0.00 | 0.00 | 0.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 0.82%, p95 0.91%, peak 0.91%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0002-warm-medium__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0002-warm-medium__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0002-warm-medium__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0002-warm-medium__TPOT.jpg)


### warm-long

warmup; workload long; concurrency ceiling 1; 2 outcomes, 2 successful; elapsed 43.87 seconds. Actual interval: 2026-11-13T17:29:52-05:00 to 2026-11-13T17:30:36-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 1.55 | 1.54 | 1.58 | 1.62 | 1.58 | 1.62 |
| E2E seconds | 39.56 | 21.93 | 39.78 | 21.97 | 39.80 | 21.97 |
| Approx TPOT ms | 74.37 | 39.91 | 74.86 | 40.00 | 74.90 | 40.01 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 38.78 | 35.00–40.00 |
| p95 | 44.28 | 40.00–45.00 |
| p99 | 44.87 | 40.00–45.00 |

Native ITL mean 39.92 ms; 1,022 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 1,438,253,056 bytes; backend load-time counter 0.000 ms; backend store-time counter 26.680 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 97.56 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 85.59 | 90.00 | 90.00 |
| gpu_memory_mib | 88,476.27 | 88,449.00 | 89,008.00 |
| gpu_power_watts | 372.46 | 431.08 | 627.12 |
| gpu_sm_clock_mhz | 2,390.80 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 0.93 | 1.00 | 1.00 |
| num_requests_waiting | 0.00 | 0.00 | 0.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 1.98%, p95 2.27%, peak 2.27%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0003-warm-long__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0003-warm-long__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0003-warm-long__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0003-warm-long__TPOT.jpg)


### natural-stop-validation

natural_stop; workload short; concurrency ceiling 2; 12 outcomes, 12 successful; elapsed 32.91 seconds. Actual interval: 2026-11-13T17:31:23-05:00 to 2026-11-13T17:31:56-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 0.30 | 0.21 | 0.67 | 0.27 | 0.95 | 0.27 |
| E2E seconds | 10.59 | 5.47 | 11.48 | 5.53 | 11.48 | 5.55 |
| Approx TPOT ms | 80.99 | 41.46 | 85.25 | 41.58 | 87.89 | 41.59 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 42.48 | 40.00–45.00 |
| p95 | 44.75 | 40.00–45.00 |
| p99 | 44.95 | 40.00–45.00 |

Native ITL mean 41.40 ms; 1,524 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 0 bytes; backend load-time counter 0.000 ms; backend store-time counter 0.000 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 96.77 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 82.26 | 85.00 | 85.00 |
| gpu_memory_mib | 88,449.00 | 88,449.00 | 88,449.00 |
| gpu_power_watts | 346.83 | 390.50 | 393.05 |
| gpu_sm_clock_mhz | 2,361.90 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 1.94 | 2.00 | 2.00 |
| num_requests_waiting | 0.00 | 0.00 | 0.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 1.17%, p95 1.21%, peak 1.21%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0005-natural-stop-validation__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0005-natural-stop-validation__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0005-natural-stop-validation__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0005-natural-stop-validation__TPOT.jpg)


### medium-sweep-1

capacity; workload medium; concurrency ceiling 1; 12 outcomes, 12 successful; elapsed 125.89 seconds. Actual interval: 2026-11-13T17:32:19-05:00 to 2026-11-13T17:34:24-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 0.47 | 0.38 | 0.50 | 0.45 | 0.51 | 0.49 |
| E2E seconds | 19.31 | 10.47 | 19.77 | 10.56 | 19.83 | 10.59 |
| Approx TPOT ms | 73.87 | 39.56 | 75.66 | 39.73 | 75.89 | 39.77 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 37.54 | 35.00–40.00 |
| p95 | 39.82 | 35.00–40.00 |
| p99 | 41.52 | 40.00–45.00 |

Native ITL mean 39.60 ms; 3,060 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 3,080,454,144 bytes; backend load-time counter 0.000 ms; backend store-time counter 59.073 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.76 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 86.76 | 90.00 | 90.00 |
| gpu_memory_mib | 88,449.00 | 88,449.00 | 88,449.00 |
| gpu_power_watts | 364.98 | 432.11 | 450.68 |
| gpu_sm_clock_mhz | 2,406.84 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 0.96 | 1.00 | 1.00 |
| num_requests_waiting | 0.00 | 0.00 | 0.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 0.87%, p95 0.91%, peak 0.91%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0006-medium-sweep-1__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0006-medium-sweep-1__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0006-medium-sweep-1__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0006-medium-sweep-1__TPOT.jpg)


### warm-shape-2

warmup; workload medium; concurrency ceiling 2; 2 outcomes, 2 successful; elapsed 11.31 seconds. Actual interval: 2026-11-13T17:34:47-05:00 to 2026-11-13T17:34:59-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 0.82 | 0.67 | 0.85 | 0.67 | 0.85 | 0.67 |
| E2E seconds | 19.98 | 11.30 | 19.98 | 11.30 | 19.98 | 11.30 |
| Approx TPOT ms | 75.16 | 41.69 | 75.28 | 41.70 | 75.29 | 41.70 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 42.49 | 40.00–45.00 |
| p95 | 44.75 | 40.00–45.00 |
| p99 | 44.95 | 40.00–45.00 |

Native ITL mean 41.71 ms; 510 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 513,409,024 bytes; backend load-time counter 0.000 ms; backend store-time counter 9.429 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 90.91 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 77.27 | 85.00 | 85.00 |
| gpu_memory_mib | 88,449.00 | 88,449.00 | 88,449.00 |
| gpu_power_watts | 347.05 | 433.39 | 501.73 |
| gpu_sm_clock_mhz | 2,341.36 | 2,400.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 1.82 | 2.00 | 2.00 |
| num_requests_waiting | 0.00 | 0.00 | 0.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 1.65%, p95 1.81%, peak 1.81%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0007-warm-shape-2__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0007-warm-shape-2__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0007-warm-shape-2__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0007-warm-shape-2__TPOT.jpg)


### medium-sweep-2

capacity; workload medium; concurrency ceiling 2; 17 outcomes, 17 successful; elapsed 100.49 seconds. Actual interval: 2026-11-13T17:35:21-05:00 to 2026-11-13T17:37:02-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 0.78 | 0.67 | 0.82 | 0.71 | 0.83 | 0.71 |
| E2E seconds | 22.72 | 11.24 | 24.11 | 11.31 | 24.11 | 11.31 |
| Approx TPOT ms | 86.00 | 41.42 | 91.56 | 41.71 | 91.69 | 41.72 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 42.33 | 40.00–45.00 |
| p95 | 44.73 | 40.00–45.00 |
| p99 | 44.95 | 40.00–45.00 |

Native ITL mean 41.34 ms; 4,335 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 4,363,976,704 bytes; backend load-time counter 0.000 ms; backend store-time counter 81.499 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.80 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 82.66 | 90.00 | 90.00 |
| gpu_memory_mib | 88,449.00 | 88,449.00 | 88,449.00 |
| gpu_power_watts | 348.01 | 483.91 | 509.21 |
| gpu_sm_clock_mhz | 2,399.81 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 1.80 | 2.00 | 2.00 |
| num_requests_waiting | 0.00 | 0.00 | 0.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 1.63%, p95 1.81%, peak 1.81%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0008-medium-sweep-2__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0008-medium-sweep-2__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0008-medium-sweep-2__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0008-medium-sweep-2__TPOT.jpg)


### warm-shape-4

warmup; workload medium; concurrency ceiling 4; 4 outcomes, 4 successful; elapsed 12.18 seconds. Actual interval: 2026-11-13T17:37:25-05:00 to 2026-11-13T17:37:37-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 1.44 | 1.35 | 1.44 | 1.35 | 1.44 | 1.35 |
| E2E seconds | 24.23 | 12.18 | 24.23 | 12.18 | 24.23 | 12.18 |
| Approx TPOT ms | 89.39 | 42.48 | 89.91 | 42.48 | 89.98 | 42.48 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 42.49 | 40.00–45.00 |
| p95 | 44.75 | 40.00–45.00 |
| p99 | 44.95 | 40.00–45.00 |

Native ITL mean 42.49 ms; 1,020 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 1,026,818,048 bytes; backend load-time counter 0.000 ms; backend store-time counter 18.203 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 91.83 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 74.83 | 85.00 | 85.00 |
| gpu_memory_mib | 88,449.00 | 88,449.00 | 88,449.00 |
| gpu_power_watts | 331.44 | 390.43 | 418.82 |
| gpu_sm_clock_mhz | 2,381.83 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 3.33 | 4.00 | 4.00 |
| num_requests_waiting | 0.00 | 0.00 | 0.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 3.02%, p95 3.63%, peak 3.63%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0009-warm-shape-4__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0009-warm-shape-4__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0009-warm-shape-4__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0009-warm-shape-4__TPOT.jpg)


### medium-sweep-4

capacity; workload medium; concurrency ceiling 4; 32 outcomes, 32 successful; elapsed 97.01 seconds. Actual interval: 2026-11-13T17:38:00-05:00 to 2026-11-13T17:39:37-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 1.39 | 1.32 | 1.43 | 1.35 | 1.43 | 1.36 |
| E2E seconds | 23.93 | 12.11 | 24.27 | 12.21 | 24.27 | 12.21 |
| Approx TPOT ms | 88.61 | 42.31 | 89.77 | 42.58 | 90.14 | 42.68 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 42.50 | 40.00–45.00 |
| p95 | 44.75 | 40.00–45.00 |
| p99 | 44.95 | 40.00–45.00 |

Native ITL mean 42.38 ms; 8,160 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 8,214,544,384 bytes; backend load-time counter 0.000 ms; backend store-time counter 152.834 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.76 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 79.23 | 85.00 | 85.00 |
| gpu_memory_mib | 88,450.98 | 88,451.00 | 88,451.00 |
| gpu_power_watts | 362.74 | 549.16 | 602.26 |
| gpu_sm_clock_mhz | 2,398.46 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 3.74 | 4.00 | 4.00 |
| num_requests_waiting | 0.00 | 0.00 | 0.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 3.39%, p95 3.63%, peak 3.63%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0010-medium-sweep-4__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0010-medium-sweep-4__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0010-medium-sweep-4__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0010-medium-sweep-4__TPOT.jpg)


### warm-shape-8

warmup; workload medium; concurrency ceiling 8; 8 outcomes, 8 successful; elapsed 13.54 seconds. Actual interval: 2026-11-13T17:40:00-05:00 to 2026-11-13T17:40:13-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 2.60 | 2.60 | 2.80 | 2.66 | 2.80 | 2.66 |
| E2E seconds | 24.56 | 13.49 | 24.56 | 13.53 | 24.56 | 13.53 |
| Approx TPOT ms | 86.09 | 42.74 | 87.11 | 42.74 | 87.54 | 42.74 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 42.50 | 40.00–45.00 |
| p95 | 44.76 | 40.00–45.00 |
| p99 | 44.96 | 40.00–45.00 |

Native ITL mean 42.70 ms; 2,040 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 2,053,636,096 bytes; backend load-time counter 0.000 ms; backend store-time counter 38.219 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 92.31 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 75.46 | 88.00 | 88.00 |
| gpu_memory_mib | 88,451.00 | 88,451.00 | 88,451.00 |
| gpu_power_watts | 370.23 | 599.53 | 606.66 |
| gpu_sm_clock_mhz | 2,401.08 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 6.77 | 8.00 | 8.00 |
| num_requests_waiting | 0.00 | 0.00 | 0.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 6.27%, p95 7.98%, peak 9.06%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0011-warm-shape-8__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0011-warm-shape-8__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0011-warm-shape-8__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0011-warm-shape-8__TPOT.jpg)


### medium-sweep-8

capacity; workload medium; concurrency ceiling 8; 56 outcomes, 56 successful; elapsed 94.56 seconds. Actual interval: 2026-11-13T17:40:36-05:00 to 2026-11-13T17:42:11-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 2.59 | 2.60 | 2.68 | 2.72 | 2.73 | 2.72 |
| E2E seconds | 25.86 | 13.49 | 26.36 | 13.56 | 26.36 | 13.85 |
| Approx TPOT ms | 91.46 | 42.76 | 94.07 | 43.96 | 94.27 | 44.13 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 42.51 | 40.00–45.00 |
| p95 | 44.78 | 40.00–45.00 |
| p99 | 44.98 | 40.00–45.00 |

Native ITL mean 43.24 ms; 14,280 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 14,375,452,672 bytes; backend load-time counter 0.000 ms; backend store-time counter 274.937 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.78 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 79.15 | 88.00 | 88.00 |
| gpu_memory_mib | 88,978.93 | 88,985.00 | 88,985.00 |
| gpu_power_watts | 393.27 | 600.38 | 603.76 |
| gpu_sm_clock_mhz | 2,401.65 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 7.10 | 8.00 | 8.00 |
| num_requests_waiting | 0.01 | 0.00 | 1.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 6.47%, p95 7.25%, peak 9.97%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0012-medium-sweep-8__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0012-medium-sweep-8__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0012-medium-sweep-8__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0012-medium-sweep-8__TPOT.jpg)


### warm-shape-16

warmup; workload medium; concurrency ceiling 16; 16 outcomes, 16 successful; elapsed 17.08 seconds. Actual interval: 2026-11-13T17:42:33-05:00 to 2026-11-13T17:42:50-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 4.71 | 4.80 | 5.60 | 5.30 | 5.60 | 5.30 |
| E2E seconds | 29.48 | 16.93 | 29.58 | 16.96 | 29.58 | 16.98 |
| Approx TPOT ms | 97.12 | 47.33 | 102.29 | 55.27 | 104.91 | 55.38 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 47.48 | 45.00–50.00 |
| p95 | 49.78 | 45.00–50.00 |
| p99 | 49.99 | 45.00–50.00 |

Native ITL mean 48.67 ms; 4,080 intervals; 2 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 4,107,272,192 bytes; backend load-time counter 0.000 ms; backend store-time counter 81.323 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 93.56 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 73.00 | 88.00 | 88.00 |
| gpu_memory_mib | 88,985.00 | 88,985.00 | 88,985.00 |
| gpu_power_watts | 410.69 | 601.92 | 606.59 |
| gpu_sm_clock_mhz | 2,390.12 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 12.94 | 16.00 | 16.00 |
| num_requests_waiting | 1.06 | 6.75 | 9.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 12.09%, p95 14.88%, peak 16.01%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0013-warm-shape-16__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0013-warm-shape-16__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0013-warm-shape-16__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0013-warm-shape-16__TPOT.jpg)


### medium-sweep-16

capacity; workload medium; concurrency ceiling 16; 96 outcomes, 96 successful; elapsed 101.58 seconds. Actual interval: 2026-11-13T17:43:13-05:00 to 2026-11-13T17:44:55-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 3.89 | 3.45 | 5.43 | 5.24 | 5.45 | 5.34 |
| E2E seconds | 28.67 | 16.91 | 30.91 | 17.92 | 30.94 | 18.97 |
| Approx TPOT ms | 98.48 | 52.63 | 103.37 | 53.44 | 107.06 | 58.32 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 47.49 | 45.00–50.00 |
| p95 | 49.79 | 45.00–50.00 |
| p99 | 49.99 | 45.00–50.00 |

Native ITL mean 51.21 ms; 24,480 intervals; 54 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 24,643,633,152 bytes; backend load-time counter 0.000 ms; backend store-time counter 471.188 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.73 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 75.18 | 88.00 | 88.00 |
| gpu_memory_mib | 88,985.00 | 88,985.00 | 88,985.00 |
| gpu_power_watts | 428.12 | 602.05 | 605.00 |
| gpu_sm_clock_mhz | 2,391.44 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 14.03 | 16.00 | 16.00 |
| num_requests_waiting | 0.18 | 0.00 | 7.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 13.13%, p95 14.95%, peak 16.92%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0014-medium-sweep-16__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0014-medium-sweep-16__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0014-medium-sweep-16__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0014-medium-sweep-16__TPOT.jpg)


### warm-shape-32

warmup; workload medium; concurrency ceiling 32; 32 outcomes, 32 successful; elapsed 23.99 seconds. Actual interval: 2026-11-13T17:45:18-05:00 to 2026-11-13T17:45:42-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 7.86 | 7.76 | 10.81 | 10.69 | 10.87 | 10.69 |
| E2E seconds | 32.05 | 23.80 | 32.35 | 23.97 | 32.35 | 23.97 |
| Approx TPOT ms | 94.87 | 62.91 | 110.62 | 81.25 | 113.61 | 81.26 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 52.51 | 50.00–55.00 |
| p95 | 54.82 | 50.00–55.00 |
| p99 | 664.00 | 500.00–750.00 |

Native ITL mean 63.90 ms; 8,160 intervals; 73 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 8,214,544,384 bytes; backend load-time counter 0.000 ms; backend store-time counter 155.250 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 95.52 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 69.26 | 89.00 | 89.00 |
| gpu_memory_mib | 88,985.00 | 88,985.00 | 88,985.00 |
| gpu_power_watts | 458.74 | 602.47 | 605.59 |
| gpu_sm_clock_mhz | 2,385.83 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 23.83 | 32.00 | 32.00 |
| num_requests_waiting | 4.78 | 20.60 | 25.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 22.57%, p95 29.00%, peak 29.76%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0015-warm-shape-32__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0015-warm-shape-32__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0015-warm-shape-32__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0015-warm-shape-32__TPOT.jpg)


### medium-sweep-32

capacity; workload medium; concurrency ceiling 32; 128 outcomes, 128 successful; elapsed 95.18 seconds. Actual interval: 2026-11-13T17:46:04-05:00 to 2026-11-13T17:47:39-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 4.80 | 4.68 | 10.60 | 10.62 | 10.85 | 10.72 |
| E2E seconds | 32.77 | 23.69 | 40.02 | 29.83 | 41.01 | 31.06 |
| Approx TPOT ms | 109.85 | 74.32 | 118.80 | 82.75 | 122.50 | 83.42 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 52.55 | 50.00–55.00 |
| p95 | 54.88 | 50.00–55.00 |
| p99 | 1,407.14 | 1,000.00–2,500.00 |

Native ITL mean 73.22 ms; 32,640 intervals; 448 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 32,858,177,536 bytes; backend load-time counter 0.000 ms; backend store-time counter 630.211 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.48 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 70.16 | 89.00 | 89.00 |
| gpu_memory_mib | 88,985.00 | 88,985.00 | 88,985.00 |
| gpu_power_watts | 472.62 | 603.27 | 605.26 |
| gpu_sm_clock_mhz | 2,380.90 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 27.84 | 32.00 | 32.00 |
| num_requests_waiting | 1.20 | 9.40 | 25.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 26.19%, p95 29.27%, peak 32.33%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0016-medium-sweep-32__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0016-medium-sweep-32__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0016-medium-sweep-32__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0016-medium-sweep-32__TPOT.jpg)


### warm-shape-64

warmup; workload medium; concurrency ceiling 64; 64 outcomes, 64 successful; elapsed 37.85 seconds. Actual interval: 2026-11-13T17:48:03-05:00 to 2026-11-13T17:48:40-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 13.52 | 13.49 | 21.86 | 21.74 | 21.89 | 21.75 |
| E2E seconds | 41.81 | 37.45 | 42.38 | 37.79 | 42.38 | 37.80 |
| Approx TPOT ms | 110.94 | 93.93 | 147.46 | 130.80 | 149.11 | 132.47 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 62.56 | 60.00–65.00 |
| p95 | 64.99 | 60.00–65.00 |
| p99 | 1,895.56 | 1,000.00–2,500.00 |

Native ITL mean 95.01 ms; 16,320 intervals; 405 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 16,429,088,768 bytes; backend load-time counter 0.000 ms; backend store-time counter 318.737 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 96.89 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 64.20 | 89.00 | 90.00 |
| gpu_memory_mib | 88,985.00 | 88,985.00 | 88,985.00 |
| gpu_power_watts | 489.43 | 602.34 | 605.26 |
| gpu_sm_clock_mhz | 2,373.69 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 45.00 | 64.00 | 64.00 |
| num_requests_waiting | 15.34 | 52.20 | 58.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 42.39%, p95 58.01%, peak 61.48%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0017-warm-shape-64__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0017-warm-shape-64__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0017-warm-shape-64__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0017-warm-shape-64__TPOT.jpg)


### medium-sweep-64

capacity; workload medium; concurrency ceiling 64; 184 outcomes, 184 successful; elapsed 108.83 seconds. Actual interval: 2026-11-13T17:49:03-05:00 to 2026-11-13T17:50:52-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 5.05 | 5.02 | 21.53 | 20.97 | 21.90 | 21.69 |
| E2E seconds | 42.66 | 37.07 | 59.71 | 52.88 | 61.36 | 55.42 |
| Approx TPOT ms | 147.59 | 125.25 | 153.78 | 131.98 | 156.46 | 134.22 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 62.68 | 60.00–65.00 |
| p95 | 215.35 | 200.00–300.00 |
| p99 | 2,125.84 | 1,000.00–2,500.00 |

Native ITL mean 114.87 ms; 46,920 intervals; 1,881 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 47,233,630,208 bytes; backend load-time counter 0.000 ms; backend store-time counter 904.427 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.80 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 66.06 | 90.00 | 90.00 |
| gpu_memory_mib | 88,985.00 | 88,985.00 | 88,985.00 |
| gpu_power_watts | 495.71 | 601.53 | 604.22 |
| gpu_sm_clock_mhz | 2,371.16 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 53.70 | 64.00 | 64.00 |
| num_requests_waiting | 5.89 | 44.00 | 58.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 50.22%, p95 58.01%, peak 61.48%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0018-medium-sweep-64__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0018-medium-sweep-64__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0018-medium-sweep-64__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0018-medium-sweep-64__TPOT.jpg)


### warm-shape-128

warmup; workload medium; concurrency ceiling 128; 128 outcomes, 128 successful; elapsed 75.84 seconds. Actual interval: 2026-11-13T17:51:15-05:00 to 2026-11-13T17:52:31-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 23.96 | 24.34 | 64.82 | 62.55 | 65.22 | 62.67 |
| E2E seconds | 66.07 | 63.76 | 88.77 | 75.33 | 88.81 | 75.37 |
| Approx TPOT ms | 165.16 | 154.57 | 215.22 | 205.32 | 218.99 | 208.95 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 81.87 | 80.00–85.00 |
| p95 | 884.09 | 750.00–1,000.00 |
| p99 | 2,161.64 | 1,000.00–2,500.00 |

Native ITL mean 146.32 ms; 32,640 intervals; 1,447 over one second. Preemptions 2; CPU loads 513,409,024 bytes; CPU stores 32,858,177,536 bytes; backend load-time counter 9.834 ms; backend store-time counter 642.032 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.47 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 65.26 | 90.00 | 90.00 |
| gpu_memory_mib | 89,093.00 | 89,525.00 | 89,525.00 |
| gpu_power_watts | 510.27 | 602.96 | 605.69 |
| gpu_sm_clock_mhz | 2,370.30 | 2,407.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 67.61 | 109.00 | 109.00 |
| num_requests_waiting | 38.73 | 108.65 | 121.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 63.09%, p95 99.55%, peak 100.00%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0019-warm-shape-128__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0019-warm-shape-128__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0019-warm-shape-128__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0019-warm-shape-128__TPOT.jpg)


### mixed-boundary

capacity; workload mixed; concurrency ceiling 64; 289 outcomes, 289 successful; elapsed 175.52 seconds. Actual interval: 2026-11-13T17:52:53-05:00 to 2026-11-13T17:55:49-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 2.46 | 2.68 | 22.25 | 21.07 | 23.96 | 23.71 |
| E2E seconds | 39.01 | 33.65 | 86.75 | 79.63 | 101.56 | 89.75 |
| Approx TPOT ms | 161.40 | 140.13 | 246.85 | 216.47 | 251.93 | 221.05 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 67.07 | 65.00–70.00 |
| p95 | 699.00 | 500.00–750.00 |
| p99 | 2,090.36 | 1,000.00–2,500.00 |

Native ITL mean 138.91 ms; 64,095 intervals; 2,347 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 52,997,259,264 bytes; backend load-time counter 0.000 ms; backend store-time counter 1,063.663 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 99.11 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 65.97 | 90.00 | 90.00 |
| gpu_memory_mib | 90,057.38 | 90,071.00 | 90,071.00 |
| gpu_power_watts | 500.81 | 605.82 | 613.88 |
| gpu_sm_clock_mhz | 2,375.49 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 52.84 | 64.00 | 64.00 |
| num_requests_waiting | 3.88 | 32.80 | 51.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 60.33%, p95 77.78%, peak 78.70%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0020-mixed-boundary__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0020-mixed-boundary__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0020-mixed-boundary__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0020-mixed-boundary__TPOT.jpg)


### open-loop-0.5

sustained; workload mixed; concurrency ceiling 64; 80 outcomes, 80 successful; elapsed 118.71 seconds. Actual interval: 2026-11-13T17:56:12-05:00 to 2026-11-13T17:58:10-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 0.53 | 0.46 | 2.07 | 2.08 | 3.25 | 3.25 |
| E2E seconds | 19.25 | 11.64 | 51.44 | 31.18 | 52.58 | 32.69 |
| Approx TPOT ms | 97.58 | 57.03 | 113.81 | 74.27 | 130.49 | 89.40 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 44.71 | 40.00–45.00 |
| p95 | 66.60 | 65.00–70.00 |
| p99 | 443.05 | 400.00–500.00 |

Native ITL mean 57.44 ms; 18,096 intervals; 7 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 15,354,822,656 bytes; backend load-time counter 0.000 ms; backend store-time counter 296.244 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.35 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 76.97 | 90.00 | 90.00 |
| gpu_memory_mib | 90,071.00 | 90,071.00 | 90,071.00 |
| gpu_power_watts | 408.93 | 601.70 | 607.47 |
| gpu_sm_clock_mhz | 2,401.21 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 8.92 | 13.00 | 14.00 |
| num_requests_waiting | 0.01 | 0.00 | 1.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 10.68%, p95 16.01%, peak 18.13%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0021-open-loop-0.5__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0021-open-loop-0.5__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0021-open-loop-0.5__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0021-open-loop-0.5__TPOT.jpg)


### open-loop-0.8

sustained; workload mixed; concurrency ceiling 64; 121 outcomes, 121 successful; elapsed 120.50 seconds. Actual interval: 2026-11-13T17:58:32-05:00 to 2026-11-13T18:00:33-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 0.58 | 0.57 | 2.71 | 2.71 | 3.28 | 3.27 |
| E2E seconds | 17.23 | 11.84 | 57.12 | 41.18 | 64.10 | 44.11 |
| Approx TPOT ms | 109.34 | 71.87 | 131.42 | 97.04 | 152.16 | 103.59 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 50.26 | 50.00–55.00 |
| p95 | 207.70 | 200.00–300.00 |
| p99 | 656.70 | 500.00–750.00 |

Native ITL mean 70.97 ms; 26,247 intervals; 29 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 21,055,078,400 bytes; backend load-time counter 0.000 ms; backend store-time counter 405.906 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 97.91 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 72.08 | 88.00 | 88.00 |
| gpu_memory_mib | 90,075.99 | 90,071.00 | 90,630.00 |
| gpu_power_watts | 437.15 | 602.61 | 608.21 |
| gpu_sm_clock_mhz | 2,388.68 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 15.83 | 26.00 | 30.00 |
| num_requests_waiting | 0.04 | 0.00 | 4.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 18.41%, p95 29.21%, peak 30.66%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0022-open-loop-0.8__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0022-open-loop-0.8__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0022-open-loop-0.8__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0022-open-loop-0.8__TPOT.jpg)


### open-loop-1

sustained; workload mixed; concurrency ceiling 64; 147 outcomes, 147 successful; elapsed 122.78 seconds. Actual interval: 2026-11-13T18:00:56-05:00 to 2026-11-13T18:02:59-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 0.72 | 0.67 | 2.80 | 2.75 | 4.22 | 4.23 |
| E2E seconds | 20.66 | 14.84 | 65.41 | 46.60 | 69.65 | 52.17 |
| Approx TPOT ms | 124.75 | 85.44 | 154.59 | 109.31 | 184.42 | 124.57 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 53.03 | 50.00–55.00 |
| p95 | 249.06 | 200.00–300.00 |
| p99 | 785.21 | 750.00–1,000.00 |

Native ITL mean 83.19 ms; 32,237 intervals; 44 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 26,241,925,120 bytes; backend load-time counter 0.000 ms; backend store-time counter 528.498 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.32 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 69.66 | 88.00 | 90.00 |
| gpu_memory_mib | 90,071.00 | 90,071.00 | 90,071.00 |
| gpu_power_watts | 461.74 | 602.25 | 607.52 |
| gpu_sm_clock_mhz | 2,384.39 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 22.32 | 39.35 | 45.00 |
| num_requests_waiting | 0.05 | 0.00 | 4.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 26.02%, p95 43.86%, peak 49.55%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0023-open-loop-1__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0023-open-loop-1__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0023-open-loop-1__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0023-open-loop-1__TPOT.jpg)


### open-loop-1.2

sustained; workload mixed; concurrency ceiling 64; 181 outcomes, 181 successful; elapsed 127.14 seconds. Actual interval: 2026-11-13T18:03:22-05:00 to 2026-11-13T18:05:29-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 1.13 | 0.93 | 4.00 | 3.48 | 4.81 | 4.76 |
| E2E seconds | 24.89 | 19.96 | 77.76 | 59.52 | 89.21 | 65.33 |
| Approx TPOT ms | 147.65 | 110.84 | 191.61 | 154.44 | 203.05 | 161.41 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 60.67 | 60.00–65.00 |
| p95 | 364.71 | 300.00–400.00 |
| p99 | 961.74 | 750.00–1,000.00 |

Native ITL mean 107.24 ms; 40,011 intervals; 306 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 32,968,998,912 bytes; backend load-time counter 0.000 ms; backend store-time counter 649.596 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.09 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 69.27 | 89.00 | 90.00 |
| gpu_memory_mib | 90,071.00 | 90,071.00 | 90,071.00 |
| gpu_power_watts | 479.15 | 602.49 | 605.65 |
| gpu_sm_clock_mhz | 2,380.34 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 34.42 | 55.00 | 61.00 |
| num_requests_waiting | 0.07 | 0.00 | 4.00 |
| client_backlog | 0.01 | 0.00 | 1.00 |

Sampled GPU KV occupancy: mean 39.38%, p95 58.02%, peak 61.48%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0024-open-loop-1.2__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0024-open-loop-1.2__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0024-open-loop-1.2__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0024-open-loop-1.2__TPOT.jpg)


### validate-medium-8

capacity; workload medium; concurrency ceiling 8; 100 outcomes, 100 successful; elapsed 174.06 seconds. Actual interval: 2026-11-13T18:05:51-05:00 to 2026-11-13T18:08:46-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 2.48 | 2.46 | 2.59 | 2.63 | 2.70 | 2.64 |
| E2E seconds | 22.31 | 13.49 | 23.22 | 13.53 | 23.22 | 13.88 |
| Approx TPOT ms | 78.25 | 42.79 | 81.10 | 43.92 | 81.97 | 44.09 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 42.51 | 40.00–45.00 |
| p95 | 44.79 | 40.00–45.00 |
| p99 | 44.99 | 40.00–45.00 |

Native ITL mean 43.27 ms; 25,500 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 25,670,451,200 bytes; backend load-time counter 0.000 ms; backend store-time counter 492.507 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 99.35 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 79.13 | 88.00 | 88.00 |
| gpu_memory_mib | 90,071.00 | 90,071.00 | 90,071.00 |
| gpu_power_watts | 391.60 | 600.89 | 607.22 |
| gpu_sm_clock_mhz | 2,401.68 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 7.02 | 8.00 | 8.00 |
| num_requests_waiting | 0.01 | 0.00 | 1.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 6.43%, p95 7.25%, peak 9.67%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0025-validate-medium-8__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0025-validate-medium-8__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0025-validate-medium-8__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0025-validate-medium-8__TPOT.jpg)


### validate-short-8

capacity; workload short; concurrency ceiling 8; 100 outcomes, 100 successful; elapsed 77.61 seconds. Actual interval: 2026-11-13T18:09:08-05:00 to 2026-11-13T18:10:26-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 0.76 | 0.64 | 0.79 | 0.67 | 0.79 | 0.68 |
| E2E seconds | 10.81 | 5.99 | 11.25 | 6.06 | 11.25 | 6.06 |
| Approx TPOT ms | 79.28 | 42.12 | 82.40 | 43.03 | 82.46 | 43.19 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 42.50 | 40.00–45.00 |
| p95 | 44.78 | 40.00–45.00 |
| p99 | 44.99 | 40.00–45.00 |

Native ITL mean 42.34 ms; 12,700 intervals; 0 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 0 bytes; backend load-time counter 0.000 ms; backend store-time counter 0.000 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.32 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 82.04 | 88.00 | 88.00 |
| gpu_memory_mib | 90,071.00 | 90,071.00 | 90,071.00 |
| gpu_power_watts | 369.45 | 502.59 | 510.62 |
| gpu_sm_clock_mhz | 2,399.44 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 7.11 | 8.00 | 8.00 |
| num_requests_waiting | 0.00 | 0.00 | 0.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 4.30%, p95 4.83%, peak 4.83%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0026-validate-short-8__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0026-validate-short-8__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0026-validate-short-8__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0026-validate-short-8__TPOT.jpg)


### short-boundary-32

capacity; workload short; concurrency ceiling 32; 288 outcomes, 288 successful; elapsed 81.02 seconds. Actual interval: 2026-11-13T18:10:49-05:00 to 2026-11-13T18:12:10-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 2.29 | 2.33 | 2.81 | 2.66 | 2.81 | 2.71 |
| E2E seconds | 13.37 | 9.00 | 13.51 | 9.11 | 13.51 | 9.16 |
| Approx TPOT ms | 86.62 | 52.57 | 89.86 | 62.05 | 97.07 | 62.12 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 49.12 | 45.00–50.00 |
| p95 | 54.57 | 50.00–55.00 |
| p99 | 59.81 | 55.00–60.00 |

Native ITL mean 52.31 ms; 36,576 intervals; 18 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 0 bytes; backend load-time counter 0.000 ms; backend store-time counter 0.000 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.56 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 75.65 | 88.00 | 88.00 |
| gpu_memory_mib | 90,071.00 | 90,071.00 | 90,071.00 |
| gpu_power_watts | 437.34 | 602.01 | 606.09 |
| gpu_sm_clock_mhz | 2,389.16 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 26.37 | 32.00 | 32.00 |
| num_requests_waiting | 0.40 | 0.00 | 15.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 15.94%, p95 19.34%, peak 19.34%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0027-short-boundary-32__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0027-short-boundary-32__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0027-short-boundary-32__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0027-short-boundary-32__TPOT.jpg)


### long-boundary-32

capacity; workload long; concurrency ceiling 32; 32 outcomes, 32 successful; elapsed 75.31 seconds. Actual interval: 2026-11-13T18:12:33-05:00 to 2026-11-13T18:13:48-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 25.58 | 25.41 | 44.48 | 44.23 | 44.82 | 44.50 |
| E2E seconds | 85.08 | 74.53 | 86.15 | 75.22 | 86.18 | 75.27 |
| Approx TPOT ms | 116.44 | 96.13 | 151.99 | 131.86 | 155.95 | 135.88 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 62.47 | 60.00–65.00 |
| p95 | 64.90 | 60.00–65.00 |
| p99 | 1,979.24 | 1,000.00–2,500.00 |

Native ITL mean 96.25 ms; 16,352 intervals; 471 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 23,012,048,896 bytes; backend load-time counter 0.000 ms; backend store-time counter 475.320 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.48 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 65.55 | 90.00 | 90.00 |
| gpu_memory_mib | 90,071.00 | 90,071.00 | 90,071.00 |
| gpu_power_watts | 501.95 | 604.24 | 606.69 |
| gpu_sm_clock_mhz | 2,373.68 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 22.17 | 32.00 | 32.00 |
| num_requests_waiting | 8.01 | 26.50 | 30.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 47.61%, p95 69.26%, peak 73.26%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0028-long-boundary-32__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0028-long-boundary-32__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0028-long-boundary-32__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0028-long-boundary-32__TPOT.jpg)


### short-boundary-64

capacity; workload short; concurrency ceiling 64; 384 outcomes, 384 successful; elapsed 76.64 seconds. Actual interval: 2026-11-13T18:14:11-05:00 to 2026-11-13T18:15:27-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 3.39 | 3.37 | 5.41 | 4.79 | 5.41 | 5.36 |
| E2E seconds | 15.84 | 12.74 | 18.01 | 13.74 | 18.03 | 15.00 |
| Approx TPOT ms | 98.80 | 73.82 | 108.23 | 85.14 | 114.12 | 91.48 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 57.73 | 55.00–60.00 |
| p95 | 63.42 | 60.00–65.00 |
| p99 | 856.55 | 750.00–1,000.00 |

Native ITL mean 75.17 ms; 48,768 intervals; 393 over one second. Preemptions 0; CPU loads 0 bytes; CPU stores 0 bytes; backend load-time counter 0.000 ms; backend store-time counter 0.000 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 98.49 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 71.08 | 89.00 | 89.00 |
| gpu_memory_mib | 90,078.87 | 90,071.00 | 90,630.00 |
| gpu_power_watts | 454.73 | 603.32 | 604.90 |
| gpu_sm_clock_mhz | 2,385.11 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 52.24 | 64.00 | 64.00 |
| num_requests_waiting | 2.07 | 9.00 | 48.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 31.56%, p95 38.67%, peak 38.67%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0029-short-boundary-64__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0029-short-boundary-64__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0029-short-boundary-64__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0029-short-boundary-64__TPOT.jpg)


### long-boundary-64

capacity; workload long; concurrency ceiling 64; 64 outcomes, 64 successful; elapsed 151.80 seconds. Actual interval: 2026-11-13T18:15:50-05:00 to 2026-11-13T18:18:22-05:00.

| Client metric | Historical p50 | Combined p50 | Historical p95 | Combined p95 | Historical p99 | Combined p99 |
| --- | --- | --- | --- | --- | --- | --- |
| TTFT seconds | 48.38 | 48.07 | 133.20 | 123.25 | 135.01 | 124.59 |
| E2E seconds | 135.95 | 125.55 | 176.73 | 151.62 | 176.91 | 151.73 |
| Approx TPOT ms | 171.28 | 151.50 | 199.32 | 180.46 | 199.40 | 184.76 |

| Native ITL | Estimate ms | Containing bucket ms |
| --- | --- | --- |
| p50 | 71.19 | 70.00–75.00 |
| p95 | 1,057.28 | 1,000.00–2,500.00 |
| p99 | 2,213.58 | 1,000.00–2,500.00 |

Native ITL mean 137.28 ms; 32,704 intervals; 1,700 over one second. Preemptions 4; CPU loads 2,670,985,216 bytes; CPU stores 46,178,041,856 bytes; backend load-time counter 49.845 ms; backend store-time counter 936.642 ms.

| Sampled resource | Mean | p95 | Peak |
| --- | --- | --- | --- |
| gpu_util_percent | 99.16 | 100.00 | 100.00 |
| gpu_memory_controller_busy_percent | 66.13 | 91.00 | 91.00 |
| gpu_memory_mib | 90,071.00 | 90,071.00 | 90,071.00 |
| gpu_power_watts | 508.01 | 607.59 | 614.59 |
| gpu_sm_clock_mhz | 2,372.57 | 2,415.00 | 2,415.00 |
| gpu_memory_clock_mhz | 12,481.00 | 12,481.00 | 12,481.00 |
| num_requests_running | 30.91 | 47.00 | 47.00 |
| num_requests_waiting | 21.52 | 56.00 | 62.00 |
| client_backlog | 0.00 | 0.00 | 0.00 |

Sampled GPU KV occupancy: mean 67.03%, p95 99.40%, peak 99.85%. Resource means include the scenario sampling period and drain.

[First-token latency(TTFT) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0030-long-boundary-64__TTFT.jpg)

[Inter-token latency(ITL) p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0030-long-boundary-64__ITL.jpg)

[GPU utilization screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0030-long-boundary-64__GPU-util.jpg)

[TPOT p95 screenshot](D:/AILearn/images-in-chat/2026-11-13-combined-b/0030-long-boundary-64__TPOT.jpg)

One additional event, graph-observer-disable-flush, is a separately scored correctness request. It is excluded from the 29 canonical cases and capacity claims, and its four screenshots are included in the full gallery.


## Restoration evidence charts and source data

Production restoration completed November 13 at 6:40 p.m. America/New_York, 86.6 minutes into the fresh 150-minute maintenance window. The original two-sequence production limit, context 40,960, native CPU KV 64 GiB, graph captures [1,2], service quotas and pinned image were restored. Base-model response, authenticated metrics, empty queues/transfers, memory reserves and cleanup passed independent verification. Temporary helpers exited and the rollback safeguards were disarmed.

Native replay was observed during the first three excluded warmups, with request-time deltas 254, 510 and 1,022. The observer was removed before measured cases. Later FULL dispatch was observed at padded sizes 1,2,4,8,16,32,64,128. Size 256 was configured, but no actual size-256 execution or capacity was established.

[Original medium concurrency sweep chart](D:/AILearn/images-in-chat/2026-11-13-combined-b/analysis/combined-medium-sweep.png)

[Original combined validation chart](D:/AILearn/images-in-chat/2026-11-13-combined-b/analysis/combined-validation-boundaries.png)

[Exact historical arrival replay chart](D:/AILearn/images-in-chat/2026-11-13-combined-b/analysis/combined-open-loop.png)

[Native ITL and CPU transfer chart](D:/AILearn/images-in-chat/2026-11-13-combined-b/analysis/combined-native-itl-pressure.png)

[Full gallery with all 120 scenario screenshots](D:/AILearn/images-in-chat/2026-11-13-combined-b/index.md)

[Original report](D:/AILearn/reports/2026-11-13-combined-capacity/REPORT.md)

[All case comparison CSV](D:/AILearn/reports/2026-11-13-combined-capacity/comparison.csv)

[Audited source measurements](D:/AILearn/reports/2026-11-13-combined-capacity/analysis.json)

[Raw numerical evidence archive](D:/AILearn/reports/2026-11-13-combined-capacity/combined-capacity-2026-11-13-numerical.zip)

[Restoration summary](D:/AILearn/reports/2026-11-13-combined-capacity/restoration-summary.json)

The numerical archive contains the raw per-scenario request records, sampled metrics and Prometheus evidence. It excludes credentials, private controls and raw dashboard screenshots. Source for this version: the audited analysis.json and accepted screenshots.json. This version changes presentation and explanations only; no model restart, inference, rebenchmark or production change was performed.
