# Where Kiddo Chat is hosted

One section per hosted service: what runs there, where it is served, how it gets its code, and what a merge to `main` does to it. Settings, versions and the current Pod are not listed here, because they change; read them from the service itself, or from the page each section names.

Only the Chat app deploys on merge. Inference and Monitoring change only when someone runs a workflow or changes the hosted service.

## Vercel: the Chat app

- **What runs:** the Next.js Chat app from `chat/`.
- **Where:** project `qwen-chat` in team `alstomlis-projects`, served at `kiddo-chat-zh.vercel.app`; `qwen38-chat-zh.vercel.app` redirects to it.
- **Code:** Vercel's Git integration builds `chat/` from `alstomli/kiddo-chat`. A push to a branch builds a Preview deployment; a push to `main` builds and promotes Production. A failing build leaves Production on the previous deployment.
- **A merge to `main`:** redeploys the Chat app with the merged `chat/` code. It changes nothing outside `chat/` and no hosted setting.

## Runpod: Inference

- **What runs:** one Pod serves the 4-bit model with vLLM and the chat gateway from `inference/`. The Chat app also calls a separate Runpod serverless endpoint to draw pictures (ADR 0012).
- **Where:** the Pod's chat gateway is served at `https://<pod>-8001.proxy.runpod.net` and its metrics relay at `https://<pod>-8889.proxy.runpod.net`. The current Pod is recorded in `inference/deployments/qwen-4bit/CURRENT.md`.
- **Code:** the Pod runs a published Inference image. The image changes only through the manual workflow `.github/workflows/deploy.yml` or `inference/scripts/deploy-runpod.py`.
- **A merge to `main`:** changes no Pod. Moving the Pod: follow [Pod migration](../inference/docs/POD-MIGRATION.md).

## Docker Hub: published images

- **What it holds:** the Inference images, and the Monitoring images for Prometheus and Grafana.
- **Where:** the public repository `zihan000/qwen-inference`.
- **Code:** Inference images come only from the manual workflow `.github/workflows/release.yml`, run on `main`. Monitoring images are built and pushed by hand from `prometheus/` and `grafana/`.
- **A merge to `main`:** publishes nothing.

## Railway: Monitoring

- **What runs:** Prometheus, which scrapes the Pod's metrics relay, and Grafana, which shows the dashboards.
- **Where:** project `easygoing-heart`, environment `production`, services `prometheus` and `grafana`. Grafana is served at `grafana-production-5c5e.up.railway.app`; Prometheus has no public address.
- **Code:** each service runs a published Monitoring image; neither builds from the repository. Grafana dashboards live in Grafana's database and change through Grafana. See `prometheus/README.md` and `grafana/README.md`.
- **A merge to `main`:** changes neither service.

## Supabase: accounts and chat history

- **What runs:** Google sign-in, accounts and cloud chat history for the Chat app.
- **Where:** project `alstomli's Project` (ref `ykoziqgafuxdjrtjxuel`).
- **Code:** the schema comes from `chat/supabase/migrations/`, applied by hand in order. See `chat/docs/accounts.md` and `chat/docs/cloud-history-operations.md`.
- **A merge to `main`:** applies no migration.

## GitHub environment `prod`

- **What it is:** the target environment of the deploy workflow, on `alstomli/kiddo-chat`. It holds that workflow's variables and secrets and runs no code of its own.
- **A merge to `main`:** changes nothing in it and starts no deploy.
