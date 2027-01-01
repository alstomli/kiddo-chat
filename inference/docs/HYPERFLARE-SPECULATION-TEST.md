# Hyperflare and vLLM speculative decoding test

This page records one test of speculative decoding on two inference engines,
Hyperflare 0.8.0 with the DFlash2 draft model and vLLM 0.32.0 with the MTP head,
on the same NVFP4 weights of Qwen3.8-27B and the same GPU model. It ran on
2027-01-01 on the trial Pod described in the [trial setup](HYPERFLARE-TRIAL.md)
and follows the [load test without speculation](HYPERFLARE-LOAD-TEST.md). It
changes nothing about the `4bit` profile.

Every scenario ran once for 2 minutes, so there is no measure of run-to-run
variation. Read differences of a few percent as "about the same".

## Outcome

- **Both engines speculate on these weights.** vLLM 0.32.0 loaded the MTP head
  with 1, 2 and 3 draft tokens; no upgrade was needed. No request failed on
  either engine in any scenario.
- **Hyperflare with DFlash2 gains more per request.** With one user it went
  from 40 tokens per second to 102 on chat prompts (2.5 times) and to 190 on
  code prompts (4.7 times).
- **vLLM with MTP gains less per request.** With one user and 1 draft token it
  went from 35 tokens per second to 57 on chat (1.6 times). With 3 draft tokens
  it reached 72 on chat (2.1 times) and 94 on code (2.6 times).
- **At the same number of users, Hyperflare with DFlash2 is ahead.** At 1 and 4
  users it produced 1.3 to 1.4 times vLLM's best MTP setting on chat and summary
  prompts, and about 2 times on code prompts.
- **DFlash2 costs Hyperflare most of its concurrency on this GPU.** The draft
  model adds 3.6 GiB, and the highest concurrency ceiling that fits is 4, against
  14 without it.
- **vLLM keeps its concurrency with 1 draft token only.** At 14 users with 1
  draft token it produced 439 to 502 tokens per second, more than Hyperflare's
  300 to 338 at its ceiling of 4 on chat and summary prompts. With 2 or 3 draft
  tokens vLLM fell off by 8 users.
- **Preparing the Hyperflare core was the hard part.** Its export failed with
  kernel tuning on, and took 1 hour 55 minutes with tuning off.

## Settings

Both: NVFP4 weights (`nvidia/Qwen3.8-27B-NVFP4` at `482ca0f`), FP8 KV cache,
text only, thinking off, loopback only, no chat gateway. GPU: one RTX PRO 4500
Blackwell (32,623 MiB). Pod `kbhzn1uzt04q2c`, volume `640y1fo66h`.

| | Hyperflare 0.8.0 | vLLM 0.32.0 |
|---|---|---|
| Speculation method | DFlash2: a separate draft model, `incoai/Qwen3.8-27B-DFlash2`, 7 draft tokens (the default) | MTP: the head stored in the NVFP4 weights, `--speculative-config '{"method":"mtp","num_speculative_tokens":N}'` with N of 1, 2 and 3 |
| With speculation | Core exported at ceiling 4, text only, kernel tuning off | Same launcher and settings as without |
| Without speculation | The core from the earlier load test (ceiling 14, image input, kernels tuned), started with `--max-concurrency 4` | `MAX_NUM_SEQS=32`, `CUDA_DECODE_GRAPHS=true` (captures at 1, 2, 4, 8, 16, 32) |
| Ready after start | 25 s | about 4 min |
| KV cache | With DFlash2: 262,144 tokens, of which 32,768 in host memory. Without: not recorded | 166,400 tokens without MTP; 127,308, 121,263 and 116,658 with 1, 2 and 3 draft tokens |

Hyperflare ran with its defaults for KV cache extension and prefix cache. The
earlier load test turned both off.

## Method

