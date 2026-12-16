#!/bin/sh
set -e

# Ensure internal-only ML key is populated (never hardcoded or logged)
if [ -z "$ML_INTERNAL_KEY" ]; then
  ML_INTERNAL_KEY="$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")"
  export ML_INTERNAL_KEY
fi

export ML_SERVICE_URL="${ML_SERVICE_URL:-http://127.0.0.1:8000}"
export PYTHONPATH="/app/ml-service"
export HOST="0.0.0.0"
export PORT="${PORT:-5000}"

# Start internal-only FastAPI ML service on loopback (never exposed publicly)
cd /app/ml-service
uvicorn src.api:app --host 127.0.0.1 --port 8000 --workers 1 &
ML_PID=$!

cleanup() {
  if kill -0 "$ML_PID" 2>/dev/null; then
    kill "$ML_PID" 2>/dev/null || true
    wait "$ML_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

# Wait briefly for ML health before launching Express (non-fatal if ML is slow; Express preserves "Prediction unavailable" fallback)
echo "[CloudEntry] Waiting for internal ML service on 127.0.0.1:8000..."
i=0
while [ "$i" -lt 25 ]; do
  if python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=2).read()" >/dev/null 2>&1; then
    echo "[CloudEntry] Internal ML service ready."
    break
  fi
  i=$((i + 1))
  sleep 1
done

# Optional idempotent first-Admin bootstrap when ADMIN_EMAIL & ADMIN_PASSWORD are provided
cd /app/server
if [ -n "$ADMIN_EMAIL" ] && [ -n "$ADMIN_PASSWORD" ]; then
  node seed/bootstrapAdmin.js || echo "[CloudEntry] Admin bootstrap skipped or deferred."
fi

# Express API listens on the platform-assigned $PORT (exec preserves PID signal forwarding)
echo "[CloudEntry] Starting NexTrial Express API on 0.0.0.0:${PORT}..."
node src/server.js &
API_PID=$!

wait "$API_PID"
EXIT_CODE=$?
cleanup
exit "$EXIT_CODE"
