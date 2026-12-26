#!/usr/bin/env bash
# Раздать шаблоны и страницу сравнения по сети: ./mockups/serve.sh [порт]
port="${1:-4310}"
dir="$(cd "$(dirname "$0")" && pwd)"
echo "preview   → http://$(hostname -I | awk '{print $1}'):$port/preview/"
echo "template  → http://$(hostname -I | awk '{print $1}'):$port/ux-template/"
echo "stop      → pkill -f \"http.server $port\""
exec python3 -m http.server "$port" --bind 0.0.0.0 --directory "$dir"
