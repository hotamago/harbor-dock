#!/usr/bin/env bash
# Produce an extensions.gnome.org-ready zip in the repo root.
set -euo pipefail
cd "$(dirname "$0")/.."
UUID=$(node -p "require('./data/metadata.json').uuid")
node tools/build.mjs
OUT="$PWD/$UUID.shell-extension.zip"
rm -f "$OUT"
(cd dist && zip -qr "$OUT" . -x 'schemas/gschemas.compiled')
echo "packed $OUT"
