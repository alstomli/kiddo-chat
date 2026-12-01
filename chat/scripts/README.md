# Check scripts

Node scripts that exercise the chat app and its history database. Run from the repository root. None of them contact hosted Supabase, a model provider or a deployment; they use local fixtures only. `npm test` and `npm run typecheck` do not run them.

Browser checks need Playwright. Set `CHAT_TEST_PLAYWRIGHT` to the absolute path of an installed Playwright `index.mjs` (without it, `playwright-core` is imported). `CHAT_TEST_BROWSER_CHANNEL=msedge` or `chrome` selects an installed browser. `CHAT_TEST_SCREENSHOT_DIR` overrides where screenshots are written.

## integration.mjs

Starts the app against fixtures and runs the HTTP protocol, account, quota and queue checks, then calls the other `check-*` modules below when their environment is set.

- `CHAT_TEST_FIXTURE_PYTHON`: Python executable with `httpx`, `fastapi` and `uvicorn` for the fake model; without it the Docker fixture is used. Required for the image input check.
- `CHAT_TEST_FIXTURE_ROOT`, `CHAT_TEST_WEBPACK`, `CHAT_TEST_IMAGE_INPUT`, `CHAT_TEST_BROWSER_QUOTAS_ONLY`: optional switches for the fixture location, bundler, image input check and browser-quota-only runs.
- With `CHAT_TEST_PLAYWRIGHT` set, it also runs `check-accounts`, `check-cloud-history` and `check-browser-timings`, pausing 60 seconds between them so the gateway's global rate window expires.

## Modules called by integration.mjs

- `check-accounts.mjs`: sign-in creates an account for a new Google identity; the external auth fixture validates PKCE.
- `check-cloud-history.mjs`: UI transport checks against the external auth and history HTTP fixture: admission when full, cross-profile refresh, and outbox retry after a history outage.
- `check-browser-timings.mjs`: real-renderer checks of concurrent streams, queue promotion on Stop, and per-reply timings.
- `check-image-input.mjs`: image input against the BF16 gateway fixture.
- `auth-test-fixture.mjs`: external HTTP fixture emulating the OAuth redirect/code boundary with a one-use PKCE challenge. App code always uses the real Supabase SDK.

## Standalone scripts

- `check-adapter-toggle.mjs`: run against a local app connected to `chat_test_fixture.py` in adapter mode. Needs `CHAT_ADAPTER_TEST_COOKIE` (a verified fixture account session cookie); `CHAT_ADAPTER_TEST_BASE` defaults to `http://127.0.0.1:3003` and must be local.
- `check-assistant-images.mjs`: real auth SDK, API proxy and UI with fake auth and a streamed gateway. Verifies Markdown image suppression and CSP, once with CSP bypassed to prove the renderer itself blocks requests. Run `CHAT_TEST_PLAYWRIGHT=/absolute/path/to/playwright/index.mjs node scripts/check-assistant-images.mjs`.
- `check-web-search.mjs`: local browser fixture, no live model or provider.
- `check-history-sql.mjs`: applies the actual migrations to PGlite. `CHAT_TEST_PGLITE` accepts the absolute path of its `dist/index.js` (without it, `@electric-sql/pglite` is imported).
- `check-history-concurrency.mjs`: concurrent sessions on a disposable local PostgreSQL cluster. Requires `CHAT_TEST_POSTGRES_DISPOSABLE=true`; optional `CHAT_TEST_PG` (absolute path to the `pg` module), `CHAT_TEST_POSTGRES_PORT` (default 55439) and `CHAT_TEST_POSTGRES_EVIDENCE` (file to write the evidence JSON to). It creates and drops its own database.
- `check-history-release.mjs`: release checks, using `--build-dir .next`, `--prepare <dir>` or `--verify-package <dir>`. `--prepare` packages committed blobs only and refuses a dirty tree. See `docs/cloud-history-operations.md`.
- `setup.mjs`: `npm run setup`; creates `.env.local` from `.env.example` if missing. Not a check.
