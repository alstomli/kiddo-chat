# Qwen BF16 migration — j46c6ypoxdyi3z

**Historical status: migration completed and quality-audited as recorded below; later prompt-trace regression corrected.** The migration copied the stopped source pod's 0.18.0 image, predating full prompt traces; the previously active backend had used 0.20.0. The user-approved [0.20.0 restoration](runpod-0.20.0-restore-j46c6ypoxdyi3z-20261116.md) subsequently passed base planning/final and adapter prompt-trace acceptance. The measurements below remain the original migration evidence, not proof of full trace support. Migration engineer owns this receipt/backend; root coordinated hosted deployment/browser and Railway; bindings engineer updated local app/release/dashboard.

## Runtime and recovery

Target `j46c6ypoxdyi3z` is **RUNNING**. Source `66j3wfha6suokg` and failed migration `f9jnatfrbetgg5` remain **EXITED**, verified 2026-11-16 17:27:54 UTC. No pod was terminated.

Image: `zihan000/qwen-inference@sha256:0851736fd6db7a2dd6f7440fea5cf3f76ed060f74dbc47e44944f440d88e5549`. Target container disk **50 → 150 GB**; ports `8001/http`, `8888/http`, `8889/http`, `22/tcp`. Global volume `cmvzszznk000007jtg17399qp` retained at `/workspace`: all 18 indexed model shards (55,563,006,776 bytes), rank-8 adapter, existing chat/metrics tokens verified readable.

All **30 source workload environment keys** read back exactly, allowing only target-specific `JUPYTER_ALLOW_ORIGIN`. Submitted existing target `PUBLIC_KEY` was omitted by the provider response; original 5-byte `authorized_keys` contents were restored exactly. No claim is made that PUBLIC_KEY remained in the environment. Full private snapshots/root-file archive retained separately; no secrets appear here.

Original profile preserved: zero CPU weight offload, 64 GiB native KV tier, decode graphs, eight sequences, context 40,960. Target RAM **175.1 GiB**; hardware UUID `GPU-4dc2da9b-9489-5220-3abe-878cf9b3f6e5`. Runtime RAM **130.6 / 188.0 GB**, native KV region **68,695,359,488 bytes**, OOM/limit counters zero. One PATCH/reset; no additional restart, rollback or profile optimization. Recovery backups retained. Intended image has no SSH listener; authenticated Jupyter works.

## Startup measurements

All times UTC, 2026-11-16. Overlapping stages are not added.

| Stage | Measurement |
| --- | --- |
| Configuration update | 16:53:24.462 |
| First container logs | 16:57:50; pull/extract upper bound 4m26s |
| Weight/model load | 16:58:30–17:07:27; reported 536.80s, 51.14 GiB GPU memory |
| Multimodal warmup | 10.787s, completed 16:58:34; overlaps weights |
| Memory-profile graph capture | Completed 17:08:39; reported 41s, 0.07 GiB |
| FlashInfer autotune | 17:08:53.721–17:09:15.870; 22.15s |
| Serving graph capture | Completed 17:09:26; reported 4s, 0.10 GiB; sizes `[1,2,4,8]` |
| Profile/cache/warmup aggregate | Reported 119.97s ending 17:09:27; includes sub-stages above |
| Application startup complete | 17:09:36.655; **16m12.2s after update** |

[Detailed stage evidence](../.tools/pod-migration-j46c6ypoxdyi3z-20261116/startup-stage-evidence.json).

## Acceptance and bindings

| Check | Status and result |
| --- | --- |
| Backend capabilities/auth | **passed** — base/adapter lineage, quotas and capabilities retained; valid auth 200, absent/invalid gateway+metrics auth 401 and Jupyter 403; internal engine proxy 404 |
| Direct functional checks | **passed** — one base and one adapter streamed response; native stops **0 → 2**, errors/abort/length/repetition zero; queues drained |
| Hosted app | **passed** — signed-in [production](https://kiddo-chat-zh.vercel.app) online; base `MIGRATION_BASE_OK` and adapter `MIGRATION_ADAPTER_OK` completed/saved; original adapter-off, diagnostics-off, prefix-cache-on preferences restored |
| Hosted counters | **passed with attribution limit** — 17:26:01–17:27:48 native stops **2 → 5**; error/abort/length/repetition and native/gateway active/waiting all zero. Three native HTTP-200 completions for two browser sends are consistent with web-auto planner+answer for base and one adapter call. Diagnostics were off; request-level attribution is inferred |
| Vercel | **passed** — `dpl_5ucmRygmGdfPUUFNSRJbCE2UPs8n` READY, exact source `f85b723d2822adbbb06c6fab3ed0f8d35c8a4191`, aliases verified, no error/fatal runtime groups. Only BF16 URL changed in production and existing `feat/flux2-image-generation` preview scope |
| Railway/Prometheus | **passed** — deployment `03cae21c-a1f0-4be0-8a38-92a073b6ea62` SUCCESS; both services online, no pending issues; override and fallback migrated |
| Monitoring/dashboard | **passed** — exactly one `vllm` target, new pod, no scrape errors; `up=1`, `gpu_exporter_up=1`, GPU index 0. Grafana **14 → 15**, all 24 panels/history/datasource preserved. Relay exposes index, not UUID; UUID verified directly |
| GitHub release | **passed** — environment `prod` variable `RUNPOD_BF16_POD_ID=j46c6ypoxdyi3z` read back |
| Local app | **passed** — exact source above, branch `chore/bf16-local-migration-20261116`, only BF16 URL changed; user's dirty `next-env.d.ts`/`tsconfig.json` bytes preserved; Node 24 typecheck/build and 112 tests passed; local `/` 200, unauthenticated status 401 |
| PRs | **not applicable** — runtime/binding changes required no repository code change |

Unrelated intentionally stopped Flux2 target remains down/404 unchanged. These are short functional checks, not a benchmark. Final quality audit reviewed the existing acceptance evidence and passed without additional tests.

Evidence: [auth/capabilities](../.tools/pod-migration-j46c6ypoxdyi3z-20261116/auth-ready.json), [direct requests](../.tools/pod-migration-j46c6ypoxdyi3z-20261116/smoke-direct.json), [hosted baseline](../.tools/pod-migration-j46c6ypoxdyi3z-20261116/capture-hosted-before.json), [hosted after](../.tools/pod-migration-j46c6ypoxdyi3z-20261116/capture-hosted-after.json), [native reconciliation](../.tools/pod-migration-j46c6ypoxdyi3z-20261116/hosted-native-request-evidence.json), [monitoring](../.tools/pod-migration-j46c6ypoxdyi3z-20261116/monitoring-final.json), [resource states](../.tools/pod-migration-j46c6ypoxdyi3z-20261116/final-resource-state.json), [browser screenshot](../images-in-chat/pod-j46c6ypoxdyi3z-chat-verified.jpg).
