#!/usr/bin/env bash
set -euo pipefail

HOST="${HOST:-0.0.0.0}"
set +u
PASEO_PORT="${PASEO_PORT:-5173}"
set -u

echo "Starting application on ${HOST}:${PASEO_PORT}"
exec npm run dev -- --host "$HOST" --port "$PASEO_PORT"
