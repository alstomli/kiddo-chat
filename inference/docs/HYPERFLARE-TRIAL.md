# Hyperflare and vLLM trial setup on NVFP4 weights

On December 30, 2026 (UTC) two inference engines, Hyperflare and vLLM, each answered one text request and one image request from the same NVFP4 weights on a trial Pod. This page records how each was set up, what happened, and what the trial did not establish.

**Speed, capacity and answer quality were not measured.** The trial sent single requests by hand. The few timings below are observations from those requests, not benchmark results. The `4bit` profile and its Pod were not touched, and nothing here changes what Kiddo Chat serves.

Spec and tickets: [#152](https://github.com/alstomli/kiddo-chat/issues/152), [#153](https://github.com/alstomli/kiddo-chat/issues/153), [#154](https://github.com/alstomli/kiddo-chat/issues/154), [#155](https://github.com/alstomli/kiddo-chat/issues/155).

## Outcome

| Question | Answer |
| --- | --- |
| Does Hyperflare serve Qwen3.8-27B on a 32 GB RTX PRO 4500? | Yes, with a concurrency ceiling of 14. Ceilings of 16, 32 and 64 do not fit. |
| Does vLLM 0.32.0 load the NVFP4 weights? | Yes. No newer vLLM was needed. |
| Does vLLM run NVFP4 kernels on this GPU? | Yes, according to its load log. See [Which kernels vLLM uses](#which-kernels-vllm-uses). |
| Did both answer a text and an image request correctly, with thinking off? | Yes. |

## Trial Pod

| Item | Value |
| --- | --- |
| Pod | `hyperflare-trial-migration` (`8m83xiksxhupzo`), Secure Cloud, EU-CZ-1, $0.72/hr |
| GPU | NVIDIA RTX PRO 4500 Blackwell, 32,623 MiB, 1 GPU |
| Driver / host CUDA | 595.112.13 / 13.2 |
| CUDA toolkit in the image | 13.0 |
| OS / Python | Ubuntu 24.04.3 LTS / 3.12.3 |
| Memory and CPU the container may use | 57.7 GiB, about 27 cores |
| Network volume | `hyperflare-trial` (`640y1fo66h`), 150 GB, at `/workspace`, $0.09 per GB per month |
| Container disk | 60 GB, wiped on every stop |
| Image | the Inference image of release `0.28.0`, started idle |
| Ports | `22/tcp` only; both inference engines listened on `127.0.0.1:8000` |

The trial began on Pod `kbhzn1uzt04q2c`. That Pod could not be started again after a stop, because its host's GPUs were taken and the data center had no stock for about an hour. The owner created a replacement on the same volume, and everything on the volume carried over.

The account has no registered SSH key, so commands ran through Runpod's exec, which waits at most 25 seconds per call. Long jobs were started detached and polled.

## Weights

`nvidia/Qwen3.8-27B-NVFP4` at revision `482ca0f3832238542f8f5295dde86b5f22711d80`, the revision Hyperflare's recipe pins. Both inference engines read the same files.

- 19 files, 21,945,291,730 bytes. Each file's size matches the Hub's listing. File hashes were not verified.
- The weights are mixed precision: NVFP4 for the MLP projections and FP8 for the linear-attention projections, as listed in the snapshot's `hf_quant_config.json`.
- They are stored in Hub-cache layout under `/workspace/hyperflare/hub`, which is where Hyperflare looks for them.
- They are not the 4-bit base, which stays `RedHatAI/Qwen3.8-27B-INT4`.

## Versions

| Component | Version |
| --- | --- |
| Hyperflare `flare` (serves a core) | 0.8.0, release binary |
| Hyperflare `ignition` (exports a core) | `NVIDIA/hyperflare-inference` `main` at `056864d7` |
| Hyperflare recipes | `local-inference-lab/hyperflare-blackwell-recipes` at `d26b37ab`, with [one line changed](#the-one-line-change-to-the-recipe) |
| FlashInfer used by the export | `local-inference-lab/flashinfer` at `2691843c` |
| PyTorch used by the export | 2.14.1+cu132 |
| Rust | 1.101.0 |
| vLLM | 0.32.0, as shipped in the release `0.28.0` image |

The recipes repository has no tags and follows `ignition`'s `main`, so the export tool is pinned by commit, not by release.

## Hyperflare

Hyperflare works in two stages. `ignition export` turns the weights into a **core** built for one GPU model, and `flare run` serves that core. The core records a **concurrency ceiling**, the most requests it can run at once, and that ceiling is chosen at export.

### Install

Everything is under `/workspace/hyperflare` on the volume, so it survives a stop. The install does three things:

1. Installs build packages with `apt-get`: `build-essential cmake ninja-build pkg-config protobuf-compiler libssl-dev python3-dev liburing-dev git tmux ca-certificates libcufile-dev-13-0`, and Rust with `rustup` into the volume.
2. Installs `flare` with Hyperflare's own installer:

   ```sh
   sh install.sh --version v0.8.0 --install-dir /workspace/hyperflare/flare \
     --bin-dir /workspace/hyperflare/bin --no-auto-update
   ```

3. Clones the recipes at the commit above and runs `uv sync` in the checkout, which builds `ignition` and its dependencies into a 15 GB virtual environment.

`~/.config/flare/config.toml` points every cache at the volume:

```toml
[paths]
hub_cache = "/workspace/hyperflare/hub"
kernel_cache = "/workspace/hyperflare/kernels"
core_cache = "/workspace/hyperflare/cores"
export_staging = "/workspace/hyperflare/staging"
cuda = "/usr/local/cuda"
```

### After every Pod start

A stop wipes the container disk, which holds the `apt` packages and `~/.config/flare`. `/workspace/hyperflare/restore.sh` puts both back in about two minutes. The config folder must be a real folder on the container disk, because the export refuses a signing key that is not owner-only and the network volume ignores `chmod`. The volume keeps a backup copy that `restore.sh` copies in.

### Export

```sh
ignition export qwen3.8-27b --gpus 0 --max-concurrency 14 --no-mtp \
  --image-concurrency 1 --prefill-chunk-size 2048 --verbose
```

Speculation is off (`--no-mtp`), image input is on with one image slot, and the KV cache type is the default, FP8.

The export tool checks memory before doing any work and refused every ceiling above 14:

| Ceiling | Needs | Usable | Result |
| --- | --- | --- | --- |
| 64 | 49.7 GiB | 30.4 GiB | refused |
| 32 | 37.0 GiB | 30.4 GiB | refused |
| 16 | 30.7 GiB | 30.4 GiB | refused |
| 14 | fits | 30.4 GiB | exported |

The fixed cost is 19.1 GiB of weights and 5.1 GiB of graphs. Each slot of ceiling adds about 0.15 GiB of live state and 0.25 GiB of minimum KV pages.

The export at ceiling 14 took 43 min 18 s:

| Phase | Time |
| --- | --- |
| Load weights | 85 s |
| Construct graph catalog (43 graphs) | 158 s |
| Prepare and tune kernels (180 sites, 993 compilations) | 367 s |
| Compile model forwards (one compile worker) | 1,607 s |
| Warm forwards and prepare serving graphs | 137 s |
| Write, verify and sign the core | 131 s |

- Peak GPU memory was 30,106 MiB. Peak host memory was 43.5 GiB, which leaves room for only one compile worker; that is why forward compilation dominates.
- The core is 21.3 GB, at `/workspace/hyperflare/cores/models/nvidia_2FQwen3.8-27B-NVFP4/gb203-tp1-202612300537`. The tuned-kernel cache is another 2.2 GB.
- The core is signed with a development key that the export generates on the Pod.

### Start

```sh
flare run <core> --host 127.0.0.1 --port 8000 --served-model-name qwen-nvfp4 \
  --max-concurrency 14 --no-advertise \
  --publisher-keys ~/.config/flare/development-publisher.json
```

The first start also needs `--dangerously-approve-key <fingerprint> --dangerously-accept-publisher local-development`. Without them, `flare run` prints the key's fingerprint and the model's license and refuses to start unattended. Passing them approves the development key and accepts the model's Apache-2.0 license, so the owner approved that first.

- Startup took 29 s, of which 25 s was loading 19.8 GiB of weights from the volume.
- GPU memory after startup was 31,773 MiB.
- The KV cache held 266,240 tokens, shared by all 14 slots. `flare plan`, which reads a core without loading it, had estimated 141,312.
- It shut down cleanly on `SIGTERM` and released the GPU.

### Smoke results

| Check | Result |
| --- | --- |
| `/health` | 200 |
| `/v1/models` | lists the alias `qwen-nvfp4` with a context limit of 262,144 |
| Known-answer text request | expected answer, finish reason `stop`, non-zero completion tokens |
| Known-answer image request (a generated test picture) | expected answer, finish reason `stop`; 196 of 220 prompt tokens were the image |
| Thinking off | no thinking text, 0 reasoning tokens |
| Streaming with usage | ends with a usage chunk and `[DONE]` |

Thinking was turned off with `enable_thinking: false` at the top level of the request. Temperature was 0.7, because the recipe clamps values outside 0.7 to 1.0 without saying so.

The inference engine's own `timings` field reported about 41 completion tokens per second for each of the two requests, one at a time, with speculation off.

## vLLM

### Start

vLLM was started through the launcher that ships in the release `0.28.0` image, with one line changed: the step that stages the weights is skipped, because it accepts only the 4-bit base. The changed copy and the original are on the volume as `/workspace/vllm-trial/start-server-nvfp4.sh` and `start-server-image.sh`.

```sh
export QWEN_4BIT_ROOT=/workspace/vllm-trial   # its model/ links to the NVFP4 snapshot
export SERVED_MODEL_NAME=qwen-nvfp4 MAX_NUM_SEQS=6 GPU_MEMORY_UTILIZATION=0.90
/workspace/vllm-trial/start-server-nvfp4.sh
```

Everything else is the launcher's defaults: loopback only, context limit 102,400, FP8 KV cache, prefix caching, the `qwen3` reasoning parser, one image per prompt, no gateway and no metrics relay. `MAX_NUM_SEQS=6` is what the `4bit` profile's Pod sets.

It was started twice: once as above, which runs without CUDA graphs, and once with `CUDA_DECODE_GRAPHS=true`.

| | Launcher default | `CUDA_DECODE_GRAPHS=true` |
| --- | --- | --- |
| Start to ready | 3 min 29 s | 2 min 39 s |
| Weight load | 75 s | 54 s |
| GPU memory after start | 28,700 MiB | 27,794 MiB |
| KV cache | 182,044 tokens | 167,822 tokens |
| Graph capture sizes | none | 1, 2, 4, 6 |

### Which kernels vLLM uses

[ADR 0009](../../docs/adr/0009-int4-w4a16-for-4bit-profile.md) rejected NVFP4 partly because vLLM's NVFP4 path on this GPU was expected to fall back to Marlin INT4 kernels. On vLLM 0.32.0 with these weights, the load log shows otherwise:

- `Using FlashInferCutlassNvFp4LinearKernel for NVFP4 GEMM`.
- `Selected FlashInferFP8ScaledMMLinearKernel` for the merged-column, row and QKV linear layers, which are the FP8 layers.
- The warm-up autotuner tunes both `fp4_gemm` and `fp8_gemm`.
- Neither log mentions Marlin or any INT4 kernel.

One caveat: for the 248,320-wide output layer the autotuner has no tuned entry. It logs `falling back to runner=CutlassFp4GemmRunner tactic=-1` and calls this a "perf cliff". That is still an FP4 kernel, only untuned. The warning appeared once per batch size seen.

This evidence is log lines from load and warm-up. No profile was taken of which kernel ran during a request.

### Smoke results

| Check | Launcher default | `CUDA_DECODE_GRAPHS=true` |
| --- | --- | --- |
| `/health` | 200 | 200 |
| `/v1/models` | alias `qwen-nvfp4`, context limit 102,400 | the same |
| Known-answer text request | expected answer, `stop` | expected answer, `stop` |
| Known-answer image request | expected answer, `stop` | expected answer, `stop` |
| Thinking off | no thinking text, 0 reasoning tokens | the same |

Thinking was turned off with the nested `chat_template_kwargs` form, the way the gateway sends it.

Without CUDA graphs, single requests decoded at about 7 tokens per second, and the first request after startup took 18 s while FlashInfer built two kernel modules. With decode graphs on, three streamed requests each decoded at about 37 tokens per second, with the first token after about 0.25 s.

## Dead ends and surprises

**Runpod**

- The first Pod create was refused for lack of stock; a retry minutes later succeeded.
- A stopped Pod is tied to its host. When that host's GPUs were taken, the Pod could not start, and a replacement had to be created on the volume.

**Hyperflare export**

- Ceilings 64, 32 and 16 do not fit in 32 GB with image input on. See the table above.
- The Pod's container blocks `io_uring` ("Operation not permitted"). The recipe's weight reader requires it and has no fallback. See [the one-line change](#the-one-line-change-to-the-recipe).
- The replacement reader needs cuFile development files that the image lacks; `libcufile-dev-13-0` from the NVIDIA `apt` repository already configured in the image supplies them.
- The network volume ignores file permissions, and the export refuses a signing key that is not owner-only.
- The image lacks the build tools the export needs: Rust, CMake, `protoc`, `pkg-config`, `git`, and the OpenSSL and liburing headers.
- The image's CUDA toolkit (13.0) against the export's PyTorch build (CUDA 13.2) caused no problem.

**Hyperflare serving**

- The first start is refused until the signing key and license are approved on the command line.
- Unknown request fields are accepted without error. A request carrying vLLM's `structured_outputs` returned 200 and the constraint was ignored. The gateway's image-recovery check sends that constraint to force a `yes` or `no`, so behind Hyperflare its answer would be unconstrained and nothing would report it.
- `/tokenize` counted 54 tokens for a message that Chat Completions counted as 14 prompt tokens. The cause was not investigated.

**vLLM**

- No vLLM version failed to load the weights. 0.32.0 was the first tried and it worked.
- The launcher's staging step validates the 4-bit base's format and would refuse these weights. It was skipped, not run.
- The launcher in the release `0.28.0` image caps `MAX_NUM_SEQS` at 8. The launcher on `main` accepts higher values but is not in that image.
- The launcher's default, without CUDA graphs, is about five times slower on single requests than with decode graphs on.

### The one-line change to the recipe

In the recipes checkout, `hyperflare_recipes/components/weights.py`:

```diff
-  DirectWeightSession(device=self.device.index, read_mode="bounce")
+  DirectWeightSession(device=self.device.index, read_mode="gds")
```

This swaps the `io_uring` reader for the library's GPUDirect Storage reader. The diff is saved on the volume as `/workspace/hyperflare/local-patch-gds-reader.diff`. Hyperflare's packaging guide says serving needs `io_uring` only for disk-backed embedding tables and disk offload of the prefix cache; neither was used.

## Not verified

- **Speed.** No benchmark was run. The decode rates above come from single requests, and the two inference engines were not timed the same way: Hyperflare's figure is its own `timings` field, vLLM's is a client timing a streamed request.
- **Capacity.** Neither inference engine was given more than one request at a time. Hyperflare was not tested near its ceiling of 14, and vLLM was not tested above `MAX_NUM_SEQS=6`.
- **Answer quality.** Two known-answer requests per inference engine say nothing about quality, and NVFP4 was not compared with the 4-bit base.
- **Long conversations.** No request came near either context limit. Hyperflare shares one KV cache across all slots, and how it behaves when that fills was not tested. Its option to extend the KV cache into host memory was not tested.
- **Speculation.** MTP and DFlash2 were not exported or run.
- **Which kernel runs during a vLLM request.** Only load and warm-up logs were read.
- **Whether the `4bit` profile's Pod sets `CUDA_DECODE_GRAPHS`.** [`CURRENT.md`](../deployments/qwen-4bit/CURRENT.md) does not record it and the Pod was not read.
- **Weight file hashes.** Only sizes were compared.
- **The gateway, tools and web search** against either inference engine on these weights.
- **A second export.** Tuned kernels are cached, so a later export should be shorter. That was not measured.
- **Hyperflare features that need `io_uring`**, which this Pod blocks.

## Where things are on the volume

| Path | What |
| --- | --- |
| `/workspace/hyperflare/restore.sh` | run once after each Pod start |
| `/workspace/hyperflare/serve.sh` | starts Hyperflare; extra arguments pass through to `flare run` |
| `/workspace/hyperflare/smoke.py` | the text and image smoke requests |
| `/workspace/vllm-trial/run-vllm.sh` | starts vLLM on the NVFP4 weights |
| `/workspace/vllm-trial/rate.sh` | times one streamed request |
| `/workspace/logs/` | install, export, start and smoke logs for both inference engines |

Only one inference engine runs at a time, since they share the GPU.
