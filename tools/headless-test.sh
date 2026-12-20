#!/usr/bin/env bash
# Integration smoke test: runs a private headless GNOME Shell (own D-Bus,
# own XDG dirs, virtual 1920x1080 monitor) with Harbor Dock enabled, then
# runs tools/headless/scenario.sh inside it. Nothing touches the real
# session. Artifacts (results.txt, log, screenshots) go to $HARBOR_TEST_OUT
# (default: a new temp dir, printed at the end). HARBOR_KEEP=1 keeps the
# sandbox (XDG dirs) for inspection. See docs/DEVELOPMENT.md.
#
#   npm run test:headless
#   HARBOR_TEST_OUT=/tmp/x HARBOR_KEEP=1 tools/headless-test.sh
set -euo pipefail
cd "$(dirname "$0")/.."
REPO="$PWD"

node tools/build.mjs >/dev/null

OUT="${HARBOR_TEST_OUT:-$(mktemp -d -t harbor-dock-test.XXXXXX)}"
mkdir -p "$OUT"
SANDBOX="$(mktemp -d -t harbor-dock-sandbox.XXXXXX)"
cleanup() {
    # Portals/gvfs started on the private bus may leave FUSE mounts behind.
    for m in $(awk -v d="$SANDBOX" 'index($2, d) == 1 {print $2}' /proc/mounts); do
        fusermount3 -uz "$m" 2>/dev/null || fusermount -uz "$m" 2>/dev/null || true
    done
    if [ "${HARBOR_KEEP:-0}" = 1 ]; then
        echo "sandbox kept: $SANDBOX"
    else
        rm -rf "$SANDBOX" 2>/dev/null || true
    fi
}
trap cleanup EXIT

UUID=$(node -p "require('./data/metadata.json').uuid")
REAL_XDG_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
export XDG_DATA_HOME="$SANDBOX/data"
export XDG_CONFIG_HOME="$SANDBOX/config"
export XDG_CACHE_HOME="$SANDBOX/cache"
export XDG_STATE_HOME="$SANDBOX/state"
export XDG_RUNTIME_DIR="$SANDBOX/run"
mkdir -p "$XDG_DATA_HOME/gnome-shell/extensions" "$XDG_CONFIG_HOME/glib-2.0/settings" \
    "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"
cp -r "$REPO/dist" "$XDG_DATA_HOME/gnome-shell/extensions/$UUID"
cp -r "$REPO/tools/headless/test-helper" "$XDG_DATA_HOME/gnome-shell/extensions/harbor-test-helper@local"

# Test app with two windows (tools/headless/clients/two-windows.js).
mkdir -p "$XDG_DATA_HOME/applications"
cat > "$XDG_DATA_HOME/applications/io.github.hotamago.HarborDockTestApp.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Harbor Dock Test App
Exec=gjs -m "$REPO/tools/headless/clients/two-windows.js"
Icon=application-x-executable
DESKTOP

# Optional compatibility run with other installed extensions:
#   HARBOR_EXTRA_EXTENSIONS="blur-my-shell@aunetx tiling-assistant@ubuntu.com" npm run test:headless
# User extensions are copied into the sandbox; system ones are found via XDG_DATA_DIRS.
EXTRA_ENABLED=""
for extra in ${HARBOR_EXTRA_EXTENSIONS:-}; do
    case "$extra" in
        */*|.*|'') echo "skip invalid extension uuid: $extra" >&2; continue ;;
    esac
    user_dir="${REAL_XDG_DATA_HOME}/gnome-shell/extensions/$extra"
    if [ -d "$user_dir" ]; then
        cp -rL "$user_dir" "$XDG_DATA_HOME/gnome-shell/extensions/$extra"
    elif [ ! -d "/usr/share/gnome-shell/extensions/$extra" ]; then
        echo "skip unknown extension: $extra" >&2
        continue
    fi
    EXTRA_ENABLED="$EXTRA_ENABLED, '$extra'"
done

# Favourites: pick desktop files that exist on this machine.
FAVS=()
for app in org.gnome.Nautilus org.gnome.Terminal org.gnome.TextEditor org.gnome.Settings \
           org.gnome.Calculator org.gnome.Ptyxis firefox org.gnome.Software; do
    [ -f "/usr/share/applications/$app.desktop" ] && FAVS+=("'$app.desktop'")
done
FAV_LIST=$(IFS=,; echo "${FAVS[*]}")

export GSETTINGS_BACKEND=keyfile
cat > "$XDG_CONFIG_HOME/glib-2.0/settings/keyfile" <<KEYFILE
[org/gnome/shell]
enabled-extensions=['$UUID', 'harbor-test-helper@local'$EXTRA_ENABLED]
disable-user-extensions=false
favorite-apps=[$FAV_LIST]
welcome-dialog-last-shown-version='999999'

[org/gnome/shell/extensions/harbor-dock]
${HARBOR_SETTINGS:-}
KEYFILE

export HARBOR_TEST_OUT="$OUT" HARBOR_UUID="$UUID" HARBOR_REPO="$REPO"
export HARBOR_EXT_DIR="$XDG_DATA_HOME/gnome-shell/extensions/$UUID"
[ -n "${HARBOR_SCENARIO:-}" ] && export HARBOR_SCENARIO="$(realpath "$HARBOR_SCENARIO")"
set +e
dbus-run-session -- bash "$REPO/tools/headless/scenario.sh"
STATUS=$?
set -e
echo "artifacts: $OUT"
exit $STATUS
