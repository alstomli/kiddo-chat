# Acceptance

Run this from your workstation against the 4-bit serving Pod before it takes user traffic. It sends known-answer request waves through the public gateway (`:8001`) and checks the engine, gateway and resources through the RunPod exec API. It never changes the Pod's configuration.

It replaces the one-off `.tools/batch8-rollout-20261114` harness. The live-Pod lease, watchdog, snapshot and rollback parts were dropped: a Pod is accepted while it is idle, before it takes traffic.

## Prerequisites

- `RUNPOD_API_KEY` in `inference/.env`. Unlike the deploy script, the acceptance harness reads only that file, not the process environment.
- The gateway token in `inference/.secrets/4bit-chat-token`, or pass `--token-file`.
- `aiohttp`, which is imported by `scripts/benchmark-capacity.py` (the harness uses its SSE parser and percentile helper).

## Run

```powershell
python scripts/acceptance/acceptance.py --pod <POD_ID> --concurrency 4 all
```

`all` runs these steps in order:
- builds a tokenizer-exact prompt corpus on the Pod, with no inference
- records a baseline status
- runs the waves `short`, `medium` (with queued and active cancellation probes), `mixed`, `nearcontext` and `tool`
- writes `acceptance.json`

Results go to `acceptance-results/4bit-<UTC>/`, which is git-ignored. To rerun a single wave against an existing corpus, pass the same `--run-dir`.

| Check | Expected |
|---|---|
| Served alias | `qwen-4bit` |
| Mixed wave | base text rows, then vision rows (one in four, at least one) |
| KV cache dtype | `--kv-cache-dtype fp8` |
| RAM / shm headroom | 8 / 4 GiB |

To pick `--concurrency`, start low and raise it. The highest value whose `nearcontext` wave passes at the full `--context` is the Pod's concurrency.

## Test

```powershell
python scripts/acceptance/test_acceptance.py
```
