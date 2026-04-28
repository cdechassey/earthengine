#!/usr/bin/env bash
# Charger .env puis exécuter : ./scripts/ee-shell.sh sentinel2_foret_densite.js
cd "$(dirname "$0")/.." || exit 1
set -a
[ -f .env ] && . ./.env
set +a
exec node scripts/ee-run.js "$@"
