# LLM Prometheus

Local/CI checks:

```sh
python scripts/test_start_prometheus.py
promtool check config --syntax-only prometheus.example.yml
```

Set `PROMTOOL` to the binary path to additionally validate each successfully
rendered runtime config. POSIX CI verifies credential-file permissions; Windows
can exercise rendering with Git Bash but does not assert POSIX permission bits.

Collects and stores inference and GPU metrics from the token-protected relay in
[`inference/`](../inference).
[`grafana/`](../grafana) queries these metrics.

## Files and behavior

- `Dockerfile`: extends official `prom/prometheus:v3.5.0`.
- `scripts/start-prometheus.sh`: generates runtime configuration from environment
  variables, stores the bearer token in a private temporary file, and starts
  Prometheus. It scrapes every 15 seconds with a 12-second timeout.
- `RUNPOD_4BIT_POD_ID` and `RUNPOD_BF16_POD_ID` each take a bare Pod ID. Each
  non-empty ID adds `<pod>-8889.proxy.runpod.net` to the `vllm` job with a `profile`
  label of `4bit` or `bf16`; an empty or unset ID skips that profile. A malformed
  ID, or no Pod ID at all, fails startup before any configuration is written.
- `scripts/test_start_prometheus.py` checks Pod ID rendering, invalid values, and
  credential-file privacy on a POSIX system.
- `prometheus.example.yml`: reference configuration; the image generates its
  actual configuration at startup rather than loading this example.
- `scripts/check-deployment.py`: validates a locally reachable Prometheus endpoint.

Keep the Runpod model API private. The relay on port 8889 permits only protected
metrics access. After a Pod migration, replace that profile's Pod ID variable;
retain the matching token on the Pod's persistent volume.

## Build

From this folder:

```sh
docker buildx build --platform linux/amd64 --load -t zihan000/llm-prometheus:local .
```

Choose a new release tag before publishing. Existing Railway still uses
`zihan000/qwen-inference:prometheus-0.1.1`; separating repositories does not change
the running service or its persistent metrics history.

## Railway

- Service name `prometheus`, `PORT=9090`, persistent volume `/prometheus`.
- One bare Pod ID per profile, for example `RUNPOD_4BIT_POD_ID=<4bit-pod-id>` and
  `RUNPOD_BF16_POD_ID=<bf16-pod-id>`. Both targets are in the existing `vllm` job.
  Keep both set: a profile without a Pod ID is not scraped, and with neither set
  Prometheus does not start. Each profile's current Pod is recorded only in the
  current-runtime records under `inference/deployments`.
- `RUNPOD_METRICS_TOKEN` must match each Pod's `/workspace/monitoring/metrics-token`;
  both Pods use the same token. A Pod whose relay is not running (stopped Pod or
  `METRICS_ENABLED` off) shows as down without affecting the other target.
- Defaults: `METRICS_RETENTION_TIME=7d`, `METRICS_RETENTION_SIZE=512MB`.
  The size limit covers TSDB blocks; WAL and head data also consume volume space.
- Preserve the existing `RAILWAY_RUN_UID=0` if required for volume permissions.
- No public domain or TCP proxy. Grafana connects privately to
  `http://prometheus.railway.internal:9090`.
- Health path `/-/ready`, one replica, serverless sleeping disabled.
- Existing ceilings: 0.5 vCPU and 0.5 GB RAM. They are resource limits, not a bill cap.

Cloud end-to-end verification lives in the sibling `grafana/` folder:
`python ../grafana/scripts/check-deployment.py`. Keep Prometheus private.

### Startup script

The running image remains `zihan000/qwen-inference:prometheus-0.1.1`. Its startup
code is the exact contents of `scripts/start-prometheus.sh`, supplied as the
non-secret service variable `PROMETHEUS_STARTUP_SCRIPT` with this custom start
command:

```sh
/bin/sh -c 'printf "%s" "$PROMETHEUS_STARTUP_SCRIPT" > /tmp/start-prometheus.sh && exec /bin/sh /tmp/start-prometheus.sh'
```

Merging a PR does not update the running service: set the variable to the merged
script and redeploy. The token stays in its private runtime credentials file rather
than being embedded in YAML or source. Do not clear the custom start command: the
image's built-in launcher does not read the Pod IDs.

To undo a script change, set `PROMETHEUS_STARTUP_SCRIPT` to an earlier version from
Git that reads the Pod IDs, and redeploy. Keep `/prometheus` attached to retain history.

### Pod migrations

When a profile moves to a new Pod, replace only that profile's
`RUNPOD_4BIT_POD_ID` or `RUNPOD_BF16_POD_ID` on the existing Railway Prometheus
service and redeploy. Keep the bearer token, startup script, image,
resource/retention settings and `/prometheus` volume. No change in this folder
is needed.

The new Pod produces a new `instance` label with the same `profile` label, while
previously stored series retain the old hostname. The existing Grafana Pod query
variable discovers the new target. Historical Pod options can remain visible for
time ranges containing old samples. Verify that `up` and `gpu_exporter_up` equal 1
for each profile whose Pod should be running. Stop the old Pod only after the new
application connection and monitoring pass verification.

For migration rollback, first start and verify the retained old Pod, restore only
that profile's Pod ID, and redeploy Prometheus without replacing its persistent
volume. Coordinate frontend routing and the GitHub BF16 deployment target with the
backend migration guide.

## Local Docker

Create the shared network once with `docker network create llm-monitoring`
(skip if it exists). Copy `.env.example` to `.env`, set the matching metrics token,
replace both placeholder Pod IDs (or empty the one you do not scrape),
and run `docker compose up -d --build`. The endpoint binds only to
http://127.0.0.1:9090. Run `python scripts/check-deployment.py` to validate it.

The default `PROMETHEUS_VOLUME_NAME=monitoring_prometheus-data` reuses the old
local volume if present. Override it to choose a different volume. Do not delete
the volume when retaining history. `.env` and `.secrets/` stay outside Git/images.
