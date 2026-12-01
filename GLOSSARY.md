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

**Profile**:
The named serving configuration of the model: `4bit`, the only one. It has its own Pod, alias and limits.
_Avoid_: backend, variant, mode, engine

**4-bit base**:
The INT4-quantized Qwen3.8-27B weights served by the `4bit` profile.
_Avoid_: quantized model, AWQ model, small model, 4-bit model

**Alias**:
The model name a client asks for, mapping to the 4-bit base.
_Avoid_: model ID, model name, served name

### Operations

**Acceptance**:
The fixed set of known-answer request waves a profile must pass on its Pod before it takes user traffic.
_Avoid_: smoke test, QA, verification, benchmark

**Wave**:
One batch of concurrent acceptance requests sharing an input shape (short, medium, mixed or near-context).
_Avoid_: round, batch, test case
