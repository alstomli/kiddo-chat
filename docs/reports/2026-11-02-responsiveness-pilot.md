# Qwen responsiveness pilot — November 2, 2026

Nine real frontend requests, 11:17:07–11:19:35 AM America/New_York (EST, UTC−05:00).
Three fixed prompts, three fresh conversations per prompt; repetitions 1/2/3 retained separately.
Browser: existing signed-in ChatGPT in-app browser, made visible; the actual page recorded the timing.
Settings: temperature 0.7, output budget 128, context 40960, safety 32, prefix reuse allowed, thinking off.
The engine was already warm. First runs are first uses of these prompts in the pilot, not cold model starts.

## Main finding

**the largest actionable first-content delay is outside the gateway handler.**

Gateway entry → first content: 80.9–107.1 ms. Browser Send → first content: 684.7–1880.9 ms.
Matched per-request differences: 599.5–1796.8 ms (median 954.2 ms). These combine work before gateway entry and delivery after gateway first content, including networking/proxy/Next.js. They do not identify which component caused the delay.
The frontend source performs an uncached gateway /health capability request before every generation; this is a specific hypothesis to measure, not a proven explanation.

## Per-request measurements

All timings are in milliseconds. First render is a paint estimate, not an exact compositor timestamp.

| Case/rep | input/output | browser first content / first render / completion | gateway context fit / upstream first content / total | finish |
| --- | --- | --- | --- | --- |
| English 1 | 48/84 | 1409.9 / 1453.0 / 3262.0 | 2.546 / 86.569 / 1946.171 | stop |
| English 2 | 48/75 | 1044.1 / 1082.0 / 2679.8 | 2.730 / 85.832 / 1744.534 | stop |
| English 3 | 48/69 | 989.4 / 1038.1 / 2491.7 | 2.720 / 103.015 / 1627.198 | stop |
| Chinese 1 | 57/95 | 936.6 / 982.3 / 3032.8 | 2.671 / 95.344 / 2204.078 | stop |
| Chinese 2 | 57/113 | 684.7 / 722.3 / 3176.3 | 2.557 / 80.196 / 2594.069 | stop |
| Chinese 3 | 57/109 | 1880.9 / 1922.3 / 4292.9 | 2.250 / 79.994 / 2502.719 | stop |
| Code 1 | 62/128 | 1147.4 / 1215.9 / 4000.2 | 2.638 / 77.169 / 2925.198 | length |
| Code 2 | 62/128 | 846.4 / 888.9 / 3675.1 | 2.828 / 76.537 / 2924.923 | length |
| Code 3 | 62/128 | 1184.4 / 1231.0 / 4005.8 | 2.355 / 76.096 / 2930.022 | length |

## Interpretation

- Context fitting took only 2.25–2.83 ms. There was no browser/gateway trimming and all exact tokenizer counts matched vLLM usage.
- First-render estimate followed received content by 37.6–68.5 ms (median 43.1 ms); rendering was a small part of initial waiting in this workload.
- Engine counter deltas give mean TTFT 82.95 ms across nine requests, mean ITL 22.388 ms across 920 subsequent-token intervals, and mean queue time 0.0225 ms across nine requests. Decode was approximately 44.7 tokens/second, consistent with gateway-based per-request estimates 44.64–44.73.
- Prompt usage totals were 501 input tokens; output totals were 929 tokens. Independent before/after model counters agree exactly. Completed requests increased from 1 to 10, with no new abort/error/repetition outcomes.
- Six responses finished with stop; all three code responses reached 128 tokens and finished with length. Transport completed successfully for all nine, which is different from all nine fully satisfying the prompt.
- Prefix-hit tokens increased by zero while queried prompt tokens increased by 501. Do not attribute shorter repeated browser latency to prefix reuse. The live cache block size is 784 tokens with align mode and shared-prefix checkpoint disabled; these 48–62-token prompts are below one block, consistent with no hits. This is an inference from live settings and version-matched vLLM documentation, not a cache-configuration failure diagnosis.
- Sampled Grafana values show at most one running request and zero waiting, healthy scrapes/GPU collector, peak KV occupancy 1.754%, GPU allocation about 28.22 GiB of 31.86 GiB. High allocated VRAM is not evidence of high live KV occupancy. Samples can miss short spikes; cumulative queue metrics provide additional evidence.
- Longer output explains much of generation duration; actual output lengths differed across the English/Chinese repetitions. This pilot does not show a causal engine speedup.

