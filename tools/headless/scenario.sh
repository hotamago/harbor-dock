#!/usr/bin/env bash
# Runs INSIDE the private dbus session created by tools/headless-test.sh.
set -uo pipefail
OUT="$HARBOR_TEST_OUT"
LOG="$OUT/gnome-shell.log"

# Xwayland stays available (started on demand) so the scenario can open X11
# windows like games do. HARBOR_X11=0 turns it off; without python3-xlib the
# X11 checks are skipped anyway.
X11_ARGS=()
[ "${HARBOR_X11:-1}" = 0 ] && X11_ARGS=(--no-x11)
gnome-shell --headless --virtual-monitor 1920x1080 --wayland "${X11_ARGS[@]}" >"$LOG" 2>&1 &
SHELL_PID=$!
stop_shell() {
    if [ -n "${SHELL_PID:-}" ]; then
        kill "$SHELL_PID" 2>/dev/null
        wait "$SHELL_PID" 2>/dev/null
        SHELL_PID=
    fi
}
trap stop_shell EXIT

gjs -m "${HARBOR_SCENARIO:-$HARBOR_REPO/tools/headless/scenario.js}"
STATUS=$?

# Stop the shell first so problems during shutdown (uiGroup teardown with
# the extension still enabled) are in the log too.
stop_shell

# The log is split into blocks, one per "(gnome-shell:PID): ..." message plus
# its stack trace. A block fails the run when it is an error or critical and
# mentions Harbor Dock (message or stack), unless it is a deliberately
# injected failure (marker "injected-by-test").
awk '
    function flush() {
        if (block != "" && bad && mine && block !~ /injected-by-test/)
            printf "%s\n", block
        block = ""; bad = 0; mine = 0
    }
    /^\([a-zA-Z0-9_.-]+:[0-9]+\): / { flush() }
    /^Gjs-Message: .*JS (ERROR|WARNING)/ { flush() }
    {
        block = block (block == "" ? "" : "\n") $0
        if ($0 ~ /CRITICAL \*\*|JS ERROR|JS WARNING|\[Harbor Dock\] [^:]+: [A-Za-z]*Error/) bad = 1
        if ($0 ~ /Harbor Dock|harbor-dock@/) mine = 1
    }
    END { flush() }
' "$LOG" >"$OUT/errors.txt"

if [ -s "$OUT/errors.txt" ]; then
    echo "FAIL: errors from Harbor Dock in the shell log:" >&2
    head -60 "$OUT/errors.txt" >&2
    STATUS=1
fi
exit $STATUS
