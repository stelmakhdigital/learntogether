#!/bin/bash
# Restart the dev pair for UI work: API on 8789 (design seed, live UI served by vite)
# + vite dev on 4200. The teacher model comes from pi's own provider config
# (~/.pi/agent/models.json) so the dev run uses the real model, not the script.
# The key is read at launch time and never printed.
set -u
ROOT=/home/arka/CODE/learntogether

# паттерн по имени файла, а не по «tsx»: процесс живёт как `node packages/server/src/dev.ts`
pkill -f 'packages/server/src/dev.ts' 2>/dev/null
pkill -f 'tsx src/dev.ts' 2>/dev/null
pkill -f 'apps/ui/node_modules/.*vite' 2>/dev/null
sleep 2

read -r BASE MODEL KEY < <(python3 - <<'PY'
import json, os
d = json.load(open(os.path.expanduser('~/.pi/agent/models.json')))
p = d['providers']['1cat']
print(p['baseUrl'].rstrip('/'), p['models'][0]['id'], p.get('apiKey', ''))
PY
)
if [ -z "$MODEL" ]; then echo "модель не найдена в ~/.pi/agent/models.json" >&2; exit 1; fi
printf 'учитель: %s @ %s (ключ %s)\n' "$MODEL" "${BASE%/*}" "$([ -n "$KEY" ] && echo задан || echo пуст)"

( cd "$ROOT/packages/server" \
  && LTH_DB="$ROOT/data/design.db" LTH_PORT=8789 LTH_UI_DIST=/nonexistent \
     LTH_MODEL_BASE="$BASE" LTH_MODEL="$MODEL" LTH_MODEL_KEY="$KEY" \
     setsid nohup npx tsx src/dev.ts >/tmp/lth-8789.log 2>&1 </dev/null & )
( cd "$ROOT/apps/ui" && setsid nohup npx vite --port 4200 >/tmp/vite-4200.log 2>&1 </dev/null & )

for _ in $(seq 1 20); do curl -sf http://127.0.0.1:8789/health >/dev/null && break; sleep 1; done
for _ in $(seq 1 25); do curl -sf http://127.0.0.1:4200/ >/dev/null && break; sleep 1; done
grep -o 'LTH_READY.*' /tmp/lth-8789.log | tail -1 | sed 's/token=.*/token=<в логе>/'
echo "ui: http://127.0.0.1:4200 · api: http://127.0.0.1:8789"
