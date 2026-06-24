#!/usr/bin/env bash
# start-cloud-proxy.sh — start the local skill/MCP proxy and launch the Copilot CLI
# Usage: REMOTE_SHIM_URL=https://... bash scripts/start-cloud-proxy.sh
#
# Starts local-proxy.js on port 7777, sets COPILOT_MC_BASE_URL to point at it,
# then launches gh copilot -- --experimental --cloud.
# Ctrl-C stops both the proxy and the CLI.

set -euo pipefail

if [[ -z "${REMOTE_SHIM_URL:-}" ]]; then
  echo "REMOTE_SHIM_URL is required" >&2
  exit 1
fi

LOCAL_PROXY_PORT="${LOCAL_PROXY_PORT:-7777}"
PROXY_PID=""

cleanup() {
  if [[ -n "${PROXY_PID}" ]] && kill -0 "${PROXY_PID}" 2>/dev/null; then
    kill "${PROXY_PID}" 2>/dev/null || true
    wait "${PROXY_PID}" 2>/dev/null || true
  fi
}

trap cleanup EXIT SIGINT SIGTERM

node shim/local-proxy.js &
PROXY_PID=$!

export COPILOT_MC_BASE_URL="http://localhost:${LOCAL_PROXY_PORT}"
gh copilot -- --experimental --cloud "$@"