## Quality review

- English 1: Three sentences; clear basic prefill/decode distinction; compute/memory-bound wording is a workload-dependent simplification.
- English 2: Three sentences; clear basic distinction; compute/memory-bound wording is a workload-dependent simplification.
- English 3: Three sentences; clear basic prefill/decode distinction.
- Chinese 1: Explains temporary inference state, but the blanket claim that caches cannot be reused across conversations is inaccurate for prefix caching.
- Chinese 2: Explains temporary inference state, but strict confinement to one conversation overstates cache lifetime; shared prefix reuse is possible.
- Chinese 3: Explains temporary inference state, but incorrectly claims lower VRAM overhead: ordinary KV caching stores extra state to avoid repeated computation. Cache lifetime also depends on serving policy.
- Code 1: Function passes four behavior checks and includes an example; budget reached (length finish).
- Code 2: Function passes four behavior checks; example missing because output ends after its heading (length finish).
- Code 3: Function passes four behavior checks and includes an example; budget reached (length finish).

Code checks: `average([1,2,3]) == 2`, `average([0]) == 0`, `average([-2,4]) == 1`, and `[]` raises `ValueError`. Each returned function passed. These checks are deliberately narrow and do not establish general code safety/correctness.

## Chosen next comparison and target

Alternate 10 matched pairs of the same English prompt: authenticated gateway directly from this PC versus full production frontend. Keep output 128, temperature 0.7, thinking off, reuse allowed, new conversations, and no overlap. Timing boundaries must be reported separately.
Reduce the same-browser full-frontend median first-content latency from this pilot baseline of 1044 ms to at most 750 ms (about 28%), while preserving successful replies and keeping engine ITL approximately 22.4 ms/token.
Keep the code-quality/output-budget follow-up separate: 128 is insufficient for consistently delivering the requested example. A future 256-token run can test that tradeoff; it was not mixed into this baseline.

## Provenance and limits

Frontend source: 7ee343752302a9298d4fa3865c220123d410fc3b, deployment status successful; timing fields observed in production.
Backend source: 0f1a7a8c6d3c3914054e713dd152a9d2f0f3bb0d; requested image: zihan000/qwen-inference@sha256:a2fba3f1485cfff5cde425114dca57e6f8925f798ecef7730cb996e34b5d377b; successful deployment workflow: [deployment workflow](https://github.com/alstomli/llm-inference-server/actions/runs/41476380882)
Serving alias qwen and context 40960 verified. Release source defaults to avyukth/Qwen3.8-27B-AWQ-INT4; live checkpoint/tokenizer revision and exact GPU hardware name were not exposed by available monitoring. Repository names RTX PRO 4500; available live VRAM capacity is 34207694848 bytes.
This is a small, sequential, short-prompt pilot from one client environment. It is not a reliable p95, concurrency test, long-context benchmark, cold-start study, or proof of a causal improvement. Durations overlap. No unsynchronized wall-clock subtraction or percentile subtraction was used.
No model restart, cache flush, application source change, or deployment occurred during the pilot. Output preference restored to prior 7680; nine diagnostic records remain in the browser. Original unrelated local Git modifications remain untouched.

## Evidence

Raw supporting evidence files listed below were removed during project cleanup; the report measurements and screenshot were retained.

- session-diagnostics.csv: original in-app session export, nine unique matching request IDs.
- pilot-summary.csv: original diagnostics annotated with case/repetition, paired-duration differences, and quality notes.
- requests.json: fixed prompts, rendered replies, code blocks, and copied diagnostic records, deliberately saved for quality review.
- metrics-before.txt / metrics-after.txt: authenticated model/relay snapshots, no bearer tokens saved.
- grafana-window.json: time series and full window URL; repeated query points may share the same scrape sample.
- analysis.json: calculated summaries, quality notes and configuration provenance.
- [Live screenshot](../../images-in-chat/responsiveness-pilot-2026-11-02.png): captured from the production frontend; kept in the git-ignored `images-in-chat/` folder, not committed.

[Matching Grafana time window](https://grafana-production-5c5e.up.railway.app/d/inference-baseline?from=1793636197513&to=1793636405339)

## Technical references

- [vLLM v0.32 prefix reuse and hybrid align-mode boundaries](https://docs.vllm.ai/en/v0.32.0/features/automatic_prefix_caching/)
- [KV cache compute/memory tradeoff](https://huggingface.co/docs/transformers/main/en/cache_explanation)
