# Kiddo Chat

A personal chat workspace using Next.js 16, React 19, TypeScript, Supabase accounts/history, and a private Qwen 4-bit service on Runpod.

```text
Browser → Next.js → authenticated Qwen gateway → private vLLM
                 → Supabase Auth and conversation history
```

The app serves one chat model, Qwen3.8-27B-4bit (model ID `4bit`, gateway alias `qwen-4bit`). Every saved conversation and answer is tagged `4bit`. Conversations tagged with any other model, and conversations or answers saved without a model tag, are dropped from the browser cache, the cloud list, cloud pages and the local outbox rather than relabeled; saved generated-image answers are dropped from history too. Browser storage keys remain stable to preserve history and preferences.

## Run locally

Use Node.js 22 or newer:

```sh
npm ci
npm run setup
npm run dev
```

Open [the local app](http://127.0.0.1:3001). Setup creates `.env.local` from `.env.example` only when absent. Configure Google sign-in and Supabase using [account setup](docs/accounts.md), then apply the [ordered database migrations](docs/cloud-history-operations.md) needed by this client. For this Windows workspace, `start-local.cmd` uses the project-local Node runtime when available and checks that dependencies are installed.

| Environment variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Public Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public client key; never a service-role key |
| `RUNPOD_4BIT_CHAT_URL` | 4-bit gateway HTTPS origin, without a path |
| `RUNPOD_4BIT_CHAT_TOKEN` | Private 4-bit chat gateway credential |
| `CHAT_DIAGNOSTICS_ENABLED` | Server diagnostics opt-in; defaults off |

Keep private credentials server-only. Configure each Vercel Production/Preview environment separately and rebuild after changing settings; local `.env.local` does not configure hosting. The public Supabase values are embedded in the client build. A missing gateway binding produces an unavailable response, with no fallback service.

For isolated sample replies, clear `RUNPOD_4BIT_CHAT_URL` and set `CHAT_PREVIEW_MODE=true`. Supabase accounts remain required. Preview replies are labeled and make no model requests; this mode is disabled in production.

## Behavior

- The workspace header shows the model's name, Qwen3.8-27B-4bit, and answers carry the same label. Requests from the browser carry no model choice; a request from an out-of-date tab that names another model is refused with a message asking to reload the page. The gateway must report the `qwen-4bit` alias before any request is sent.
- Stream, stop, retry and copy Markdown replies; search and export conversations.
- Keep multiple conversations streaming independently. Stop/Delete affect the selected conversation; sign-out closes all its requests.
- Use Google sign-in with verified live sessions and a 100-account registration cap. New conversations sync through Supabase; older browser-only conversations remain local.
- Retain up to 50 cloud conversations or 2,000,000 bytes per account. Whole oldest conversations may be evicted on save. Settings and pending saves remain in account-scoped browser storage. See [history operations and recovery](docs/cloud-history-operations.md).
- **Attach image** sends one JPEG/PNG/WebP with a chat prompt to Qwen for text understanding when its gateway advertises vision support. Attachment bytes remain in the open tab; reload/retry can require reattachment. Assistant Markdown images are suppressed; user previews remain available.
- **Web search** runs automatically on eligible text requests: the model decides whether to search, read a page or answer directly. There is no per-message switch, and requests with an attached image skip it. It is available only when the gateway reports a verified web-search model; when the gateway reports it unavailable before the reply starts, the composer says so and the model answers without search, but if search is advertised and the whole request then fails, the request returns an error and asks the user to retry; a failed page read alone can still give a completed reply that explains what could not be checked. The model's search queries and the page URLs it reads go through the gateway to the external search provider, which stays configured on the gateway only. See [web search](docs/web-search.md) and the app's [privacy page](src/app/privacy/page.tsx).

Advanced settings and request diagnostics require a server-verified account from the administrator allowlist. Regular users retain Creativity, connection status and history controls, use gateway-fitted defaults and reuse prefixes. Administrators see one set of advanced settings. Advanced settings are not saved: each page load starts from the defaults, and settings saved by an earlier version are removed. Browser preferences cannot grant administrator access.

Initial chat defaults are 102,400 context tokens, 10,240 output tokens and 4,096 safety tokens. An output budget or safety reserve left out of a request is fitted to the context budget it carries. Verified gateway capacity takes precedence. The gateway counts the served chat template and trims oldest full exchanges to fit; byte/character limits do not guarantee a token fit. Prefix reuse defaults on; turning it off isolates each request with a fresh server-generated cache salt without freeing reserved GPU memory.

The gateway defaults to two active requests and six waiting requests per process, bounded further by the Pod's engine setting. Per-account defaults are one active, one waiting and six accepted requests per minute; a separate global limit is 20 accepted requests per minute. Accepted requests consume quota even if later cancelled or failed. Queued time counts toward the timeout. Vercel's chat route retains a 300-second platform execution limit and enforces a 240-second application deadline from route entry, including authentication, validation, readiness, waiting and streaming. Shorter requested timeouts and the web-search deadline still apply. Local servers retain custom timeouts. The gateway receives the remaining budget and Stop/disconnect aborts upstream work. See the backend [quota decision](../docs/adr/0001-admit-accounts-at-the-gateway-with-frontend-verified-identity.md).

## Development checks

```sh
npm test
npm run typecheck
npm run build
node scripts/integration.mjs
```

`npm run typecheck` uses `tsconfig.typecheck.json`, which checks the source and leaves out the generated route types in the build cache folders (`.next/`, `.next-integration/`), so types left over from a deleted route cannot fail it. `npm run build` type checks with `tsconfig.build.json` (set in `next.config.ts`), which adds only the route types the build regenerates in `.next/types`, so types the dev server left behind cannot fail the build either. `tsconfig.json` is the base both extend and the one editors read.

Unit tests use mocks. Integration runs local fake authentication and model services plus a separate app on port 3002; it does not prove live GPU performance. The fixture comes from the sibling [`inference/`](../inference) folder of this repository, or set `CHAT_TEST_FIXTURE_ROOT`. By default integration uses a disposable Docker fixture (`zihan000/qwen-inference:chat-dev`, built locally from the backend). Alternatively run the fixture on the host: set `CHAT_TEST_FIXTURE_PYTHON` to a Python 3 interpreter (the fixture needs only its standard library) and `CHAT_GATEWAY_BINARY` to a Go gateway executable built from `inference/gateway` (`go build -trimpath -o chat-gateway ./cmd/chat-gateway`); the default path, `/usr/local/bin/chat-gateway`, exists only inside the Docker image. Set `CHAT_TEST_IMAGE_INPUT=true` to include vision checks.

Optional browser checks use `CHAT_TEST_PLAYWRIGHT` with an installed Playwright `index.mjs`; `CHAT_TEST_BROWSER_CHANNEL=msedge` or `chrome` selects an existing browser. `node scripts/check-assistant-images.mjs` separately verifies Markdown image suppression and CSP with local fixtures. [Database checks](docs/cloud-history-operations.md#local-postgresql-verification) apply the actual migrations to disposable local PostgreSQL semantics fixtures.

## Operations and design

- [Accounts and Google sign-in](docs/accounts.md), [branding rollout](docs/branding-rollout.md), and the app's [privacy page](src/app/privacy/page.tsx).
- [Cloud history runbook and migration order](docs/cloud-history-operations.md), [history design](../docs/adr/0002-bound-cloud-history-in-the-test-project.md), and [quota trust boundary](../docs/adr/0001-admit-accounts-at-the-gateway-with-frontend-verified-identity.md). Related decisions: [legacy anonymous history](../docs/adr/0004-never-import-legacy-anonymous-history-into-accounts.md), [retired-model histories](../docs/adr/0005-ignore-histories-of-retired-models.md), [one model and no bf16 profile](../docs/adr/0011-serve-one-model-and-remove-the-bf16-profile.md), [server-verified identity](../docs/adr/0006-trust-only-server-verified-identity-and-never-reflect-caller-input.md), [diagnostics allowlisting](../docs/adr/0007-allowlist-diagnostics-and-request-trace-fields.md), and [terminal image admission](../docs/adr/0008-treat-rejected-image-admission-as-terminal.md).
- [Request diagnostics](docs/request-diagnostics.md) and [manual responsiveness worksheet](docs/responsiveness-pilot.md).
- [Web search](docs/web-search.md).
- Inference [current runtime snapshot](../inference/deployments/qwen-4bit/CURRENT.md) and [Go gateway operations](../inference/docs/GATEWAY-GO.md).

Inference owns model startup, authenticated gateway/metrics exposure, immutable image releases, and rollback. Do not copy historical Pod endpoints or old image tags into new deployments. Deploy compatible gateways and database migrations before activating a dependent frontend; check actual target state before applying changes. Source changes and local tests do not apply hosted SQL, publish images, restart Pods or deploy the frontend.
