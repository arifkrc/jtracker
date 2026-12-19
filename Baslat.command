#!/usr/bin/env bash
cd "$(dirname "$0")"
PIDS=$(lsof -ti tcp:8765 2>/dev/null || true)
if [ -n "$PIDS" ]; then
  kill $PIDS 2>/dev/null || true
  sleep 0.4
  PIDS=$(lsof -ti tcp:8765 2>/dev/null || true)
  if [ -n "$PIDS" ]; then
    kill -9 $PIDS 2>/dev/null || true
    sleep 0.2
  fi
fi
python3 server.py --open
