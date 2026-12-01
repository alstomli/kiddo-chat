---
status: accepted
---

# Serve one model and remove the bf16 profile

Kiddo Chat no longer serves the `bf16` profile (the BF16 base plus its adapter); only the `4bit` profile is live. The repository still carried a second profile in the Chat app, the gateway, the launcher, the deploy tooling and Monitoring, and several defaults still meant bf16. We remove the second profile. Kiddo Chat serves one model, the 4-bit base, with one profile and no adapter. Chats saved under bf16 and chats saved before model tags existed are deleted from browsers and from cloud history, and the database accepts only `4bit` from then on. The Pod keeps `MODEL_PROFILE=4bit` only so that older images, which default to `bf16`, still start the 4-bit model when rolled back to. The launcher and gateway no longer read it.

This supersedes [ADR 0009](0009-int4-w4a16-for-4bit-profile.md), whose second profile and BF16 fallback no longer exist. It supersedes the BF16 and adapter parts of [ADR 0001](0001-admit-accounts-at-the-gateway-with-frontend-verified-identity.md), [ADR 0002](0002-bound-cloud-history-in-the-test-project.md) and [ADR 0006](0006-trust-only-server-verified-identity-and-never-reflect-caller-input.md). It also supersedes [ADR 0005](0005-ignore-histories-of-retired-models.md)'s rule that untagged history is BF16 and is kept: untagged history is now dropped, and nothing is relabeled.

## Considered Options

- **Keeping bf16 history and hiding it in the Chat app.** Rejected: hidden rows still count against each account's 50 conversations and 2,000,000 bytes, can push visible 4-bit chats out by eviction, and fill list pages with rows the client throws away.
- **Relabeling untagged history as `4bit`.** Rejected: it was written under BF16, and showing an answer under a model that did not write it is what ADR 0005 exists to prevent.
- **Deleting the `MODEL_PROFILE` setting from the Pod now.** Rejected: every published image defaults to `bf16`, so rolling back would start a model we no longer serve.

## Consequences

- The Chat app ships first and the gateway after it. The new Chat app accepts health and trace payloads with and without the adapter fields, so the two deploy separately.
- A request that names the bf16 model or carries `useAdapter` is refused with a message asking the user to reload the page.
- One migration deletes the bf16 and untagged rows, writes a deletion tombstone for each, and makes the payload cleaner accept only `4bit`. Merging does not apply it; the owner backs up the database and runs it after the new Chat app is live. An older tab that later saves a bf16 or untagged chat is rejected, and that chat stays local in that browser.
- A 4-bit conversation that contains a generated-image answer from the retired image feature is kept, not deleted; the owner decided this on 2026-12-01. Those answers came from the image model, not from bf16, and are already dropped on parse ([ADR 0005](0005-ignore-histories-of-retired-models.md)), so deleting the row would remove a user's whole 4-bit conversation for an answer the Chat app never shows. The migration's delete and the Chat app's model check therefore skip generated-image answers. The hidden image metadata in a kept row still counts toward that account's storage limit.
- The `4bit` series keeps the `profile="4bit"` label in Monitoring, so history before and after stays one series. The `RUNPOD_4BIT_*` settings and the `qwen-4bit` alias keep their names.
- Hosted bf16 leftovers (Pods, volumes, settings, image tags) are cleaned up by the owner by hand.
