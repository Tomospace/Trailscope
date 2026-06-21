#!/usr/bin/env bash
# Spustí lokální server pro ride-app.
set -e
cd "$(dirname "$0")"
PORT="${1:-8765}"
echo "Spouštím ride-app na http://localhost:${PORT}/"
exec python3 server.py "$PORT"
