# Kiddo Chat

A personal chat product with self-hosted Qwen3.8-27B serving on RunPod, kept as a learning project. People use the Chat app, which talks to Inference, and Monitoring watches the serving side.

## Language

### Product

**Kiddo Chat**:
The whole product: the Chat app, Inference and Monitoring together.
_Avoid_: Qwen chat stack, hub, Qwen Chat

**Chat app**:
The web app people use to hold conversations.
_Avoid_: frontend, qwen-chat

**Inference**:
Model serving on the Pods, including the gateway that fronts them.
_Avoid_: server, backend

**Monitoring**:
Prometheus and Grafana together, watching the Pod.


### Models

**Inference engine**:
The software on a Pod that loads the weights and generates text: vLLM today. The gateway is not part of it.
_Avoid_: engine (alone), serving engine, runtime, model server

**Profile**:
The named serving configuration of the model: `4bit`, the only one. It has its own Pod, alias and limits.
_Avoid_: backend, variant, mode, engine

**4-bit base**:
The INT4-quantized Qwen3.8-27B weights served by the `4bit` profile.
_Avoid_: quantized model, AWQ model, small model, 4-bit model

**Context limit**:
The most tokens one request to a profile can hold. It is set on the profile's Pod and shared by everyone using that profile.
_Avoid_: context window, max length

**Context budget**:
How much of the context limit one person's requests may use. It is never above the context limit, and when a conversation outgrows it, the oldest exchanges are left out.
_Avoid_: token limit, context size

**Alias**:
The model name a client asks for, mapping to the 4-bit base.
_Avoid_: model ID, model name, served name

### Images

**Image request**:
What a person asks for in a conversation when they want a picture, in their own words.
_Avoid_: image prompt, generation request

**Image prompt**:
The text the chat model writes from an image request and hands to the image model.
_Avoid_: rewritten prompt, FLUX prompt, enhanced prompt

**Image model**:
The text-to-image model (FLUX.1-dev) that draws a picture from an image prompt. It is not a profile.
_Avoid_: FLUX backend, image server, image profile

### Operations

**Acceptance**:
The fixed set of known-answer request waves a profile must pass on its Pod before it takes user traffic.
_Avoid_: smoke test, QA, verification, benchmark

**Wave**:
One batch of concurrent acceptance requests sharing an input shape (short, medium, mixed or near-context).
_Avoid_: round, batch, test case
