#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIST="$SCRIPT_DIR/lidar_hd_copc_urls.txt"
DEST="$SCRIPT_DIR/data/lidar_hd_copc"
mkdir -p "$DEST"
echo "Liste : $LIST"
echo "Destination : $DEST"
while IFS= read -r line || [[ -n "$line" ]]; do
  [[ "$line" =~ ^# ]] && continue
  [[ -z "${line// }" ]] && continue
  fname=$(basename "$line")
  printf '→ %s\n' "$fname"
  curl -fsSL -C - --retry 3 -o "$DEST/$fname" "$line"
done < "$LIST"
echo "Terminé ($DEST)."
