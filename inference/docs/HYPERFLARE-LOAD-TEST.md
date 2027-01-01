# Hyperflare and vLLM load test without speculation

This page records one load test of two inference engines, vLLM 0.32.0 and
Hyperflare 0.8.0, on the same NVFP4 weights of Qwen3.8-27B and the same GPU. It
ran on 2026-12-30 on the trial Pod described in the
[trial setup](HYPERFLARE-TRIAL.md). It changes nothing about the `4bit` profile.

Every scenario ran once, so there is no measure of run-to-run variation. Read
differences of a few percent as "about the same".

## Outcome

- **Per request, Hyperflare is faster.** With one user it decoded at 41 tokens
  per second against vLLM's 37, and its total throughput was 5 to 19% higher at
  every concurrency both engines ran.
- **In concurrency, vLLM goes further on this GPU.** Hyperflare's core only fits
  at a ceiling of 14 simultaneous requests. vLLM kept gaining throughput up to
  32.
- **Limit lines.** Line A is reached at 16 users on vLLM and 14 on Hyperflare.
  Line B is reached at 24 on vLLM and 14 on Hyperflare. Hyperflare's 14 is its
  ceiling, not the point where it slowed down; 16 and 18 were not tested.
- **Time to first token (TTFT) behaves differently.** Under steady load of
  2,048-token prompts, Hyperflare's median TTFT at 14 users was about 3 s.
  vLLM's at 16 users was about 0.85 s.
- **Multi-turn chat favours Hyperflare.** At 14 users it produced 33% more
  tokens per second, and every turn after the first started in about 0.5 s.
- **Long prompts are handled in opposite ways.** Hyperflare makes the long
  prompt wait (p95 TTFT 9.9 to 16.8 s) and keeps other streams smooth. vLLM
  starts the long prompt sooner (about 4 s) and other streams pause for up to
  1 s.
- **No request failed** on either engine in any scenario, and neither slowed
  down or grew in memory over a 12-minute run.

## Settings

Both: NVFP4 weights (`nvidia/Qwen3.8-27B-NVFP4` at `482ca0f`), speculation off,
FP8 KV cache, KV offload off, text only, thinking off, loopback only, no chat
gateway. GPU: one RTX PRO 4500 Blackwell (32,623 MiB).

