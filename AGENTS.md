# AGENTS.md: working on Harbor Dock

Harbor Dock is a macOS-style dock for **GNOME Shell 50**. It is a GNOME
Shell extension: the code runs *inside* the `gnome-shell` process on GJS.
A crash or leak here degrades the user's whole desktop. Robustness comes
first and features second.

Read this file before changing anything. Then read
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and
[docs/FAULT_TOLERANCE.md](docs/FAULT_TOLERANCE.md).

## Stack

- TypeScript in strict mode, compiled **1:1** by `tsc` to ES modules in
  `dist/`. There is no bundler.
  - Source files import each other with `.ts` extensions, and
    `rewriteRelativeImportExtensions` turns them into `.js`.
  - `erasableSyntaxOnly` is on: no enums, no namespaces, no parameter
    properties. Node can then run `src/lib` directly for tests.
- Typings come from `@girs/gnome-shell` 50. They are good, but **not always
  right**. See the gotchas below.
- Node 22.18 or newer is needed for tooling and unit tests (`node --test`
  runs `.ts` natively).

## Commands

```sh
npm ci
npm run check          # tsc on src (GJS) and on tests (Node)
npm test               # unit tests: tests/*.test.ts
npm run build          # dist/ + compiled schema; checks no .ts imports leaked
npm run gen:schema     # regenerate GSettings XML + docs/SETTINGS.md from the spec
npm run test:headless  # full integration run in a private headless gnome-shell
npm run install:local  # symlink dist/ into ~/.local/share/gnome-shell/extensions
npm run pack           # zip for extensions.gnome.org
```

Before you call a change done, run `npm run ci`. If you touched anything
under `src/dock`, `src/core` or `src/runtime.ts`, also run
`npm run test:headless`. It needs `gnome-shell`, `gjs`, `dbus-run-session`
and `glib-compile-schemas` on the machine. It never touches the user's real
session or settings.

On Wayland, a running session **cannot reload** extension code. The user
must log out and back in to see a change. Do not tell the user a change is
live until they have done that. Verify with the headless test instead.

## Layout

```
src/
  extension.ts      entry point; enable()/disable() only create/destroy Runtime
  runtime.ts        settings, HealthMonitor, current Dock, overview dash
  prefs.ts          preferences window (GTK4/libadwaita, separate process)
  lib/              PURE logic, no gi:// imports, unit-tested under Node
    magnification.ts  the magnification warp and smoothing
    layout.ts         metrics, slot layout, rects, barrier geometry
    policy.ts         click / visibility / intellihide decisions
    resilience.ts     circuit breaker, rate limiter, reconcile planning
    settingsSpec.ts   single source of truth for every setting
  core/             runtime infrastructure (GJS)
    scope.ts          owns every connection/source/actor; destroy() frees all
    guard.ts          error boundaries: guard(), attempt(), quietly()
    health.ts         error accounting -> rebuild -> safe mode
    settings.ts       sanitized GSettings access, batched change events
    ease.ts           typed wrapper for Clutter's actor.ease()
    log.ts            prefixed, rate-limited logging
  dock/             the dock itself (GJS)
    dock.ts           actors, geometry, frame loop, DnD, watchdog
    dockItems.ts      app / show-apps / trash items and the separator
    menus.ts          popup-menu lifetime plumbing, "Dock Settings…" entry
    dockMenu.ts       right-click menu of the empty dock plate
    appModel.ts       which items exist and in which order
    visibility.ts     intellihide/autohide + reveal barrier
    tooltip.ts        the app-name label
    overviewDash.ts   hides/restores GNOME's overview dash
    windows.ts        window/app helpers (activate, minimize, cycle)
data/               metadata.json, stylesheet.css, icons/, schemas/ (generated)
tests/              unit tests for src/lib
tools/              build, schema generator, install, pack, headless harness
docs/               architecture, development, fault tolerance, settings, roadmap
```

## Rules

