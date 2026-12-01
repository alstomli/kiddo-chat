# Where Kiddo Chat is hosted

One row per hosted service: what runs there, how it gets its code, and what a merge to `main` does to it. Settings are listed by name only. **Write-only** marks a setting whose value no tool reads back; it is changed by entering a new value. Settings that [Pod migration](../inference/docs/POD-MIGRATION.md) lists (the Pod IDs and the per-profile chat URLs) are described there and only named here.

Only the Chat app deploys on merge. Inference and Monitoring change only when someone runs a workflow or changes a hosted setting.

## Vercel: the Chat app

- **Project:** `qwen-chat` in team `alstomlis-projects`. Production domain `kiddo-chat-zh.vercel.app`; `qwen38-chat-zh.vercel.app` redirects to it.
- **Code:** Vercel's Git integration builds `chat/` (the project's root directory) from `alstomli/kiddo-chat`. Every push to a branch builds a Preview deployment; a push to `main` builds and promotes Production. A failing Next.js build (type errors included) leaves Production on the previous deployment.
- **A merge to `main`:** redeploys the Chat app with the merged `chat/` code and the Production settings as they stand. It leaves Vercel settings, the Supabase schema and everything outside `chat/` untouched.
- **Settings (Production; Preview holds values only for a few named branches):**
  - Read by the app: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `CHAT_DIAGNOSTICS_ENABLED`, and write-only `RUNPOD_4BIT_CHAT_URL`, `RUNPOD_4BIT_CHAT_TOKEN`, `RUNPOD_BF16_CHAT_URL`, `RUNPOD_BF16_CHAT_TOKEN`, `CHAT_PREVIEW_MODE`. The chat URLs and tokens: see Pod migration. Meanings: `chat/.env.example`.
  - From the shared-password release, read by nothing in `chat/src`: write-only `CHAT_PASSWORD`, `SESSION_SECRET`, `RUNPOD_CHAT_URL`, `RUNPOD_CHAT_TOKEN`, `MODEL_NAME`.
  - From the removed image generation feature, read by nothing in `chat/src`, to be deleted: `FLUX_IMAGE_API_URL`, write-only `FLUX_IMAGE_API_KEY`.

### Change the Vercel Git connection

No connector tool changes it; the user does it in the dashboard.

1. Make sure the Vercel GitHub App can see the repository: GitHub → Settings → Applications → Vercel → Configure → Repository access includes `alstomli/kiddo-chat`.
2. In Vercel, open project `qwen-chat` → Settings → Git → **Disconnect**.
3. **Connect Git Repository** → GitHub → pick the repository.
4. Settings → Build and Deployment → **Root Directory** is `chat`. Production branch (Settings → Environments → Production) is `main`.
5. Push to `main` (or redeploy) and check that the new Production deployment names the expected repository and commit.

## Railway: Monitoring

- **Project:** `easygoing-heart`, environment `production`, services `prometheus` and `grafana`. Grafana's public site is `grafana-production-5c5e.up.railway.app`; Prometheus has no public domain.
- **Code:** each service runs a published image by tag from `zihan000/qwen-inference` (see the next section); neither builds from the repository. `prometheus` also runs `prometheus/scripts/start-prometheus.sh` from the variable `PROMETHEUS_STARTUP_SCRIPT` through a custom start command (`prometheus/README.md`).
- **A merge to `main`:** changes neither service. A merged `prometheus/` or `grafana/` change reaches Railway only when someone publishes a new image and sets its tag in the service's Source, or copies the merged startup script into `PROMETHEUS_STARTUP_SCRIPT`, and then deploys the service. Grafana dashboards live in Grafana's database and change through Grafana, not through `grafana/dashboards/`.
- **Settings:** variable values are readable with the Railway tools, including the secrets, so read names from the service config instead.
  - `prometheus`: `RUNPOD_4BIT_POD_ID`, `RUNPOD_BF16_POD_ID` (see Pod migration), `RUNPOD_METRICS_TOKEN` (secret), `PROMETHEUS_STARTUP_SCRIPT`, `METRICS_RETENTION_TIME`, `METRICS_RETENTION_SIZE`, `PORT`, `RAILWAY_RUN_UID`. Meanings: `prometheus/README.md`. Left from the removed image generation feature, ignored by the current startup script, to be deleted: `FLUX2_METRICS_TARGET`, `FLUX2_METRICS_TOKEN` (secret), `FLUX2_ALERT_RULES`.
  - `grafana`: `GF_SECURITY_ADMIN_USER`, `GF_SECURITY_ADMIN_PASSWORD` (secret), `GF_SERVER_ROOT_URL`, `GF_SERVER_HTTP_PORT`, `GF_SECURITY_COOKIE_SECURE`, `GF_AUTH_ANONYMOUS_ENABLED`, `GF_USERS_ALLOW_SIGN_UP`, `PROMETHEUS_URL`, `PORT`, `RAILWAY_RUN_UID`. Meanings: `grafana/README.md`.

