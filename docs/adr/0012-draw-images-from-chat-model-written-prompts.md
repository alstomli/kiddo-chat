---
status: accepted
---

# Draw images from prompts the chat model writes, through an endpoint Kiddo Chat does not own

Supersedes the retired [0003](0003-generate-images-with-flux2-dev-behind-a-dedicated-backend.md) and [0008](0008-treat-rejected-image-admission-as-terminal.md).

People ask for pictures in ordinary conversation on the `4bit` profile. The chat model decides that a message is an image request by calling a `generate_image` tool in the gateway, and writes the image prompt itself from the whole conversation; an attached photo is described in words, never sent to the image model. The gateway ends its reply with a short line and the image prompt, and never talks to RunPod. The Next.js server submits the image prompt to the FLUX.1-dev endpoint `flux_dev_worker_v2`, owned by the separate RunPodSLSProj project, and the browser polls a Next.js status route until the picture arrives. The endpoint is used unchanged, including its always-loaded jianzhi paper-cut adapter.

Picture bytes are never stored. Cloud history keeps the image prompt, size and a seed that the Next.js server chooses before submitting; **Show again** draws the same picture again from them. There are no usage limits and no content rules: Kiddo Chat is for adults, and the endpoint's two-worker cap bounds spend.

## Considered Options

- **The gateway does it all inside the chat reply.** One component, and the RunPod key stays on the Pod. Rejected: a cold FLUX worker can take up to 900 s to start, longer than the chat route's 300 s limit, so finished and paid-for pictures would be lost; the stream would also hold a chat slot for minutes and carry megabytes of base64.
- **The gateway submits and reports status; Vercel only relays.** Keeps every RunPod credential on RunPod. Rejected for now: more code than calling RunPod from Next.js, and a restricted key limits the same risk.
- **Next.js submits and the browser polls.** Short requests, no time limit on the wait, a dropped connection loses nothing. Chosen.
- **An explicit Create image mode** (as in 0003). Rejected: the user wanted the chat model to recognise the request and write the prompt.
- **Storing picture bytes** in Supabase Storage or browser IndexedDB. Rejected as too much work for the value; regenerating from prompt and seed is enough.

## Consequences

- Vercel holds a RunPod API key server-side. It must be a restricted key with access to `flux_dev_worker_v2` only.
- Kiddo Chat's image traffic shares the endpoint's two workers with RunPodSLSProj and bypasses RunPodSLSProj's own job limits.
- The adapter may tint every picture toward a paper-cut look; the chat model may use the trigger words "jianzhi style" when someone asks for paper-cut.
- Image-to-image editing (for example FLUX.1 Kontext) needs changes in RunPodSLSProj and is a separate decision.
- **Show again** spends one GPU run each time. Nothing retries on its own.
- A message saved before the image model accepted its job has no seed. **Show again** then lets the server choose one and saves it, so that picture may differ from the one first asked for.
