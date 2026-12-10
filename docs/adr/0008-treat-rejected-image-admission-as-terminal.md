# Treat rejected image admission as terminal and keep temporary read failures recoverable

Retired 2026-11-30: image generation was removed from Kiddo Chat.
Superseded by [0012](0012-draw-images-from-chat-model-written-prompts.md).

When the image backend answers 400, 403 or 404, or answers 409 or 429 before any job ID exists, the request was refused at admission and the card moves to failed. A 410 means the job result expired. Any other failure, such as a timeout or 5xx while reading an existing job, leaves the saved state unchanged, so the original job stays recoverable by the next poll or manual check.

Treating temporary read failures as terminal would orphan GPU work that is still running; treating admission refusals as retryable would resubmit work the backend has already declined.

## Consequences

A job that has a job ID is never downgraded to failed by a 409 or 429. Only an explicit new Generate action can submit again after a terminal admission failure.
