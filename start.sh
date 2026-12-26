#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

PORT="8765"
SERVER_ARGS=()

# Desteklenen kullanımlar: ./start.sh, ./start.sh 9000, ./start.sh --port 9000, ./start.sh --port=9000
while [ $# -gt 0 ]; do
  case "$1" in
    --port)
      if [ -n "$2" ]; then
        PORT="$2"
        SERVER_ARGS+=("--port" "$2")
        shift 2
      else
        shift
      fi
      ;;
    --port=*)
      PORT="${1#*=}"
      SERVER_ARGS+=("$1")
      shift
      ;;
    *)
      if [[ "$1" =~ ^[0-9]+$ ]] && [ ${#SERVER_ARGS[@]} -eq 0 ]; then
        PORT="$1"
        SERVER_ARGS+=("--port" "$1")
      else
        SERVER_ARGS+=("$1")
      fi
      shift
      ;;
  esac
done

# macOS'ta Python süreci 'Python' adıyla çalıştığı için hedef port üzerinden temiz kapat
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

python3 server.py --open "${SERVER_ARGS[@]}"