## Docker Hub: published images

- **Repository:** `zihan000/qwen-inference`, public. Inference images carry version tags (`0.22.0`); Monitoring images carry `prometheus-<version>` and `grafana-<version>` tags.
- **Code:** Inference images come only from the manual workflow `.github/workflows/release.yml` (**Build and publish release**), run on `main` with a new version; it builds `inference/`, runs its tests in the image and pushes the tag. Monitoring images are built and pushed by hand from `prometheus/` or `grafana/`.
- **A merge to `main`:** publishes nothing. The release workflow refuses a version tag that already exists.
- **Settings:** repository secrets `DOCKER_USERNAME` and `DOCKER_PASSWORD` (both write-only), used by the release workflow.

## Runpod: Inference Pods

- **Pods:** one Pod per profile, `4bit` and `bf16`. Each profile's current Pod, image digest and release are recorded in `inference/deployments/qwen-<profile>/CURRENT.md`.
- **Code:** a Pod runs a published Inference image by digest. The image changes only through the manual workflow `.github/workflows/deploy.yml` (**Deploy or roll back Runpod image**), run on `main` with a profile and an image digest, or through `inference/scripts/deploy-runpod.py`. The deploy restores the previous image when its checks fail.
- **A merge to `main`:** changes no Pod. Moving a profile to another Pod: follow Pod migration.
- **Settings:** each Pod's environment variables (`MODEL_PROFILE`, `SERVED_MODEL_NAME`, the `CHAT_*` and `METRICS_*` switches, `JUPYTER_ENABLED` and the engine limits), readable with the Runpod tools' Pod listing; write-only `JUPYTER_PASSWORD` and `TAVILY_API_KEY`. A deploy keeps them, and `deploy-runpod.py copy-env` copies them to another Pod. The chat and metrics tokens live as files on the Pod's volume (see Pod migration).

## Supabase: accounts and chat history

- **Project:** `alstomli's Project` (ref `ykoziqgafuxdjrtjxuel`), the one the Chat app's `NEXT_PUBLIC_SUPABASE_URL` names. It holds Google sign-in, accounts and cloud chat history.
- **Code:** the schema comes from `chat/supabase/migrations/`, applied by hand in order (SQL editor); the project records no migration history, so read the schema itself to see what is applied. `chat/docs/accounts.md` and `chat/docs/cloud-history-operations.md` give the order.
- **A merge to `main`:** applies no migration and changes no Supabase setting.
- **Settings:** the Google provider's client ID and write-only client secret, enabled sign-in providers and auth rate limits, all in the Supabase dashboard (`chat/docs/accounts.md`).

## GitHub environment `prod`

- **What it is:** the target environment for the deploy workflow. It has no protection rules or branch policy; both workflows check for `main` themselves.
- **Code:** it holds settings only. Both manual workflows and the pull-request checks run from the repository on GitHub-hosted runners.
- **A merge to `main`:** changes no setting and starts no deploy.
- **Settings:**
  - Variables: `RUNPOD_4BIT_POD_ID`, `RUNPOD_BF16_POD_ID` (see Pod migration), and `RUNPOD_POD_ID`, which no workflow reads.
  - Secrets (write-only): `RUNPOD_API_KEY`, `RUNPOD_4BIT_CHAT_TOKEN`, `RUNPOD_BF16_CHAT_TOKEN`, `TAVILY_API_KEY`, and `RUNPOD_CHAT_TOKEN`, which no workflow reads. The deploy workflow also reads `RUNPOD_METRICS_TOKEN`; while it is unset, the deploy skips its metrics check.
