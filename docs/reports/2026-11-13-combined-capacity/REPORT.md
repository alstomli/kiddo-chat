# Combined KV offload and CUDA graph capacity results

Completed 29/29 canonical cases and 30/30 total events. Production restoration and safety-process shutdown were verified by the test owner.

2,583/2,583 benchmark request outcomes succeeded; the excluded flush adds one separately scored correctness request.

| Highest tested SLO-qualified concurrency | Historical | Combined B |
| --- | ---: | ---: |
| Short 512/128 | 32 | 64 |
| Medium 2048/256 | 8 | 8 |
| Common tested short/medium envelope | 8 | 8 |

Qualification requires at least 100 outcomes, at least 99% success, client TTFT p95 ≤5 s and legacy approximate TPOT p95 ≤100 ms. Latency quantiles use successful requests; failures and cancellations remain in the success denominator. This measures the private base-text engine, with the public gateway bypassed.

## Historical comparison

| Case | B outcomes | Output tok/s historical → B | Client TTFT p95 s historical → B | Approx. TPOT p95 ms historical → B |
| --- | ---: | ---: | ---: | ---: |
| medium-sweep-1 | 12 | 13.25 → 24.40 | 0.50 → 0.45 | 75.66 → 39.73 |
| medium-sweep-2 | 17 | 22.68 → 43.31 | 0.82 → 0.71 | 91.56 → 41.71 |
| medium-sweep-4 | 32 | 42.77 → 84.45 | 1.43 → 1.35 | 89.77 → 42.58 |
| medium-sweep-8 | 56 | 78.93 → 151.60 | 2.68 → 2.72 | 94.07 → 43.96 |
| medium-sweep-16 | 96 | 140.11 → 241.94 | 5.43 → 5.24 | 103.37 → 53.44 |
| medium-sweep-32 | 128 | 249.70 → 344.27 | 10.60 → 10.62 | 118.80 → 82.75 |
| medium-sweep-64 | 184 | 338.12 → 432.82 | 21.53 → 20.97 | 153.78 → 131.98 |
| validate-short-8 | 100 | 92.10 → 164.93 | 0.79 → 0.67 | 82.40 → 43.03 |
| validate-medium-8 | 100 | 88.00 → 147.07 | 2.59 → 2.63 | 81.10 → 43.92 |
| short-boundary-32 | 288 | 305.60 → 454.97 | 2.81 → 2.66 | 89.86 → 62.05 |
| short-boundary-64 | 384 | 518.25 → 641.36 | 5.41 → 4.79 | 108.23 → 85.14 |
| long-boundary-32 | 32 | 190.05 → 217.55 | 44.48 → 44.23 | 151.99 → 131.86 |
| long-boundary-64 | 64 | 185.18 → 215.87 | 133.20 → 123.25 | 199.32 → 180.46 |

Long C32/C64 are matched single-wave bursts, with only 32/64 outcomes. They do not establish steady long-workload capacity. C128 is an excluded warmup; no steady C128 or C256 case was run. No global peak or untested intermediate concurrency is established.

## Native ITL and CPU retrieval evidence

Historical approximate TPOT is the client first-to-last content-chunk duration divided by validated output tokens minus one. Current native ITL comes from server histogram deltas. They are reported separately; no historical server-ITL improvement is claimed. Native p95 values are interpolated bucket estimates, qualified as per-token only when the successful uncensored decode-interval count matches. Native ITL weighs individual intervals, whereas approximate TPOT first averages each request and then takes request quantiles; the two p95 values can differ substantially.

Across the canonical cases, 555,241 native ITL intervals match the exact successful output-token interval count. The raw bucket boundaries, counts and sums are retained; a coarse bucket is shown as a range rather than an exact observed percentile.

| Case | Mean ms | p50 ms (bucket) | p95 ms (bucket) | p99 ms (bucket) | Intervals >1 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| validate-short-8 | 42.34 | 42.50 (40–45) | 44.78 (40–45) | 44.99 (40–45) | 0/12700 (0.000%) |
| validate-medium-8 | 43.27 | 42.51 (40–45) | 44.79 (40–45) | 44.99 (40–45) | 0/25500 (0.000%) |
| short-boundary-64 | 75.17 | 57.73 (55–60) | 63.42 (60–65) | 856.55 (750–1000) | 393/48768 (0.806%) |
| warm-shape-128 | 146.32 | 81.87 (80–85) | 884.09 (750–1000) | 2161.64 (1000–2500) | 1447/32640 (4.433%) |
| long-boundary-64 | 137.28 | 71.19 (70–75) | 1057.28 (1000–2500) | 2213.58 (1000–2500) | 1700/32704 (5.198%) |

Passing the declared client TTFT/approximate-TPOT rule does not establish an interval-tail SLO: short C64 still has native intervals exceeding one second. These are observed server intervals; per-request attribution and causes of individual stalls were not traced.

