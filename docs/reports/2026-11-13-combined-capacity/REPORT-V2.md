# Qwen base load test results

November 13, 2026 · First test versus CUDA graphs + CPU KV offload.

## Results

2,583 / 2,583 benchmark requests succeeded. Short-request qualifying concurrency increased from 32 to 64; medium remains 8. Production was restored to its original two-request limit with offloading and graphs enabled.

C = outstanding requests. TTFT = time to first content; E2E = complete response time. Approximate TPOT measures average time per output token within each response; lower is better. All comparison latency values below are p95.

## Short requests

512 input / 128 output tokens. Before → after.

![Short request comparison](D:/AILearn/images-in-chat/2026-11-13-combined-b/v2/short-requests-before-after.png)

| Case | Approx TPOT ms/token | Less time/token | TTFT s | E2E s | Output tokens/s | Requests |
| --- | --- | --- | --- | --- | --- | --- |
| C8 validation | 82.40 → 43.03 | 47.8% | 0.79 → 0.67 | 11.25 → 6.06 | 92.10 → 164.93 | 100 → 100 |
| C32 | 89.86 → 62.05 | 30.9% | 2.81 → 2.66 | 13.51 → 9.11 | 305.60 → 454.97 | 192 → 288 |
| C64 | 108.23 → 85.14 | 21.3% | 5.41 → 4.79 | 18.01 → 13.74 | 518.25 → 641.36 | 320 → 384 |

C64 now passes the original targets. At C8, time per token fell 47.8%.

## Medium requests

2,048 input / 256 output tokens. Before → after.

![Medium request comparison](D:/AILearn/images-in-chat/2026-11-13-combined-b/v2/medium-requests-before-after.png)

| Case | Approx TPOT ms/token | Less time/token | TTFT s | E2E s | Output tokens/s | Requests |
| --- | --- | --- | --- | --- | --- | --- |
| C1 sweep | 75.66 → 39.73 | 47.5% | 0.50 → 0.45 | 19.77 → 10.56 | 13.25 → 24.40 | 7 → 12 |
| C2 sweep | 91.56 → 41.71 | 54.4% | 0.82 → 0.71 | 24.11 → 11.31 | 22.68 → 43.31 | 10 → 17 |
| C4 sweep | 89.77 → 42.58 | 52.6% | 1.43 → 1.35 | 24.27 → 12.21 | 42.77 → 84.45 | 16 → 32 |
| C8 sweep | 94.07 → 43.96 | 53.3% | 2.68 → 2.72 | 26.36 → 13.56 | 78.93 → 151.60 | 32 → 56 |
| C16 sweep | 103.37 → 53.44 | 48.3% | 5.43 → 5.24 | 30.91 → 17.92 | 140.11 → 241.94 | 63 → 96 |
| C32 sweep | 118.80 → 82.75 | 30.3% | 10.60 → 10.62 | 40.02 → 29.83 | 249.70 → 344.27 | 96 → 128 |
| C64 sweep | 153.78 → 131.98 | 14.2% | 21.53 → 20.97 | 59.71 → 52.88 | 338.12 → 432.82 | 147 → 184 |
| C8 validation | 81.10 → 43.92 | 45.8% | 2.59 → 2.63 | 23.22 → 13.53 | 88.00 → 147.07 | 100 → 100 |

C8 validation: time per token fell 45.8%, while TTFT stayed near 2.6 s. C16 still exceeds the 5 s TTFT target.

## Long requests

8,192 input / 512 output tokens. Before → after.

![Long request comparison](D:/AILearn/images-in-chat/2026-11-13-combined-b/v2/long-requests-before-after.png)

| Case | Approx TPOT ms/token | Less time/token | TTFT s | E2E s | Output tokens/s | Requests |
| --- | --- | --- | --- | --- | --- | --- |
| C32 | 151.99 → 131.86 | 13.2% | 44.48 → 44.23 | 86.15 → 75.22 | 190.05 → 217.55 | 32 → 32 |
| C64 | 199.32 → 180.46 | 9.5% | 133.20 → 123.25 | 176.73 → 151.62 | 185.18 → 215.87 | 64 → 64 |

Single waves of 32 / 64 requests. C64 time per token fell 9.5%; first-token latency remains high.

## Streaming stalls and CPU retrieval

| Case | New ITL mean ms | New ITL p95 ms | Intervals over 1 s | Preemptions | CPU loads GB |
| --- | --- | --- | --- | --- | --- |
| Short C64 | 75.17 | 63.42 | 0.806% | 0 | 0.000 |
| Medium C8 validation | 43.27 | 44.79 | 0.000% | 0 | 0.000 |
| Long C64 | 137.28 | 1057.28 | 5.198% | 4 | 2.671 |
| C128 pressure warmup | 146.32 | 884.09 | 4.433% | 2 | 0.513 |

ITL measures individual token gaps; approximate TPOT averages each response. New ITL has no matching historical baseline. Percentiles are histogram estimates; long C64 p95 falls within the 1–2.5 s bucket.

CPU retrieval occurred only in the two pressure cases above. Offloading did not eliminate preemptions. The combined test cannot isolate the contribution of either feature.

## Capacity and limits

Passing requires ≥100 outcomes, ≥99% success, TTFT p95 ≤5 s and approximate TPOT p95 ≤100 ms. Long bursts and the C128 warmup do not establish sustained capacity. The common validated short/medium concurrency remains 8; acceptable performance for 100 simultaneous requests was not established.

Comparison uses the saved historical run, not a fresh baseline. It measures the private base engine; public gateway capacity was not tested. GPU KV capacity: 31.73 GiB; mapped CPU KV: 63.98 GiB. Exact original GPU KV allocation is unknown.

## Detailed data

[All scenarios, GPU and KV metrics, definitions and screenshot links](D:/AILearn/reports/2026-11-13-combined-capacity/REPORT-V2-DETAILED.html)

[Full Grafana screenshot gallery](D:/AILearn/images-in-chat/2026-11-13-combined-b/index.md)

[Comparison CSV](D:/AILearn/reports/2026-11-13-combined-capacity/comparison.csv)

[Raw numerical evidence](D:/AILearn/reports/2026-11-13-combined-capacity/combined-capacity-2026-11-13-numerical.zip)
