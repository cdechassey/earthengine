#!/usr/bin/env bash
# Relance le stack dev : Express ~3040, FastAPI OAuth 3050, Vite ~8080 (HMR)
# (« npm run dev » utilise ./.venv pour map:oauth, cf. package.json.)
#
# Usage :
#   ./scripts/relaunch-dev.sh          # premier plan
#   ./scripts/relaunch-dev.sh --bg     # arrière-plan, log → $DEV_LOG ou /tmp/earthengine-dev.log
#
# Charge .env à la racine (export des variables pour les sous-processus).

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
cd "$ROOT" || exit 1

set -a
[[ -f .env ]] && . ./.env
set +a

PORTS="${DEV_PORTS:-3040,3050,8080}"
echo "Libération des ports (${PORTS})…"
lsof -ti:"${PORTS}" 2>/dev/null | xargs kill -9 2>/dev/null || true
sleep 1

if [[ "${1:-}" == "--bg" ]] || [[ "${1:-}" == "-d" ]]; then
  LOG="${DEV_LOG:-/tmp/earthengine-dev.log}"
  echo "npm run dev en arrière-plan → ${LOG}"
  nohup npm run dev >>"$LOG" 2>&1 &
  echo "Tail : tail -f ${LOG}"
  exit 0
fi

echo "npm run dev (Ctrl+C pour arrêter)..."
exec npm run dev
