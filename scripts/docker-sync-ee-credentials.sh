#!/usr/bin/env bash
# Copie ~/.config/earthengine/credentials vers .docker-ee-credentials/ (volume Docker).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
SRC="${HOME}/.config/earthengine/credentials"
DEST_DIR="${ROOT}/.docker-ee-credentials"
DEST="${DEST_DIR}/credentials"
if [[ ! -f "$SRC" ]]; then
  echo "Fichier introuvable : $SRC" >&2
  echo "Lance d’abord : npm run ee:oauth (ou earthengine authenticate)" >&2
  exit 1
fi
mkdir -p "$DEST_DIR"
cp -f "$SRC" "$DEST"
chmod 600 "$DEST" 2>/dev/null || true
echo "Synchronisé : $SRC -> $DEST"
