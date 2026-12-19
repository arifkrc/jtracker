#!/usr/bin/env bash
cd "$(dirname "$0")"
pkill -f "python3.*server.py" 2>/dev/null || true
sleep 0.3
python3 server.py --open
