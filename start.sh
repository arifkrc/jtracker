#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
PORT="${1:-8765}"
if [[ "$1" == "--"* ]]; then
  PORT="8765"
fi
# macOS'ta Python süreci 'Python' adıyla çalıştığı için port üzerinden temiz kapat
PIDS=$(lsof -ti tcp:"$PORT" 2>/dev/null || true)
if [ -n "$PIDS" ]; then
  kill $PIDS 2>/dev/null || true
  sleep 0.4
  PIDS=$(lsof -ti tcp:"$PORT" 2>/dev/null || true)
  if [ -n "$PIDS" ]; then
    kill -9 $PIDS 2>/dev/null || true
    sleep 0.2
  fi
fi
python3 server.py --open "$@"
