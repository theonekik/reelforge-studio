#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  echo "Error: ffmpeg and ffprobe are required. Install them with: brew install ffmpeg" >&2
  exit 1
fi

if [ ! -x .venv/bin/python ]; then
  echo "Setting up Python environment..."
  python3 -m venv .venv
  .venv/bin/python -m pip install -q --upgrade pip
  .venv/bin/python -m pip install -q -r requirements.txt
fi

if [ ! -f frontend/dist/index.html ]; then
  if ! command -v npm >/dev/null 2>&1; then
    echo "Error: Node.js / npm is required to build the frontend UI on first run." >&2
    exit 1
  fi
  echo "Building Studio frontend..."
  (cd frontend && npm install --no-audit --no-fund && npm run build)
fi

HOST="${REELFORGE_HOST:-127.0.0.1}"
PORT="${REELFORGE_PORT:-8765}"
URL="http://${HOST}:${PORT}"
echo "Starting ReelForge Studio at $URL"
(sleep 1.2 && open "$URL" >/dev/null 2>&1 || true) &
exec .venv/bin/python -m uvicorn server.app:app --host "$HOST" --port "$PORT"
