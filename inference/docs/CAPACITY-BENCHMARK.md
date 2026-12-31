# Private vLLM continuous-batching benchmark

`scripts/benchmark-capacity.py` measures the private base-text engine on the
inference host. It bypasses the authenticated gateway. Its results do not change
or describe website admission quotas, per-account limits, image input, tools,
or public network performance.

Install `aiohttp` for the runner and tests. The CLI also needs the deployment's
existing `transformers` and tokenizer files; it never downloads model files.

```sh
python3 scripts/benchmark-capacity.py --mode continuous \
  --name medium-c8 --workload medium --concurrency 8 \
  --duration 120 --wall-seconds 300 --request-deadline 180 \
  --max-requests 1024 --corpus-size 1024 --seed 12345 \
  --max-num-seqs 256 --max-num-batched-tokens 8192 \
  --runtime-fingerprint YOUR_VERIFIED_RUNTIME_HASH \
  --output benchmark-results/capacity
python3 scripts/benchmark-capacity.py --analyze --output benchmark-results/capacity
python3 -m unittest discover -s scripts -p test_benchmark_capacity.py -v
```

Only credential-free HTTP loopback origins are accepted. The optional upstream
API key is read from `VLLM_API_KEY`; it is never written to artifacts. Run names
are unique and existing request/sample files are never overwritten. Raw results
belong under the already ignored `benchmark-results/` directory. Artifacts
contain numerical measurements and configuration, without prompts or responses.

The default continuous mode immediately replaces each completed request up to
the selected concurrency. `--arrival-rate` switches to seeded Poisson arrivals:
scheduling continues independently of completion, a separate bounded client
backlog holds excess work, and overflow becomes an explicit `client_drop` outcome.
The hard submitted-request maximum is 1024, including requests waiting inside
vLLM. Client backlog is separately limited to 1024. This does not measure an
unbounded server queue or authorize raising production gateway limits.

The short, medium, and long workloads use exactly 512/128, 2048/256, and
8192/512 input/output tokens. Mixed workload selection uses weights 50/35/15.
Synthetic text is seeded and tokenized before timing, with the installed chat
template and thinking disabled. The exact generation suffix is retained. Unique
early user prefixes and unique session/scenario/request `cache_salt` values
isolate cross-request reuse. This uses the supported production completions
schema; cache-reset routes are development-mode-only in vLLM 0.32. The runner
sends token IDs to `/v1/completions` so input
length is exact. Forced-length mode sets `ignore_eos` and `min_tokens`; the usage
frame must confirm exact input/output counts. `--natural-stop` is a separate
validation mode, not evidence about forced-length throughput.

TTFT and end-to-end latency begin at scheduled arrival, including client queue
wait. Engine submission time is recorded separately. Each request has a true
wall deadline of at most 180 seconds from scheduled arrival. Stage deadlines
cancel remaining work and preserve partial reports. Every scheduled request
must have an outcome. HTTP errors, malformed/truncated SSE, missing usage,
token-count mismatches, drops, deadlines, and cancellations cannot count as
success. After at least 20 outcomes, over 5% failures stop the scenario.
Latency quantiles use successful requests; every failure remains in the success
denominator.

Output throughput uses successful output tokens divided by total scenario time,
including final drain; arrival-window throughput is also reported. Streaming
usage counts tokens, not chunks. Average time per output token is the observed
first-to-last content-chunk interval divided by usage output tokens minus one;
it is approximate because chunks can contain multiple tokens. Chunk-gap
percentiles are separate measurements. Periodic samples capture engine running
and waiting counts, KV occupancy, preemptions, GPU utilization/VRAM, host CPU,
and client backlog. GPU power/clocks/throttling need separate runtime evidence.