1. **Never touch GNOME's overview dash internals.** Don't re-parent its
   children, don't monkey-patch `Dash` methods, and don't call
   `dash.hide()`. `OverviewDashController` scales the dash to 0 and sets
   its height, and nothing else. Its comment explains why `hide()` breaks
   the shell's own dash code.
2. **Every resource goes through a `Scope`.**
   - Signals: `scope.connect`.
   - Timers: `scope.timeout` and `scope.idle`.
   - Per-frame work: `scope.beforeRedraw`.
   - Actors that something else might destroy: `scope.own`.
   - Anything else: `scope.add`.
   - Never call `obj.connect()` or `GLib.timeout_add()` directly in
     `src/dock` or `src/core`. A handle that outlives its owner is the
     classic "dock broke after a while" bug.
3. **Every callback is guarded.** `scope.connect` guards for you. Wrap
   other entry points, such as ease callbacks, D-Bus replies and DND hooks,
   with `guard(context, fn, fallback, severity)` or `attempt(...)`. Use
   `'fatal'` only where the dock's state could be inconsistent afterwards.
   A fatal error triggers a rebuild.
4. **Keep logic pure and tested.** If a decision can be expressed without
   `gi://`, put it in `src/lib` and add a unit test in `tests/`.
   `src/dock` should mostly wire actors to those functions.
5. **Settings come from `src/lib/settingsSpec.ts` only.** See "Adding a
   setting" below. Read values through `DockSettings`, which sanitizes
   them. Never call `Gio.Settings.get_*` directly in the dock.
6. **`disable()` must restore the shell exactly.** That means no actors
   left in `uiGroup`, the dash restored, barriers destroyed and no live
   signal handlers. The headless test checks this, so keep it passing.
7. **Per-frame work is paint-only.** The magnification loop sets only
   translation, scale and opacity, and never sizes or positions that
   trigger relayout. The timeline runs only while something animates.
8. **Commits:** author `hotamago`, using the noreply email already set in
   the local git config. Don't add AI or assistant attribution to commits,
   docs or comments.

## GNOME 50 / GJS gotchas (each one cost real debugging time)

- **`actor.ease()` needs snake_case property names**, like
  `translation_y` and `scale_x`. The @girs typings suggest camelCase. With
  camelCase, the transition is looked up under the wrong name and
  `onStopped` fires immediately. Always use `ease()` from `core/ease.ts`,
  which throws on camelCase keys.
- **`Main.layoutManager.addChrome()` accepts only `affectsStruts` and
  `trackFullscreen`.** Any other key, such as `affectsInputRegion`, throws
  `Unrecognized parameter`. Register cleanup *before* calling `addChrome`,
  so a throw cannot leak the actor.
- **Class fields initialise after `super()` returns.** A base constructor
  that calls a virtual method sees subclass fields as `undefined`.
  Subclasses call `reloadIcon()` at the end of their own constructor.
- **Don't name fields after GObject properties** of the parent class. For
  example, `label` on `St.Button` shadows the property and breaks it.
- **Register classes with** `static { GObject.registerClass({GTypeName}, this); }`.
  GTypeNames must be globally unique: prefix them with `HarborDock`.
- **`_` (gettext) is not a global in extensions.** Import it from
  `resource:///org/gnome/shell/extensions/extension.js`, or from
  `.../prefs.js` in `prefs.ts`.
- **`prefs.ts` runs in a separate GTK4 process.** Never import
  `resource:///org/gnome/shell/ui/*` there.
- **DND picks drop targets with `PickMode.ALL`,** which also picks
  non-reactive actors. Any visible actor stacked above the dock box
  swallows drops. The work-area strut once did exactly that, and
  drag-to-reorder silently did nothing in hide-mode `never`. Helper actors
  over the dock must be hidden from pick, with
  `Shell.util_set_hidden_from_pick(actor, true)`.
