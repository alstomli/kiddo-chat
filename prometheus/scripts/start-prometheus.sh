#!/bin/sh
set -eu
: "${RUNPOD_METRICS_TOKEN:?Set the private metrics token in Railway variables}"
four_bit_pod="${RUNPOD_4BIT_POD_ID:-}"
bf16_pod="${RUNPOD_BF16_POD_ID:-}"
check_pod_id() {
  case "$2" in
    *[!a-z0-9]*)
      echo "Set $1 to a bare Pod ID, without a hostname, scheme or port." >&2
      exit 1 ;;
  esac
}
check_pod_id RUNPOD_4BIT_POD_ID "$four_bit_pod"
check_pod_id RUNPOD_BF16_POD_ID "$bf16_pod"
if [ -z "$four_bit_pod$bf16_pod" ]; then
  echo 'Set RUNPOD_4BIT_POD_ID or RUNPOD_BF16_POD_ID to a Pod ID.' >&2
  exit 1
fi
umask 077
printf '%s' "$RUNPOD_METRICS_TOKEN" > /tmp/metrics-token
cat > /tmp/prometheus.yml <<EOF
global:
  scrape_interval: 15s
EOF
cat >> /tmp/prometheus.yml <<EOF
scrape_configs:
  - job_name: vllm
    scheme: https
    scrape_timeout: 12s
    authorization:
      type: Bearer
      credentials_file: /tmp/metrics-token
    static_configs:
EOF
write_profile_target() {
  [ -n "$2" ] || return 0
  cat >> /tmp/prometheus.yml <<EOF
      - targets:
          - "$2-8889.proxy.runpod.net"
        labels:
          profile: "$1"
EOF
}
write_profile_target 4bit "$four_bit_pod"
write_profile_target bf16 "$bf16_pod"
exec /bin/prometheus \
  --config.file=/tmp/prometheus.yml \
  --web.listen-address="[::]:${PORT:-9090}" \
  --storage.tsdb.path=/prometheus \
  --storage.tsdb.retention.time="${METRICS_RETENTION_TIME:-7d}" \
  --storage.tsdb.retention.size="${METRICS_RETENTION_SIZE:-512MB}"
