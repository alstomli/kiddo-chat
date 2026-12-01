# Production LLM Inference: Kiddo Chat + vLLM

**Goal:** Diagnose a customer's "my model is slow" report, show where the delay comes from, and recommend a measurable fix. Use Kiddo Chat as the lab. You've already tried batching, CPU weight and KV offloading, and CUDA Graph versus eager mode; this roadmap is about choosing and validating a change for a real workload.

**Start here (60 minutes):** Open the [November 2 responsiveness pilot report](https://github.com/alstomli/kiddo-chat/blob/977687cbc3f92d6b3afdffe1fa82ec24f58f21cf/docs/reports/2026-11-02-responsiveness-pilot.md) (removed from the repository, kept at that commit), the [worksheet](../chat/docs/responsiveness-pilot.md) for new measurements, and the existing `inference/scripts/benchmark-chat.py` and `benchmark-capacity.py`. Pick one slow-start incident. Draw the request path, label what the old artifacts can measure, and list the missing evidence. Start with saved data or local test fixtures. This plan does not authorize paid GPU runs or production changes.

## Stage 1: Follow one request (1 session)

- Trace one streaming request: client send → Go gateway admission and dispatch → vLLM scheduler and queue → prefill → first token → decode → gateway forwarding → client receive and render.
- Follow the request in Kiddo Chat and then in the source for your installed vLLM release. Find where waiting requests become running, where the scheduler budgets tokens and KV blocks, and where prefill/decode timing is recorded.
- Make a small table of milestones, units, measurement boundaries, and evidence sources. Correlate requests by ID where possible; use durations within each process, not timestamps from unsynchronized machines. Keep client first content, first render, and engine first token distinct. Streaming chunks may contain multiple tokens.
- **Done when:** You can explain the path in two minutes and point to actual evidence for at least one client, gateway, and engine boundary. Mark any missing stage as unmeasured.

## Stage 2: Diagnose slow first tokens under load (2 sessions)

- Start with the earlier observation that TTFT rose while ITL stayed relatively steady. Treat queueing as a hypothesis. Compare baseline concurrency 1 against 2, 4, and 8 where the local setup allows; stop at admission or resource limits. Use an authorized private test route to isolate vLLM first, then compare through the gateway. Never expose the engine to do this.
- Hold model revision, GPU, vLLM release/config, prompt set, sampling, output budget and prefix-cache/warm-up policy fixed. Record actual input/output lengths, offered load and failures. Capture client TTFT/ITL, engine queue and prefill durations, running/waiting requests, and output tokens/sec over matching windows. Report p50/p95 and sample counts; with a tiny pilot, show raw observations. Repeat the most informative comparisons. Do not subtract percentiles from independent distributions.
- Reason from the evidence: growing queue time with stable prefill supports a queueing diagnosis; growing prefill time or excess gateway-to-client delay changes the next check. If all you have is end-to-end TTFT, leave the cause unknown.
- **Done when:** Produce one page on one incident: symptom, setup, changed variable, before/after table, strongest explanation and competing explanation, uncertainty, next check, and a two-sentence customer update. Finish this before building the helper.

## Stage 3: Diagnose uneven streaming with long prompts (2 sessions)

- Compare short-only traffic with a fixed mix of short and long prompts under the same offered load and output budget. Keep the short-stream cohort comparable and report its numbers separately. Compare per-token ITL where available; otherwise label the measurement as chunk gaps. Also record p50/p95 TTFT, KV occupancy, preemptions, queue/prefill time, throughput, and failures.
- Read how the installed scheduler shares its token budget between prefill and decode. Test one supported local change, such as the batched-token budget, only after finding a repeatable baseline. Watch for lower ITL at the cost of higher TTFT or lower throughput. High KV occupancy alone does not establish memory pressure; look for corroborating preemptions or other signals.
- **Done when:** Reproduce or rule out stutter in the short-stream cohort, state the tradeoff of one change, and describe when you would roll back. If the workload does not reproduce the issue, write down what it did show.

## Stage 4: Build a read-only support diagnostic (2 sessions)

- Write a small Python CLI that takes a redacted benchmark JSON/CSV export and a matching vLLM metrics snapshot. Start with saved data. It should print: symptom and time window, observed evidence with sources, plausible causes, missing evidence, and the next check. Return **insufficient evidence** if sources disagree or the time windows do not overlap.
- Test offline fixtures for queue-bound, prefill-bound, and missing or conflicting data. Exclude credentials, prompts, and customer identifiers. The tool must not restart, retry, resize, or otherwise change an endpoint.
- **Done when:** A teammate can run the CLI on one redacted incident bundle and reproduce the same triage summary. Rehearse a five-minute interview walkthrough: what the customer reported, how you distinguished hypotheses, what you changed or would change, and how you would know it helped.

## References

- [vLLM metrics](https://docs.vllm.ai/en/latest/design/metrics/)
- [vLLM optimization and tuning](https://docs.vllm.ai/en/latest/configuration/optimization/)

Match the documentation to the installed version and inspect the actual metric export before writing queries. Keep historical observations separate from new measurements.