- **Event delivery:** non-reactive ancestors don't receive bubbled pointer
  events. The dock uses `captured-event` on its reactive box, which has a
  custom `vfunc_pick` so only the visible dock area is clickable.
- **`Overview.show()` and `showApps()` are no-ops while the overview is
  already shown.** Inside the overview, toggle
  `Main.overview.dash.showAppsButton.checked` instead.
- **'destroy' handlers run before Clutter destroys the children.** When the
  shell tears down `uiGroup` at shutdown, the dock releases everything from
  its root's 'destroy' handler, while the items still exist.
- **Virtual input in tests:** `notify_button()` takes Clutter button numbers
  (1 = primary, 3 = secondary), not evdev codes.
- **`Meta.Window.maximize()` takes no arguments** on GNOME 50.
- **Clutter creates no implicit transition for an unmapped actor.** `ease()`
  then calls `onStopped(true)` synchronously. Never loop an animation on
  `onStopped` without checking that a transition was really created. The
  bounce loop once recursed until the stack overflowed and left the icon
  stuck half an icon high.
- **GNOME can hand out a new `Shell.App` under an id it already used.**
  For example, a window-backed app is recreated when its window changes
  WM_CLASS. Compare app objects, not only ids. An item bound to the old
  object shows a dead app: no running dot, a fallback icon, clicks that
  do nothing.

## Adding a setting

1. Add the key to `SETTINGS` in `src/lib/settingsSpec.ts`. Give it a type,
   a default, a range or choices, a summary, and an `apply` mode:
   - `rebuild`: geometry changes and anything read at build time.
   - `layout` or `style`: handled live in `Dock.updateConfig()`.
   - `behavior`: read on each use.
2. Run `npm run gen:schema`. It regenerates the XML schema and
   `docs/SETTINGS.md`. The unit tests fail if either file is stale.
3. Use the value through `config['your-key']`.
4. Add a row in `src/prefs.ts`, using the `switchRow`, `spinRow`,
   `scaleRow` or `comboRow` helpers.
5. Add a line to `CHANGELOG.md`.

## Testing

- **Unit tests** (`tests/*.test.ts`) cover everything in `src/lib`. Add a
  test with every change to pure logic. Fix bugs at the root and add a
  regression test.
- **Headless integration** (`tools/headless-test.sh`) starts a private
  `gnome-shell --headless --virtual-monitor 1920x1080` in its own D-Bus
  session. It uses sandboxed XDG directories and keyfile GSettings, so the
  real session is untouched. It then drives the dock through
  `org.gnome.Shell.Eval` and a virtual pointer. The run covers:
  - Magnification, intellihide, the overview and the apps button.
  - The right-click menu, launching and minimizing apps, and drag-to-reorder.
  - Autohide with a pressure reveal.
  - Watchdog repair of a blank icon and recovery from an injected exception.
  - Disable and enable, and the preferences window.

  Results go to `$HARBOR_TEST_OUT/results.txt`, along with screenshots and
  the shell log. The run fails if any error or critical in the shell log
  mentions Harbor Dock, including during shell shutdown.
- To try something one-off, run your own scenario. It can import the
  helpers exported by `tools/headless/scenario.js` through `file://` URLs.

  ```sh
  HARBOR_SCENARIO=/path/to/my-scenario.js tools/headless-test.sh
  ```

  Test injections must be realistic. For example, blank an icon by clearing
  its `gicon`, not by destroying St's private children. A bug that only
  shows up with an impossible injection is a bug in the test.

## Debugging on a real session

```sh
journalctl --user -f -o cat /usr/bin/gnome-shell | grep -E "Harbor Dock|harbor-dock@"
gsettings --schemadir ~/.local/share/gnome-shell/extensions/harbor-dock@hotamago.github.io/schemas \
  set org.gnome.shell.extensions.harbor-dock debug-logging true
```

Each distinct error (context plus message) is logged at most once every
10 s. The next log line for it says how many identical errors were
suppressed in between.