Positive CPU-load bytes establish actual retrieval in 2 cases. Loads coincided with preemptions under unique request salts in 2 cases, providing scenario-level resume evidence. Per-request trace attribution and an isolated causal latency benefit are not established.

The initial prompt-host-hit counter can remain zero during resumed decoding: vLLM 0.32.0 records preempted cache statistics separately and returns before updating the admission hit-by-source fields. The saved conservative conjunction flag is retained unchanged, but does not negate positive CPU loads. [Prefix statistics source](https://github.com/vllm-project/vllm/blob/v0.32.0/vllm/v1/metrics/stats.py#L126-L158) and [admission metric definition](https://github.com/vllm-project/vllm/blob/v0.32.0/vllm/v1/metrics/loggers.py#L719-L727).

CPU usage/read/write gauges describe active transfer pins and unfinished transfers, rather than retained host-cache occupancy (`vllm/v1/kv_offload/cpu/spec.py`, `CPUOffloadingSpec.build_metric_definitions`). Zero drained gauges therefore do not imply an empty CPU cache. Transfer bytes are cumulative movement, not simultaneous resident memory.

| Case | Preemptions | Host-hit tokens | CPU load bytes | CPU store bytes | Native ITL p95 ms (bucket bounds) | ITL count |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| warm-shape-128 | 2 | 0 | 513409024 | 32858177536 | 884.09 (750–1000) | 32640 |
| long-boundary-64 | 4 | 0 | 2670985216 | 46178041856 | 1057.28 (1000–2500) | 32704 |

## Scope and restoration

Only B was run now. The historical arm, corpus generator, model-config/template hashes, fixed offered arrivals and workload sequence were reused. Results reflect the combined graph/offload configuration and run-to-run conditions, rather than isolating either feature.

The B pool actually allocated 663 GPU blocks / 34,065,088,512 bytes and 1337 CPU chunks / 68,695,359,488 bytes. The exact November 11 GPU block allocation was not recorded; a later 667-block reference is not treated as the historical allocation. GPU utilization is resource context, not proof of a bottleneck or CPU-offload benefit.

The numerical data retain GPU busy percentage, memory-controller busy percentage, memory, power and clocks. SM-active and DRAM-active profiling counters were unavailable and were not sampled; memory-controller busy percentage is not substituted for those counters.

Canonical warm-short ran first. The first three warmups included temporary replay observations; their timings are operational evidence. Their request-time native replay deltas were [254, 510, 1022] (1786 total). A scored excluded flush restored the native replay method before nonwarmup measurement. Later sanitized telemetry observed FULL dispatch at padded sizes [1, 2, 4, 8, 16, 32, 64, 128]; capturing 256 does not establish actual 256 dispatch or capacity.

Testing used sequence ceiling 256, batched tokens 8192, context 40960, GPU utilization 0.90, zero weight offload, native CPU KV 64 GiB and decode graph captures through 256. The test owner restored the original enabled production profile: two sequences, graph captures [1,2], native CPU KV 64 GiB and the same pinned image. No gateway quota increase is implied.

## Reusing this test

Reuse the committed canonical plan, bundle builder and tester controls instead of rebuilding the harness. For the next run, refresh only the enabled production snapshot, owned temporary run directory and lease; verify unchanged source hashes and check only changed startup/manifest parts, retaining the fresh snapshot, startup contract and watchdog checks, then execute the unchanged plan. Keep report generation and queued screenshots separate from live load. A new safety window and restoration target are always required.

During restoration, check structure/configuration and service health first, then run one required base smoke to initialize lazily registered CPU-transfer labels. Wait for publication and all five idle queue/transfer gauges before completing the idle receipt. This ordering does not add inference before the canonical cold warm-short case.

## Charts and data

![Medium sweep](D:/AILearn/images-in-chat/2026-11-13-combined-b/analysis/combined-medium-sweep.png)

![Validation and boundary cases](D:/AILearn/images-in-chat/2026-11-13-combined-b/analysis/combined-validation-boundaries.png)

![Fixed open-loop replay](D:/AILearn/images-in-chat/2026-11-13-combined-b/analysis/combined-open-loop.png)

![Current native ITL and transfer evidence](D:/AILearn/images-in-chat/2026-11-13-combined-b/analysis/combined-native-itl-pressure.png)

[Numerical archive](D:/AILearn/reports/2026-11-13-combined-capacity/combined-capacity-2026-11-13-numerical.zip) · SHA256 `600601792367e1d083926d0103781949c8cc228d52b334316a44a3ffd9bfb4c8`

[All-case comparison CSV](D:/AILearn/reports/2026-11-13-combined-capacity/comparison.csv) · [Audited analysis JSON](D:/AILearn/reports/2026-11-13-combined-capacity/analysis.json)

[Full screenshot gallery](D:/AILearn/images-in-chat/2026-11-13-combined-b/index.md). Private control files, credentials and raw dashboard screenshots are excluded from the numerical archive.