| | vLLM 0.32.0 | Hyperflare 0.8.0 |
|---|---|---|
| Concurrency ceiling | `MAX_NUM_SEQS=32` | `--max-concurrency 14` (the core's export ceiling) |
| Launcher | `start-server.sh` from `main`, staging step skipped | `flare run` on the `--no-mtp` core |
| Other | `CUDA_DECODE_GRAPHS=true` (captures at 1, 2, 4, 8, 16, 32), context limit 102,400, prefix caching on | `--kv-cache-extend off --prefix-cache-memory 0` |
| Ready after start | 3 min 50 s | 23 s |
| KV cache | 166,400 tokens | 266,240 tokens |
| GPU memory during runs | 28.2 to 28.7 GiB | 31.8 to 32.0 GiB |

vLLM's decode graphs are captured at fixed batch sizes, so 6 users run on the
graph for 8, and 12 or 14 users on the graph for 16.

Hyperflare allocates the same 266,240-token KV cache with the extension at its
default and with it off, and its log reports 0.0 GiB on the host. The whole KV
cache was on the GPU in both cases.

## Method

The load came from `scripts/benchmark-capacity.py`
([description](CAPACITY-BENCHMARK.md)), run inside the Pod against
`127.0.0.1:8000`. It sends token-ID prompts to `/v1/completions`, forces the
output length, and checks the token counts each engine reports. Hyperflare
accepted the same requests as vLLM except `min_tokens`, which the runner's
`--engine hyperflare` switch leaves out.

Load is closed-loop: each simulated user sends the next request as soon as the
last one finishes. All users start at the same moment.

| Scenario | Load |
|---|---|
| Ladder | Short (512 tokens in, 128 out) and medium (2,048 in, 256 out), 2 minutes per level |
| Multi-turn | Conversations of 6 turns; each turn re-sends the whole conversation and asks for 128 tokens |
| Long prompt | Mix of 50% short, 35% medium and 15% long (8,192 in, 512 out), 3 minutes |
| Sustained | Medium workload for 12 minutes at the Line A result |

Limit lines, both also needing at least 99% of requests to succeed:

- **Line A:** p95 TTFT at most 5 s and p95 time per output token (TPOT) at most 100 ms.
- **Line B:** p95 TTFT at most 10 s and p95 TPOT at most 200 ms.

TPOT is the time between the first and last streamed chunk divided by the
output tokens after the first. It is approximate because a chunk can carry
several tokens.

## Ladder

Throughput is all users' output tokens per second.

### Short workload

| Users | vLLM tokens/s | Hyperflare tokens/s | vLLM p95 TTFT | Hyperflare p95 TTFT | vLLM p95 TPOT | Hyperflare p95 TPOT |
|---|---|---|---|---|---|---|
| 1 | 35 | 40 | 0.24 s | 0.09 s | 27 ms | 25 ms |
| 2 | 64 | 76 | 0.43 s | 0.17 s | 29 ms | 26 ms |
| 4 | 122 | 141 | 0.49 s | 0.34 s | 30 ms | 28 ms |
| 6 | 180 | 195 | 0.62 s | 0.56 s | 30 ms | 30 ms |
| 8 | 223 | 243 | 0.70 s | 0.64 s | 33 ms | 32 ms |
| 12 | 298 | 315 | 0.79 s | 0.72 s | 37 ms | 36 ms |
| 14 | 325 | 351 | 0.86 s | 0.81 s | 39 ms | 38 ms |
| 16 | 351 | not run | 0.86 s | | 41 ms | |
| 20 | not run | 358 | | 4.45 s | | 38 ms |
| 24 | 445 | not run | 0.87 s | | 50 ms | |
| 32 | 477 | not run | 5.52 s | | 56 ms | |

Every level passes both lines except vLLM at 32, which passes only Line B. Its
median TTFT at 32 was 0.88 s; a slow tail pushed the p95 over 5 s.

### Medium workload

| Users | vLLM tokens/s | Hyperflare tokens/s | vLLM p95 TTFT | Hyperflare p95 TTFT | vLLM p95 TPOT | Hyperflare p95 TPOT |
|---|---|---|---|---|---|---|
| 1 | 35 | 39 | 0.43 s | 0.30 s | 27 ms | 25 ms |
| 2 | 63 | 72 | 0.81 s | 0.65 s | 29 ms | 27 ms |
| 4 | 113 | 124 | 1.03 s | 1.10 s | 33 ms | 30 ms |
| 6 | 158 | 167 | 1.12 s | 1.63 s | 36 ms | 33 ms |
| 8 | 192 | 205 | 1.53 s | 2.04 s | 39 ms | 36 ms |
| 12 | 243 | 263 | 2.72 s | 3.17 s | 47 ms | 43 ms |
| 14 | 264 | 281 | 3.42 s | 3.59 s | 50 ms | 46 ms |
| 16 | 277 | not run | 3.95 s | | 54 ms | |
| 20 | not run | 286 | | 11.49 s | | 46 ms |
| 24 | 306 | not run | 9.33 s | | 68 ms | |
| 32 | 312 | not run | 18.37 s | | 68 ms | |

vLLM passes both lines up to 16, only Line B at 24, and neither at 32.
Hyperflare passes both lines up to 14 and neither at 20.

Above its ceiling Hyperflare queues requests; it refused none. Throughput stays
flat (281 at 14, 286 at 20) and the wait appears as TTFT.

On both engines it is TTFT, not streaming speed, that breaks the lines. The
slowest p95 TPOT in the whole test was 68 ms, about 15 tokens per second per
user.

### Median TTFT tells a different story from p95

| Medium workload | vLLM p50 TTFT | Hyperflare p50 TTFT |
|---|---|---|
| 4 users | 0.82 s | 0.87 s |
| 8 users | 0.83 s | 1.63 s |
| 14 users | 0.84 s | 2.95 s |
| 16 users | 0.85 s | not run |

vLLM's median stays near 0.85 s while its p95 climbs. Its p95 in the 2-minute
runs is inflated by the simultaneous start: in the 12-minute run at 16 users
the p95 was 1.88 s in the first 4 minutes and 0.86 s afterwards. So vLLM's
limit-line results here are probably conservative.

Hyperflare's median itself climbs with concurrency, and its 12-minute run shows
the same TTFT as its 2-minute run. Its roughly 3 s wait for a 2,048-token prompt
at 14 users is steady behaviour, not a start-up effect.

## Multi-turn conversations

The first user message is about 1,060 tokens and each later turn adds about 400.
By turn 6 the prompt is about 3,060 tokens, of which about 2,660 repeat the
previous turn's prompt. The assistant turns in the history are stand-in text,
not the engine's own output, so each engine can reuse the previous prompt but
not what it generated.

| Users | vLLM tokens/s | Hyperflare tokens/s | vLLM p95 TTFT | Hyperflare p95 TTFT | vLLM p95 TPOT | Hyperflare p95 TPOT |
|---|---|---|---|---|---|---|
| 4 | 110 | 136 | 1.23 s | 0.79 s | 33 ms | 28 ms |
| 8 | 183 | 232 | 1.37 s | 1.51 s | 42 ms | 33 ms |
| 14 | 245 | 326 | 1.38 s | 1.84 s | 59 ms | 43 ms |

All six runs pass both lines.

Median TTFT by turn at 14 users:

| Turn | 1 | 2 | 3 | 4 | 5 | 6 |
|---|---|---|---|---|---|---|
| vLLM | 0.61 s | 0.76 s | 1.37 s | 0.54 s | 0.82 s | 0.80 s |
| Hyperflare | 1.52 s | 0.53 s | 0.53 s | 0.51 s | 0.51 s | 0.51 s |

Hyperflare is slower on the first turn, where nothing can be reused, and then
flat at about 0.5 s. vLLM is faster on the first turn and uneven afterwards. Its
third turn was the slowest at all three concurrency levels (1.06 s, 1.30 s and
1.37 s); the cause was not investigated.

## A long prompt arriving while others stream

"Largest pause" is the longest gap between two streamed chunks within one
request.

| 14 users, by request size | vLLM p95 TTFT | Hyperflare p95 TTFT | vLLM largest pause (p95 / worst) | Hyperflare largest pause (p95 / worst) |
|---|---|---|---|---|
| Short | 2.93 s | 0.71 s | 0.35 s / 0.36 s | 0.35 s / 0.53 s |
| Medium | 2.91 s | 2.12 s | 0.67 s / 0.94 s | 0.35 s / 0.61 s |
| Long | 4.04 s | 16.77 s | 0.97 s / 1.01 s | 0.35 s / 0.35 s |

| 8 users, by request size | vLLM p95 TTFT | Hyperflare p95 TTFT | vLLM largest pause (p95 / worst) | Hyperflare largest pause (p95 / worst) |
|---|---|---|---|---|
| Short | 1.96 s | 0.47 s | 0.33 s / 0.35 s | 0.27 s / 0.36 s |
| Medium | 2.10 s | 1.58 s | 0.35 s / 0.54 s | 0.27 s / 0.45 s |
| Long | 3.70 s | 9.91 s | 0.88 s / 1.01 s | 0.34 s / 0.34 s |

Total throughput was the same on both (174 and 173 tokens per second at 8
users, 236 and 233 at 14).

Hyperflare reads a long prompt in 2,048-token pieces between decode steps. The
person who sent the long prompt waits, and everyone else barely notices. vLLM
gets the long prompt started within about 4 s, and other streams pause for up
to 1 s while it does.

Taken as one run, Hyperflare's mix fails Line A at 8 users and both lines at 14,
only because of the long prompts' TTFT. vLLM's mix passes both lines at both
levels.

## Sustained run

| | vLLM, 16 users | Hyperflare, 14 users |
|---|---|---|
| Requests | 800, none failed | 804, none failed |
| Tokens/s | 282 | 284 |
| Tokens/s by 4-minute window | 273, 278, 285 | 281, 281, 282 |
| p95 TTFT by 4-minute window | 1.88 s, 0.86 s, 0.86 s | 3.64 s, 3.51 s, 3.52 s |
| p95 TPOT | 54 ms | 46 ms |
| GPU memory | 28.4 to 28.7 GiB | 31.8 to 32.0 GiB |

Both held their speed and their memory for the whole run.

## Limits of this test

- **One run per scenario.** No repeats, so no error bars.
- **Small samples at low concurrency.** Ladder levels below 4 users on short and
  below 12 on medium finished fewer than 100 requests in 2 minutes.
- **Hyperflare between 14 and 20 users was not tested.** Its Line A and Line B
  results are "at least 14, less than 20" for the medium workload.
- **Hyperflare's ceiling of 14 belongs to this core on this GPU.** The export
  flags that set it (context of 262,144 tokens, one image slot) were not varied.
  A core exported with a smaller context might fit a higher ceiling.
- **vLLM logged that it has no tuned configuration for its NVFP4 kernel on this
  GPU** and fell back to a default (see the trial setup page). Its numbers may
  be below what it can reach.
- **Closed-loop load with a simultaneous start** is harsher on TTFT than real
  arrivals. Random arrivals were not tested.
- **Synthetic prompts of random words**, with forced output length. Nothing
  here says anything about answer quality.
- **Not tested:** image requests, conversations near the context limit, the
  chat gateway in front of either engine, and speculation (DFlash2 on Hyperflare,
  MTP on vLLM). Speculation was tested later: see the
  [speculative decoding test](HYPERFLARE-SPECULATION-TEST.md).
- **Production differs from this vLLM setup** at least in `MAX_NUM_SEQS` (6
  there) and in using the 4-bit base. Whether production sets
  `CUDA_DECODE_GRAPHS` was not checked.

## Where the results are

On the trial network volume (`640y1fo66h`), under `/workspace/bench/`:

| Path | What |
|---|---|
| `results/vllm/`, `results/hyperflare/` | Per-run summaries, per-request rows and one-second metric samples. No prompts or outputs. |
| `results/report-2026-12-30.txt` | The figures on this page, extracted from the summaries by `report.py` |
| `suite.sh`, `go-vllm.sh`, `go-flare.sh` | The exact runner invocations |
| `run-vllm.sh`, `start-server-main-nvfp4.sh` | How vLLM was started |
| `/workspace/logs/bench-*.log` | Server and suite logs |

Hyperflare was started with
`/workspace/hyperflare/serve.sh --kv-cache-extend off --prefix-cache-memory 0`.