The load came from `scripts/benchmark-capacity.py` in its real-text mode
([description](CAPACITY-BENCHMARK.md#real-text-workloads-for-speculative-decoding)),
run inside the Pod against `127.0.0.1:8000`. Speculation depends on how
predictable the text is, so the prompts are real requests rendered through the
chat template, and the model stops by itself or at 512 output tokens.

| Workload | Prompts | Typical output |
|---|---|---|
| Chat | Open questions on 40 topics | Hit the 512-token cap in about two thirds of requests |
| Code | Requests for a small program, 30 tasks | About 250 tokens |
| Summary | Summarise 10 paragraphs of supplied text | About 280 tokens |

Sampling is the chat gateway's: temperature 0.7, no `top_p` or `top_k`. Load is
closed-loop: each simulated user sends the next request as soon as the last one
finishes.

Throughput is all users' output tokens per second. "Drafts accepted" is accepted
draft tokens divided by drafted tokens, from each request's `timings` on
Hyperflare and from the `vllm:spec_decode_*` counters on vLLM.

## Hyperflare: DFlash2 against no speculation

| Workload | Users | No speculation | DFlash2 | Gain | Drafts accepted |
|---|---|---|---|---|---|
| Chat | 1 | 40.5 | 101.9 | 2.5× | 33% |
| Chat | 2 | 75.7 | 184.4 | 2.4× | 33% |
| Chat | 4 | 147.2 | 337.9 | 2.3× | 33% |
| Code | 1 | 40.3 | 190.3 | 4.7× | 78% |
| Code | 2 | 77.4 | 335.9 | 4.3× | 77% |
| Code | 4 | 145.4 | 593.2 | 4.1× | 76% |
| Summary | 1 | 39.7 | 99.3 | 2.5× | 35% |
| Summary | 2 | 74.9 | 175.8 | 2.3× | 35% |
| Summary | 4 | 133.4 | 300.1 | 2.2× | 35% |

TTFT did not change with speculation: p95 was 0.04 to 0.46 s in both columns.

The two columns come from different cores (see Settings). The DFlash2 core's
kernels were not tuned, so its figures may be lower than the engine can reach.

## vLLM: MTP against no speculation

Tokens per second. 2 and 3 draft tokens were run at 1, 4, 8 and 14 users.

| Workload | Users | No speculation | 1 draft | 2 drafts | 3 drafts |
|---|---|---|---|---|---|
| Chat | 1 | 34.8 | 56.8 | 67.3 | 72.4 |
| Chat | 2 | 64.7 | 107.3 | not run | not run |
| Chat | 4 | 121.7 | 205.8 | 216.7 | 251.7 |
| Chat | 8 | 240.6 | 350.1 | 126.7 | 342.7 |
| Chat | 14 | 371.8 | 502.3 | 137.1 | 345.2 |
| Code | 1 | 36.0 | 60.4 | 79.5 | 93.9 |
| Code | 2 | 64.5 | 112.2 | not run | not run |
| Code | 4 | 122.0 | 213.0 | 246.8 | 304.3 |
| Code | 8 | 224.6 | 361.4 | 149.3 | 411.2 |
| Code | 14 | 341.9 | 479.2 | 153.8 | 408.7 |
| Summary | 1 | 36.1 | 55.8 | 65.9 | 69.5 |
| Summary | 2 | 66.7 | 105.6 | not run | not run |
| Summary | 4 | 122.9 | 196.9 | 213.4 | 240.0 |
| Summary | 8 | 227.3 | 328.0 | 119.6 | 317.3 |
| Summary | 14 | 335.9 | 438.6 | 139.6 | 322.3 |

Drafts accepted, about the same at every number of users:

| Workload | 1 draft | 2 drafts | 3 drafts |
|---|---|---|---|
| Chat | 78% | 65% | 54% |
| Code | 95% | 90% | 86% |
| Summary | 79% | 66% | 55% |

- **1 draft token** gains 1.5 to 1.7 times up to 4 users and 1.3 to 1.4 times
  at 14. It is the only setting that kept gaining up to 14 users.
- **3 draft tokens** is the fastest up to 4 users (1.9 to 2.6 times the
  no-speculation figure). From 8 users its throughput stops growing and
  requests wait: p95 TTFT was 2.6 to 5.5 s at 8 users and 7 to 14 s at 14.
- **2 draft tokens** is a little faster than 1 up to 4 users. At 8 and 14 users
  its throughput fell below the no-speculation figure, each stream decoded at 16
  to 20 tokens per second, and at 14 users p95 TTFT was 15 to 30 s.

The cause of the fall-off with 2 and 3 draft tokens was not found. vLLM logs at
start that it "set `max_num_scheduled_tokens` to 2048 based on the speculative
decoding settings", which it says may lower performance, and the KV cache
shrinks with each added draft token. Neither was tested as the cause.

p95 TTFT without speculation on the chat workload was 2.3 to 4.4 s against a
median of 0.2 to 0.4 s. The other workloads did not show this tail, and it was
not investigated.

## The two engines with speculation

Tokens per second at the same number of users. "vLLM best" is the fastest of the
MTP settings run at that level.

| Workload | Users | Hyperflare DFlash2 | vLLM best | Hyperflare / vLLM |
|---|---|---|---|---|
| Chat | 1 | 101.9 | 72.4 (3 drafts) | 1.4× |
| Chat | 4 | 337.9 | 251.7 (3 drafts) | 1.3× |
| Code | 1 | 190.3 | 93.9 (3 drafts) | 2.0× |
| Code | 4 | 593.2 | 304.3 (3 drafts) | 1.9× |
| Summary | 1 | 99.3 | 69.5 (3 drafts) | 1.4× |
| Summary | 4 | 300.1 | 240.0 (3 drafts) | 1.3× |

Hyperflare stops at 4 users with DFlash2 on this GPU. vLLM's highest throughput
was at 14 users with 1 draft token: 502 on chat, 479 on code and 439 on summary.
That is above Hyperflare's ceiling-4 figure on chat and summary and below it on
code. At 14 users each vLLM stream decodes at 36 to 40 tokens per second;
Hyperflare's streams at 4 users decode at 82 to 167.

The acceptance rates of the two engines are not comparable. Hyperflare drafts 7
tokens per step and vLLM 1 to 3, and later tokens in a draft are accepted less
often. Per verification step Hyperflare accepted about 2.3 draft tokens on chat
and 5.4 on code; vLLM with 3 draft tokens accepted about 1.6 and 2.6.

## Exporting the DFlash2 core

- **Ceiling.** The export tool refused ceilings 14, 12, 10, 8 and 6 for memory.
  Ceiling 4 with one image slot and `--prefill-chunk-size 2048` is the setting
  Hyperflare's Qwen3.8-27B recipe notes give for 32 GiB GPUs.
- **Kernel tuning fails.** With `--autotune-effort` at its default the export
  stops in "Prepare and tune kernels" with
  `ValueError: multi-candidate preparation requires a representative benchmark:
  speculative4x8p32.target.layers.0.gdn.fused_verify`. It happened on two Pods,
  at ceilings 4 and 2, with and without image input. With image input at ceiling
  4 the step fails earlier, for lack of free GPU memory to tune in.
- **With `--autotune-effort off` the export works.** Text only at ceiling 4: 71
  graphs, 6,902 s in all, of which 5,906 s compiling with one compile worker. An
  attempt with image input (75 graphs) was stopped by hand after 97 minutes of
  compiling and was probably close to finishing.
- **`--include-no-mtp` was not used**, so this core cannot serve without
  speculation. The no-speculation figures come from the earlier core.

The recipe notes list this setting as qualified on an RTX 5090. The trial GPU
is an RTX PRO 4500 Blackwell.

## Limits of this test

- **One run of 2 minutes per scenario.** One-user scenarios without speculation
  completed only 9 to 23 requests.
- **Hyperflare's two columns use different cores**, and the DFlash2 core is text
  only with untuned kernels.
- **DFlash2 was run only at its default of 7 draft tokens**, and vLLM's 2 and 3
  draft settings were not run at 2 users.
- **vLLM's DFlash proposer was not tried.** vLLM 0.32.0 ships one; whether it
  accepts this draft model is unknown.
- **Three small prompt sets, one sampling setting.** Acceptance depends on the
  text, so other traffic will give other gains. Answer quality was not assessed.
- **Not tested:** image requests, multi-turn conversations, long prompts, the
  chat gateway in front of either engine, and the 4-bit base that production
  serves.

## Where the results are

On the trial network volume (`640y1fo66h`):

| Path | What |
|---|---|
| `/workspace/bench/spec/results/` | Per-run summaries, per-request rows and one-second metric samples, in `hyperflare-base`, `hyperflare-spec`, `vllm-base`, `vllm-mtp1`, `vllm-mtp2` and `vllm-mtp3`. No prompts or outputs. |
| `/workspace/bench/spec/suite.sh`, `chain1.sh`, `chain2.sh`, `chain3.sh` | The exact runner invocations and their order |
| `/workspace/bench/spec/serve-flare.sh`, `run-vllm-mtp.sh`, `start-server-mtp.sh` | How each engine was started |
| `/workspace/hyperflare/cores/models/nvidia_2FQwen3.8-27B-NVFP4/gb203-tp1-202701010646` | The DFlash2 core |
| `/workspace/logs/export-spec*.log` | Every export attempt |
| `/workspace/logs/flare-spec.log`, `flare-base.log`, `vllm-base.log`, `vllm-mtp*.log` | Server logs |
