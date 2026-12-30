# 4bit current runtime

Accepted **November 20, 2026** on its own Pod (`kdm8qghqezo72e`, since replaced; see [Pod migration](#pod-migration)) by the acceptance harness (`scripts/acceptance/acceptance.py`). All five waves passed at concurrency 6; the near-context wave failed at 7. Raw results stay in the git-ignored `acceptance-results/`; this page holds the sanitized record. No prompts, model outputs or credentials are recorded.

## Configuration

| Item | Value |
| --- | --- |
| Pod / GPU | `ktsjphjw58zsup` (`Qwen3.8-27B 4bit-migration-6`) / NVIDIA RTX PRO 4500 Blackwell (32 GB), 1 GPU, EU-CZ-1 |
| Volume | global network volume `melodic_lavender_mandrill` at `/workspace` |
| Release | `0.28.0`, built from [`05a89f9`](https://github.com/alstomli/kiddo-chat/commit/05a89f954737ff3cca5997e387feb16138bd8d42) by the [release run](https://github.com/alstomli/kiddo-chat/actions/runs/48720195572) |
| Image | `zihan000/qwen-inference@sha256:80d8cc30c13f1c53c042733320f33b3990b50ae1fd0db49348c3efa2228a7456` |
| Checkpoint | `RedHatAI/Qwen3.8-27B-INT4` at `71dface38d4cbfa34121f1d446d4a0fa1025f13c`, compressed-tensors W4A16 with vision tower ([ADR 0009](../../../docs/adr/0009-int4-w4a16-for-4bit-profile.md)) |
| `MODEL_PROFILE` / alias | `4bit` (still set on the Pod; release `0.28.0` ignores it, and release `0.22.0` needed it) / `qwen-4bit` |
| `MAX_NUM_SEQS` | 6 |
| Gateway active / waiting | 6 / 18 (derived from `MAX_NUM_SEQS`) |
| Gateway accepted per minute | 50 (`CHAT_RATE_LIMIT_PER_MINUTE`) |
| Context / KV cache | 102,400 tokens (the launcher's default; the Pod sets no `MAX_MODEL_LEN`) / `--kv-cache-dtype fp8`, prefix caching on |
| `GPU_MEMORY_UTILIZATION` / CPU weight offload | 0.90 / none |
| Image input, diagnostics | on |
| Web search | on for `qwen-4bit` (`qwen3_xml` parser, Tavily key from the `prod` environment) |
| Image generation | on (`CHAT_IMAGE_GENERATION_ENABLED`, [IMAGE-PROMPT.md](../../docs/IMAGE-PROMPT.md)); the Chat app draws with the FLUX.1-dev endpoint `flux_dev_worker_v2` |

The acceptance figures below were measured on release `0.22.0` with a 40,960-token context and have not been re-measured on this release or context.

The Pod's settings come from its environment, not this page: concurrency is set with the deploy script's `DEPLOY_MAX_NUM_SEQS`, which also drops explicit gateway slot overrides so the gateway follows the engine.

## Acceptance

The `short`, `medium`, `mixed` and `nearcontext` waves each send exactly `concurrency` known-answer requests at once through the public gateway and check answers, headers, exact token counts and resources. The `tool` check is one web-search request in required mode that must finish with at least one source, so its column does not show concurrent load.

| Concurrency | short | medium + cancellation | mixed (text + vision) | near-context | tool (web search) |
| --- | --- | --- | --- | --- | --- |
| 5 | pass | pass | pass | pass: first text p50 61 s, end max 100 s | pass, 5 sources |
| **6** | **pass** | **pass** | **pass** | **pass: first text p50 72 s, end max 121 s** | **pass, 5 sources** |
| 7 | pass | pass | pass | **fail**: 1 of 7 streams ended with no data after 127 s | pass |

Near-context requests carry 40,800 input tokens, a 128-token output cap and a 32-token safety reserve. At 6 the slowest finished in 121 s, under the frontend's 240-second deadline. The fit test (#50) measured KV-cache room for about 5.09 full-context sequences, so six simultaneous full-context requests cannot all be resident at once; the longer first-text times at 6 and 7 are consistent with the engine waiting for KV-cache space, though this run did not record engine queue metrics.

Resources at the start of each run: GPU memory 28.6 of 32.6 GB, container RAM about 25 of 58 GiB, no OOM events or swap.

## Web-search verification

Before enabling web search, `qwen-4bit` was checked against the Pod's private vLLM API with the gateway's exact tool schemas and `enable_thinking: false`. All checks passed: automatic `search_web` selection for a current-price question, no tool call for a stable question, a forced named `search_web` call, a `read_page` call with `sourceId: "S1"` after an assistant/tool round trip, at most one call with `parallel_tool_calls: false`, tokenizer counts that include tools (426 vs 83 tokens), `usage.completion_tokens` on every response, and a streamed final answer citing `[S1]` with tools omitted. Failure handling (malformed calls, provider errors, empty results, cancellation) is gateway behavior and was not re-verified here; the acceptance `tool` wave exercised a live search end to end.

## Notes

- The vision row of the mixed wave asks only about the image. The 4-bit model kept following an earlier "reply only 4" instruction when the image question was appended after it, while a plain image question was answered correctly; the wave tests vision, not instruction overriding.
- The gateway answers 400 to a request that carries `useAdapter`; the Chat app does not send it.
- `deployments/qwen-4bit/config.json` is not needed on the volume; the pinned checkpoint names its model (#66).

## Deployment history

- [Staged web search](https://github.com/alstomli/llm-inference-server/actions/runs/44682124082) and [enabled it for `qwen-4bit`](https://github.com/alstomli/llm-inference-server/actions/runs/44682827432) on 0.22.0; both passed the live checks.
- An [earlier staged deploy](https://github.com/alstomli/llm-inference-server/actions/runs/44680097781) rolled back automatically because Runpod v2 omits empty settings from its environment report (#68); rollback passed its checks.
- Concurrency 6 and 7 were applied with the deploy script; the Pod was returned to 6 after the 7 run.
- December 10, 2026: release `0.24.0` (image generation) on `wfarftdfbx95z0`. The [deploy run](https://github.com/alstomli/kiddo-chat/actions/runs/48604144345) turned image generation on by sending the Pod's settings. Afterwards the Pod had no `JUPYTER_PASSWORD`, so the launcher refused to start and the Pod restarted in a loop. The run was cancelled before its rollback; the owner re-entered the password in the Runpod console and the Pod started. Whether the deploy or the Pod's template dropped the password was not settled; Runpod's API does not report it.
- December 11, 2026: release `0.28.0` on `wfarftdfbx95z0` ([deploy run](https://github.com/alstomli/kiddo-chat/actions/runs/48720945352)), then on `hdcg60ujvst92a` ([deploy run](https://github.com/alstomli/kiddo-chat/actions/runs/48850684564)). Both sent the image only and passed the live chat check. Releases `0.25.0` to `0.27.0` were deployed to `wfarftdfbx95z0` in between and are not recorded here.

## Pod migration

On November 20, 2026 the 4bit workload moved from `kdm8qghqezo72e` to `8l7n75h7m4tma8` because the old Pod's machine was no longer available. The new Pod has the same GPU type, data center, ports and global network volume, so the model, chat token and metrics token carried over on the volume. Its image and environment were copied from the old Pod (the new Pod keeps its own Jupyter password and SSH key) and it passed the live chat check at 6 active / 18 waiting and the metrics relay check. The acceptance figures above were measured on the old Pod with the same image and settings.

Updated with the move: `prod` variable `RUNPOD_4BIT_POD_ID`, the Railway Prometheus `RUNPOD_METRICS_TARGETS` (the new target reports up), and the live Grafana Pod picker, which now lists every vLLM Pod and defaults to this one. The old Pod is stopped, not terminated. The hosted qwen-chat on Vercel had no 4bit gateway binding before the move, so the frontend is set up for this Pod rather than moved to it.

On November 23, 2026 the 4bit workload moved from `8l7n75h7m4tma8` to `stfd3sdb8furvq`. The new Pod has the same GPU type, data center, ports, global network volume, image and settings. It passed the live chat check at 6 active / 18 waiting and the metrics relay check. The acceptance figures above were not re-measured.

Updated with this move: `prod` variable `RUNPOD_4BIT_POD_ID`, the Railway Prometheus `RUNPOD_METRICS_TARGETS` and the live Grafana Pod picker default. The old Pod is stopped, not terminated. The hosted qwen-chat `RUNPOD_4BIT_CHAT_URL` on Vercel Production was also updated; Preview has no 4bit binding.

On November 30, 2026 the 4bit workload moved from `stfd3sdb8furvq` to `hdcg60ujvst92a`. The new Pod passed the metrics relay check and the live chat check at 6 active / 18 waiting with the existing chat and metrics tokens, so its image and settings were not copied again. The GPU, data center and volume in the table above are carried over from the previous Pod and were not re-read from the new one. The acceptance figures above were not re-measured.

Updated with this move: `prod` variable `RUNPOD_4BIT_POD_ID`, the Railway Prometheus `RUNPOD_4BIT_POD_ID` (the new target reports up with the `4bit` profile label) and the hosted qwen-chat `RUNPOD_4BIT_CHAT_URL` on Vercel Production, followed by a Production redeploy; the live site reports the `4bit` model ready. The Grafana deployment check passes for `4bit`. The old Pod was left as it was, neither stopped nor terminated.

On December 1, 2026 the 4bit workload moved from `hdcg60ujvst92a` to `pw3jq3pjqq3iks` (`Qwen3.8-27B 4bit-migration-3`). The owner created the new Pod with the same GPU type (NVIDIA RTX PRO 4500 Blackwell, 1 GPU), data center (EU-CZ-1), global network volume at `/workspace`, image (release `0.22.0`, digest in the table above), ports (8888, 8001, 8889, 22) and settings, including `MODEL_PROFILE=4bit` and `MAX_NUM_SEQS=6`, so `copy-env` was not run. The model, chat token and metrics token carried over on the volume. Loading the weights from the network volume took about 12 minutes on the first start.

Updated with this move: `prod` variable `RUNPOD_4BIT_POD_ID`, the Railway Prometheus `RUNPOD_4BIT_POD_ID` (followed by a deploy of the service) and the hosted Chat app's `RUNPOD_4BIT_CHAT_URL` on Vercel Production (followed by a Production redeploy), and the owner's local `chat/.env.local`. Checks that passed: the Prometheus target `pw3jq3pjqq3iks-8889.proxy.runpod.net` is up with the `4bit` profile label, and the Grafana deployment check passes for `4bit`. Not run: the live chat check script and the acceptance harness; the acceptance figures above were measured on an earlier Pod with the same image and settings. Two checks from [Pod migration](../../docs/POD-MIGRATION.md) were not verified when this was written on December 1, 2026, so they are unverified: the signed-in production `/api/status` readiness result, and the Pod the default dashboard selects. The old Pod is stopped, not terminated.

On December 10, 2026 the 4bit workload moved from `pw3jq3pjqq3iks` to `wfarftdfbx95z0` (`Qwen3.8-27B 4bit-migration-4`). The owner created the new Pod with the same GPU type, data center (EU-CZ-1), global network volume at `/workspace`, ports and settings, on release `0.23.0`, so `copy-env` was not run. The model, chat token and metrics token carried over on the volume.

Updated with this move: `prod` variable `RUNPOD_4BIT_POD_ID`, the Railway Prometheus `RUNPOD_4BIT_POD_ID` (followed by a deploy of the service), the hosted Chat app's `RUNPOD_4BIT_CHAT_URL` on Vercel Production (the Production deploy of the image-generation merge picked it up), and the owner's local `chat/.env.local`. Checks that passed: the Prometheus target was up with the `4bit` profile label, the Grafana deployment check passed for `4bit`, and the live chat check passed. Not run: the acceptance harness.

On December 11, 2026 the 4bit workload moved from `wfarftdfbx95z0` back to `hdcg60ujvst92a` (`Qwen3.8-27B 4bit-migration-2`), the Pod it ran on from November 30 to December 1. That Pod still had release `0.22.0`, `MAX_MODEL_LEN=40960` and no image-generation switch. `copy-env` was not run, because it sends the Pod's settings and Runpod's API does not report `JUPYTER_PASSWORD`, so the password could have been lost. Instead the owner set `CHAT_IMAGE_GENERATION_ENABLED=true` and removed `MAX_MODEL_LEN` in the Runpod console, and the deploy workflow then changed the image alone to release `0.28.0`. The GPU type, data center and ports were read from the Pod; the existing chat token works against it.

Updated with this move: `prod` variable `RUNPOD_4BIT_POD_ID`, the Railway Prometheus `RUNPOD_4BIT_POD_ID` (the service redeployed), the hosted Chat app's `RUNPOD_4BIT_CHAT_URL` on Vercel Production (followed by a Production redeploy), and the owner's local `chat/.env.local`. Checks that passed: the deploy's live chat check; the gateway reports ready with a 102,400-token context, 6 active / 18 waiting, web search available and image history version 1; Jupyter still asks for its password; the Grafana deployment check passes for `4bit`. the live site's `/api/status` returns `"ready": true` from a signed-in session. Not run: the metrics relay check script on its own (the `prod` environment has no metrics token, so the deploy skipped it) and the acceptance harness. The old Pod `wfarftdfbx95z0` is stopped, not terminated.

On December 22, 2026 the 4bit workload moved from `hdcg60ujvst92a` to `39gjrjo5yypzyg` (`Qwen3.8-27B 4bit-migration-5`). The owner created the new Pod with the same GPU type, data center (EU-CZ-1), global network volume at `/workspace`, ports, image (release `0.28.0`, digest in the table above) and settings as the old Pod, so `copy-env` was not run. The model, chat token and metrics token carried over on the volume. The first start took about 10 minutes, 8 of them loading the weights from the network volume.

Updated with this move: `prod` variable `RUNPOD_4BIT_POD_ID`, the Railway Prometheus `RUNPOD_4BIT_POD_ID` (the service redeployed), the hosted Chat app's `RUNPOD_4BIT_CHAT_URL` on Vercel Production (followed by a Production redeploy; Preview has no 4bit binding), and the owner's local `chat/.env.local`. Checks that passed: the live chat check at 6 active / 18 waiting, the metrics relay check, the Grafana deployment check with the new Pod as the only target, and the live site's `/api/status`, which returns `"ready": true` from a signed-in session. Jupyter still asks for its password. Not run: the acceptance harness. Not opened: the Grafana dashboard itself; its Pod picker lists the most recently scraped Pod first. The old Pod `hdcg60ujvst92a` is stopped, not terminated.

On December 23, 2026 the 4bit workload moved from `39gjrjo5yypzyg` to `ktsjphjw58zsup` (`Qwen3.8-27B 4bit-migration-6`). The owner created the new Pod with the same GPU type, data center (EU-CZ-1), global network volume at `/workspace`, ports, image (release `0.28.0`) and settings as the old Pod, so `copy-env` was not run. The model, chat token and metrics token carried over on the volume.

Updated with this move: the same settings as in the December 22 move, including the Prometheus and Vercel Production redeploys. Checks that passed: the live chat check at 6 active / 18 waiting, the metrics relay check, the Grafana deployment check with the new Pod as the only target, and the live site's `/api/status`, which returns `"ready": true` from a signed-in session. Jupyter still asks for its password. Not run: the acceptance harness. Not opened: the Grafana dashboard itself. The old Pod `39gjrjo5yypzyg` is stopped, not terminated.

The moves recorded here form one chain: `kdm8qghqezo72e`, `8l7n75h7m4tma8`, `stfd3sdb8furvq`, `hdcg60ujvst92a`, `pw3jq3pjqq3iks`, `wfarftdfbx95z0`, `hdcg60ujvst92a`, `39gjrjo5yypzyg`, `ktsjphjw58zsup`. No record of a move is missing.
