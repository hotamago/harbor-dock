# Development

## Setup

```sh
npm ci                 # TypeScript 7, @girs typings, @types/node
npm run ci             # check + unit tests + build
npm run install:local  # symlink dist/ into ~/.local/share/gnome-shell/extensions/<uuid>
```

`install:local` creates a symlink, so later builds take effect at the next
login without reinstalling. It refuses to replace a real directory.

## The edit, build and test loop

1. If the change is pure logic, edit `src/lib` and add a test in `tests/`.
   Run `npm test`.
2. Run `npm run check`. Sources are checked against the GJS typings, and
   tests against the Node typings.
3. Run `npm run build`.
4. Run `npm run test:headless`. It takes about 2 to 3 minutes, and its
   output looks like this:

   ```
   ok   extension active
   ...
   ALL 60 CHECKS PASSED
   artifacts: /tmp/harbor-dock-test.XXXXXX
   ```

   The artifacts directory holds `results.txt`, `gnome-shell.log`,
   `errors.txt` and numbered screenshots. Look at the screenshots after a
   visual change.
5. To try the change on your own desktop, log out and back in. Wayland
   cannot reload extension code in a running session.

Useful environment variables for `tools/headless-test.sh`:

| Variable | Meaning |
| --- | --- |
| `HARBOR_TEST_OUT=/dir` | Where artifacts go. The default is a new temporary directory |
| `HARBOR_KEEP=1` | Keep the sandbox directory for inspection |
| `HARBOR_SETTINGS='key=value'` | Extra lines for the extension's keyfile section |
| `HARBOR_SCENARIO=/path.js` | Run your own scenario instead of `scenario.js` |
| `HARBOR_EXTRA_EXTENSIONS='uuid …'` | Also enable these installed extensions, for a compatibility run. User extensions are copied into the sandbox |
| `HARBOR_X11=0` | Start the headless shell without Xwayland. The X11 checks are skipped |

A custom scenario can import the helpers exported by
`tools/headless/scenario.js`:

```js
import {shellEval, sleep, state, waitForShell} from
    'file:///ABSOLUTE/PATH/harbor-dock/tools/headless/scenario.js';
import System from 'system';
if (!waitForShell()) System.exit(1);
print(JSON.stringify(state()));
System.exit(0);
```

`globalThis.__harbor` in the shell gives access to the live dock. Its
helpers include `dock()`, `move(x, y)`, `button(n, pressed)`, `center(key)`,
`favorites()`, `dndTargetIsDock(x, y)`, `menuItemCenter(menu, label)` and
`prefsWindows()`. It is defined in the scenario prelude and exists only in
test sessions.

## How the headless harness works

- `tools/headless-test.sh` creates sandboxed `XDG_*` directories. It copies
  `dist/` and a tiny test-helper extension into them, and writes a keyfile
  GSettings database with favourites and enabled extensions. It then runs
  `dbus-run-session`. On exit it unmounts any FUSE mounts that portals
  created inside the sandbox and removes the sandbox.
- `tools/headless/scenario.sh` starts
  `gnome-shell --headless --virtual-monitor 1920x1080 --wayland` and runs
  the scenario with `gjs`. Xwayland stays available (started on demand),
  so the scenario can open X11 windows like games do; `HARBOR_X11=0`
  turns it off. It then stops the shell and scans the log for errors from
  Harbor Dock.
- The scenario starts test clients of its own.
  `tools/headless/clients/two-windows.js` is a GTK 4 app with a desktop
  file (`io.github.hotamago.HarborDockTestApp.desktop`, written by
  `tools/headless-test.sh`) that opens two windows.
  `tools/headless/clients/x11-window.py` opens an X11 window without a
  desktop file and changes its WM_CLASS, like a game. It needs
  `python3-xlib`; without it the X11 checks are skipped.
- The test-helper extension sets `global.context.unsafe_mode = true`, so
  `org.gnome.Shell.Eval` and `Screenshot` accept calls.

## Debugging on your desktop

```sh
journalctl --user -f -o cat /usr/bin/gnome-shell | grep -E "Harbor Dock|harbor-dock@"
```

Turn on verbose logging under Preferences, Advanced, Verbose logging.

Looking Glass (Alt+F2, then `lg`) can inspect the live actors. Find the
dock with `Main.layoutManager.uiGroup.get_children().find(a => a.name === 'harborDock')`.

## Releasing

1. Bump `version-name` in `data/metadata.json` and `version` in
   `package.json`.
2. Move the "Unreleased" notes in `CHANGELOG.md` under the new version.
3. Run `npm run ci`, `npm run test:headless`, then `npm run pack`.
4. Tag the commit, `vX.Y.Z`, and push.
