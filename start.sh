#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
# Eski çalışan JiraNote sunucusu varsa temiz şekilde kapatıp güncelini başlat
pkill -f "python3.*server.py" 2>/dev/null || true
sleep 0.3
python3 server.py --open "$@"