Analysis groups by runtime fingerprint, sequence ceiling, and batched-token
budget. It excludes warmups, natural-stop validation, staggered pairs, sustained
open-loop runs, and tuning comparisons from homogeneous capacity estimates.
The knee is the smallest tested concurrency within 5% of the best successful
output throughput in that group. Chat capacity requires both short and medium
at the same concurrency and exact settings, each with at least 100 outcomes,
success at least 99%, p95 TTFT at most 5 s, and approximate p95 TPOT at most 100 ms.
Smaller samples are provisional. A largest passing value is a tested lower bound
unless a failing boundary was observed.

`--engine hyperflare` targets a Hyperflare server instead of vLLM: it leaves out
`min_tokens`, which Hyperflare does not have (`ignore_eos` with `max_tokens`
already fixes the length), and samples `flare_` metrics. Everything else,
including exact token accounting, is the same.

`--workload multiturn --scenario-kind multiturn` runs closed-loop conversations
of `--turns` turns (default 6). Each turn re-sends the whole conversation, about
1,024 tokens for the first user message and 256 for later ones, and forces 128
output tokens. Assistant turns in the history are stand-in text, so reuse covers
the previous prompt only. Turns of one conversation share a `cache_salt`;
conversations do not. `--corpus-size` is then the number of conversations. The
summary adds TTFT and shared-prefix length per turn.

Every summary also reports two limit lines, each needing success of at least
99%: line A is p95 TTFT at most 5 s and approximate p95 TPOT at most 100 ms;
line B is 10 s and 200 ms. Unlike the chat capacity rule they do not require 100
outcomes. Analysis reports the highest passing concurrency per line. Summaries
break TTFT, TPOT and the largest chunk gap down by workload, which shows what a
long prompt in a mixed run does to the other streams.

## Real-text workloads for speculative decoding

Speculative decoding is only faster when the next tokens can be guessed. Random
words and forced length cannot show that, so three more workloads send ordinary
English and let the reply end by itself: `chat` (explain a topic), `code` (write
a small function) and `summary` (shorten about 800 words of notes). The text is
in `scripts/benchmark_real_text.py`, written for this benchmark; copy that file
next to the runner. Each reply is capped at 512 tokens.

```sh
python3 scripts/benchmark-capacity.py --name chat-c4-spec \
  --workload chat --natural-stop --scenario-kind speculation \
  --temperature 0.7 --top-p 0.95 --top-k 20 --concurrency 4 \
  --duration 120 --wall-seconds 300 --output benchmark-results/speculation
```

These workloads need `--natural-stop` and run closed-loop only. `--temperature`
(default 0), `--top-p` and `--top-k` apply to every workload; the last two are
sent only when set, so both inference engines can be given the same sampling.
Prompts are picked with the seed and can repeat within a run, so the per-request
`cache_salt` alone keeps one request from reusing another's prefix.

Reply lengths differ between runs, so compare speed per request, not requests
per second. The summary adds:

- `decode_tokens_s`: each request's output tokens per second after its first
  chunk (p5, p50, p95). This is what one user sees.
- `completion_tokens` and `finish_reasons`: how long replies were and how many
  hit the cap.
- `speculation`: draft tokens offered, draft tokens kept and their ratio. It
  comes from each request's `timings` when the inference engine sends them
  (Hyperflare), otherwise from the change in vLLM's `spec_decode` counters over
  the run. It is `null` when neither reported anything.
- `speculation_counters`: the change in every engine counter whose name
  mentions speculation, kept so nothing depends on guessing a counter's name.

The two limit lines are reported for these workloads as well. Run each
inference engine with speculation on and off on the same workload, seed and
sampling, and compare `decode_tokens_s` between the two.

Before any exclusive live test, capture exact original configuration privately,
verify an independent external restoration watchdog, and reserve recovery time.
The deployment launcher supervises vLLM: killing its model child stops all
services. Any temporary alternate supervisor must own and stop load generation
before engine restoration, preserve image/model/volume/environment, provide
ordinary ingress isolation, and enforce an absolute self-expiring lease.
Restore only fields actually changed, verify complete configuration equality,
then verify original runtime settings, health, metrics, streams,
gateway quotas, and absence of benchmark processes or queued requests.
