#!/usr/bin/env bash
# One-command HeatGuard demo: API + React dashboard.
#   scripts/run_demo.sh           # start both servers (deps already installed)
#   scripts/run_demo.sh --setup   # install Python + web deps first, then start
set -euo pipefail
cd "$(dirname "$0")/.."

API_PORT="${API_PORT:-8000}"
WEB_PORT="${WEB_PORT:-5173}"

if [[ "${1:-}" == "--setup" ]]; then
  echo "==> Installing Python package + deps"
  pip install -e . -q && pip install -r requirements.txt -q
  echo "==> Installing web deps"
  ( cd web && npm install )
fi

echo "==> Caching datasets (Open-Meteo; skips if already cached)"
heatguard fetch-datasets

echo "==> Starting API on http://localhost:${API_PORT}"
# Synthetic boundary secrets for local use only; the API will not boot without them.
eval "$(python3 scripts/dev_env.py)"
python3 -m uvicorn heatguard.api:app --port "${API_PORT}" > /tmp/heatguard_api.log 2>&1 &
API_PID=$!
trap 'kill ${API_PID} 2>/dev/null || true' EXIT

# wait for the API process (liveness); readiness is separate for orchestrators
for _ in $(seq 1 60); do
  curl -sf "http://localhost:${API_PORT}/health/live" >/dev/null 2>&1 && break
  if ! kill -0 "${API_PID}" 2>/dev/null; then
    echo "    The API stopped while starting. Last lines of /tmp/heatguard_api.log:"
    tail -n 5 /tmp/heatguard_api.log
    exit 1
  fi
  sleep 0.5
done
echo "    API live: $(curl -s "http://localhost:${API_PORT}/health/live" || echo 'not up — see /tmp/heatguard_api.log')"
echo "    API ready: $(curl -s "http://localhost:${API_PORT}/health/ready" || echo 'not ready')"

echo "==> Starting dashboard on http://localhost:${WEB_PORT}/dashboard/  (Ctrl-C to stop both)"
echo "    (CLI alternative:  heatguard demo dubai   |   heatguard roi riyadh)"
cd web
VITE_API_BASE="http://localhost:${API_PORT}" npm run dev -- --port "${WEB_PORT}"
