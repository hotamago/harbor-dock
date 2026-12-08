# Harbor Dock

A fast, fault-tolerant, macOS-style dock for GNOME Shell 50.

- **Smooth magnification.** Icons grow under the pointer along a monotonic
  curve, so neighbours never overlap. Icons are rendered at full magnified
  resolution, so they stay sharp at the peak.
- **macOS behaviour.** A dot marks running apps. Apps bounce while they
  start and when they need attention. The app name shows above the hovered
  icon. Drag to reorder or pin, and drag an icon off the dock to unpin it.
  There is a Trash item with a live full or empty state, and an Applications
  button.
- **Hide modes.**
  - *Intellihide* hides the dock when a window overlaps it.
  - *Autohide* hides it whenever the pointer leaves.
  - *Never* reserves screen space so windows stay above the dock.
  - A hidden dock comes back when you push against the screen edge, using a
    pressure barrier.
- **Positions.** The dock can sit at the bottom, left or right of any monitor.
  It follows the light or dark system style.
- **Self-healing.** Every signal handler runs inside an error boundary. A
  watchdog repairs icons that went blank. Repeated failures rebuild the dock,
  and after a burst of failures it drops to a safe mode without animations
  instead of disappearing. See [docs/FAULT_TOLERANCE.md](docs/FAULT_TOLERANCE.md).

## Why another dock?

Harbor Dock was written to replace *Dash2Dock Animated*. That dock reuses
the internals of GNOME's overview dash. When the shell's own dash code
throws, its icons vanish. The journal then shows:

```
TypeError: can't access property "ensure_style", firstIcon.icon is null
_adjustIconSize@resource:///org/gnome/shell/ui/dash.js
```

Harbor Dock builds its own actors and never touches the dash's children.
It only hides the overview dash and gives it a fixed height. Disabling the
extension undoes exactly that.

## Install

Requirements: GNOME Shell 50, Node.js 22.18 or newer, and
`glib-compile-schemas`.

```sh
git clone https://github.com/hotamago/harbor-dock.git
cd harbor-dock
npm ci
npm run install:local          # builds and symlinks into ~/.local/share/gnome-shell/extensions
gnome-extensions enable harbor-dock@hotamago.github.io
```

On Wayland, GNOME Shell only loads new extension code at login. Log out and
back in after the first install, and again after you update the code.

Disable other docks first, so you don't get two docks on screen:

```sh
gnome-extensions disable dash2dock-lite@icedman.github.com   # Dash2Dock Animated
gnome-extensions disable ubuntu-dock@ubuntu.com              # Ubuntu Dock
```

To open the settings, right-click the Applications button or an empty part
of the dock and choose **Dock Settings…**. The gear button in the Extensions
or Extension Manager app works too.

## Development

```sh
npm run check          # typecheck sources and tests
npm test               # unit tests of the pure logic (node --test)
npm run build          # compile to dist/
npm run test:headless  # integration test in a private headless GNOME Shell
```

- [AGENTS.md](AGENTS.md) holds the rules and gotchas for anyone changing the code.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how the code is organised.
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) covers the build, tests and debugging.
- [docs/SETTINGS.md](docs/SETTINGS.md) lists every setting.
- [docs/ROADMAP.md](docs/ROADMAP.md) lists planned work.

### Why TypeScript and not Rust?

A dock on GNOME has to live inside the `gnome-shell` process. Mutter does
not implement the Wayland protocols a standalone dock needs:
`wlr-layer-shell` to anchor to a screen edge, and `foreign-toplevel` to list
and activate windows. A separate Rust program could not anchor itself or
manage windows. GNOME Shell extensions are JavaScript (GJS). Harbor Dock is
written in strict TypeScript, typed against `@girs/gnome-shell`, and
compiled one-to-one to ES modules, without a bundler.

## License

GPL-2.0-or-later, like GNOME Shell. See [LICENSE](LICENSE).
