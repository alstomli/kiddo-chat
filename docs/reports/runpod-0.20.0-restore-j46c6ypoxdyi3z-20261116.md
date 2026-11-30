# Restore Qwen 0.20.0 — j46c6ypoxdyi3z

**Status: restoration completed; prompt-trace acceptance and final quality audit passed.** Known remaining limitation: base auto/web requests expose full prompt/response traces and usage, but their gateway-summary timing/token-fit fields remain unavailable in 0.20.0. Quality audit reviewed existing evidence only, with no additional tests or service changes.

The [earlier migration](runpod-migration-j46c6ypoxdyi3z-20261116.md) copied stopped source pod 66j3wfha6suokg's 0.18.0 image, which predates full prompt traces. The previously active backend had successfully deployed 0.20.0. The user explicitly approved restoring that existing image.

## Change and preservation

Restored immutable image: `zihan000/qwen-inference@sha256:bb75e6c055cffd9854d64c669560ebb6f0edfff11aa86c14fcf703cbdcd9099b`. Source `8d6e69a1fea56aa8a06a2f58f77567bc34240268`; [successful release](https://github.com/alstomli/llm-inference-server/actions/runs/43805951190), [prior successful deployment](https://github.com/alstomli/llm-inference-server/actions/runs/43806753495).

Exactly one PATCH sent **only `image`** at 19:18:49.499 UTC. Fresh authoritative before/after/final checks proved every non-image configuration field equal, including all **30 environment values**, disk 150 GB, ports and global volume `cmvzszznk000007jtg17399qp` at `/workspace`. No environment replacement, source/build/release/binding change, extra restart or rollback.

Dockerfile/vendor base, startup, KV configuration, model preparation, adapter validation, Jupyter and metrics-relay Git blobs are identical between 0.18 and 0.20. Existing model/rank-8 adapter and eight-sequence, 64 GiB KV, decode-graph, 40,960-token profile retained. GPU UUID unchanged. Native KV region 68,695,359,488 bytes; RAM 130.54 / 188.0 GB, OOM/limit events zero.

Fresh private rollback snapshot and 12,568,074-byte root archive retained; all 762 members readable and transfer hash verified. Existing bash/profile/authorized_keys bytes preserved exactly; temporary transfer files/folder removed. Prior 0.18 digest retained privately for recovery; no rollback used. Intended image still has no SSH listener; authenticated Jupyter works.

## Startup measurements

UTC on 2026-11-16; overlapping stages are not added.

| Stage | Measurement |
| --- | --- |
| Image PATCH | 19:18:49.499 |
| Container/checkpoint startup | By 19:19:08, approximately 19 seconds |
| Model load | Completed 19:26:39; reported 420.59 seconds, 51.14 GiB GPU memory |
| Multimodal warmup | 11.353 seconds; completed 19:19:43, overlaps weights |
| Memory-profile graph capture | 41 seconds; completed 19:27:51 |
| FlashInfer autotune | 22.22 seconds; 19:28:07.317–19:28:29.533 |
| Serving graph capture | 4 seconds; completed 19:28:40 |
| Profile/cache/warmup aggregate | 121.56 seconds; includes sub-stages above |
| Application startup complete | 19:28:53.213; **10m03.7s after PATCH** |

## Acceptance

| Check | Result |
| --- | --- |
| Readiness/auth | **passed** — base/adapter registry and original flags confirmed; valid auth 200; absent/invalid gateway+metrics auth 401, Jupyter 403; internal engine proxy 404 |
| Live protocol | **passed** — running binary contains `chat-trace` and `chat-trace-end`; existing server diagnostics enabled |
| Base auto/web request | **passed** — trace complete with Planning 1 + Final answer; expanded system/current-user prompts verified at both phases, response chunks/stop/usage visible (final usage 613 prompt / 4 output tokens) |
| Adapter request | **passed** — complete Chat trace; exact current-user prompt and `qwen-bf16`/adapter true verified; 89 prompt / 4 output tokens matched summary; summary timings/counts work |
| Native/gateway counters | **passed** — baseline 19:29:35 to final 19:34:25: successful stops **0 → 3**, matching two browser sends and three observed model phases; error/abort/length/repetition zero, native/gateway active and waiting zero, exporter up |
| Monitoring/bindings | **passed** — sole vllm target is new pod, `up=1`, exporter up, no scrape error; Grafana remains v15 with all 24 panels/query/datasource intact; frontend/bindings unchanged |
| Final resources | **passed** at 19:34:30 — j46c6ypoxdyi3z RUNNING on 0.20; 66j3wfha6suokg and f9jnatfrbetgg5 EXITED unchanged; unrelated Flux2 remains down/404 unchanged |

Root performed exactly two bounded signed-in [production browser](https://kiddo-chat-zh.vercel.app) sends, without retries; the migration engineer issued **zero inference requests**. Test-tab diagnostics/adapter restored off; prefix cache on and temperature 0.7 retained. Original user diagnostic tab untouched. No raw traces exported, benchmark or broader diagnostics fix performed. Full traces require diagnostics ON for a new request; old 0.18 records cannot be backfilled.

Evidence: [config equality](../.tools/runpod-0.20.0-restore-j46c6ypoxdyi3z-20261116/configuration-readback.json), [provenance](../.tools/runpod-0.20.0-restore-j46c6ypoxdyi3z-20261116/provenance-sanitized.json), [startup](../.tools/runpod-0.20.0-restore-j46c6ypoxdyi3z-20261116/startup-stage-evidence.json), [readiness/auth](../.tools/runpod-0.20.0-restore-j46c6ypoxdyi3z-20261116/auth-ready.json), [browser trace observations](../.tools/runpod-0.20.0-restore-j46c6ypoxdyi3z-20261116/browser-trace-acceptance.json), [counter baseline](../.tools/runpod-0.20.0-restore-j46c6ypoxdyi3z-20261116/capture-hosted-before.json), [counter after](../.tools/runpod-0.20.0-restore-j46c6ypoxdyi3z-20261116/capture-hosted-after.json), [monitoring](../.tools/runpod-0.20.0-restore-j46c6ypoxdyi3z-20261116/monitoring-final.json), [final state](../.tools/runpod-0.20.0-restore-j46c6ypoxdyi3z-20261116/final-resource-state.json), [base screenshot](../images-in-chat/pod-j46c6ypoxdyi3z-0.20.0-base-trace.jpg), [adapter screenshot](../images-in-chat/pod-j46c6ypoxdyi3z-0.20.0-adapter-trace.jpg).
