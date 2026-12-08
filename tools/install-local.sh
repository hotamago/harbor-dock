#!/usr/bin/env bash
# Build and link dist/ into the user's extension directory.
# On Wayland GNOME Shell only loads new/changed extension code at login:
# log out and back in after the first install and after code changes.
set -euo pipefail
cd "$(dirname "$0")/.."
UUID=$(node -p "require('./data/metadata.json').uuid")
TARGET="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID"

node tools/build.mjs
mkdir -p "$(dirname "$TARGET")"
if [ -e "$TARGET" ] && [ ! -L "$TARGET" ]; then
    echo "error: $TARGET exists and is not a symlink; remove it first" >&2
    exit 1
fi
ln -sfn "$PWD/dist" "$TARGET"
echo "linked $TARGET -> $PWD/dist"
echo "enable with: gnome-extensions enable $UUID   (log out/in once on Wayland)"
