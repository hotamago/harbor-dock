# Fault tolerance

The dock must never end up broken on screen. An empty dock or a frozen
animation is a failure. It must also never take the shell down with it.
Four layers make that hold.

## 1. Ownership: `Scope` (`src/core/scope.ts`)

Every connection, GLib source, compositor later, child scope and owned
actor is registered with a `Scope`. `destroy()` releases them in reverse
order:

- A destroyed scope ignores new registrations. A late callback cannot
  create a new leak.
- Child scopes, one per item or window, unregister from their parent when
  destroyed first, so long sessions don't build up disposers.
- `scope.connect()` on an actor forgets the handle when that actor is
  destroyed by someone else. `scope.own(actor)` does the same for actors.
  Neither ever touches a disposed object.

## 2. Error boundaries: `guard()` and `attempt()` (`src/core/guard.ts`)

Every signal handler, timer, later, ease callback and DND hook runs inside
`guard()`:

- An exception is logged (rate-limited) and reported to the
  `HealthMonitor`.
- The handler returns a safe fallback, such as `EVENT_PROPAGATE`.
- Rejected promises are caught too.
- Severity is `minor` by default. Places where state may be inconsistent
  after a throw report `fatal`: building the dock, reconciling items and
  applying a frame.

## 3. Recovery: `HealthMonitor` (`src/core/health.ts`)

| Trigger | Action |
| --- | --- |
| 1 fatal error | Rebuild the dock (debounced 250 ms) |
| 5 minor errors within 10 s | Rebuild the dock |
| The dock's root actor destroyed externally | Release everything at once, then rebuild |
| 4 rebuilds within 60 s (`CircuitBreaker`) | Rebuild in **safe mode**: no magnification, no animations; cooldown 10 min |
| Safe mode keeps failing | Safe-mode rebuilds are throttled to one per 30 s |
| The user changes any setting | `tryRecover()` gives normal mode another chance |

Safe mode keeps a working, static dock. That beats a dock that keeps
crashing.

## 4. Watchdog and environment events (`Dock.selfCheck()`)

The watchdog runs every 10 s and checks:

- **Blank icons.** If an item's `St.Icon` has no texture for more than
  3 s, the icon is recreated. This repairs the "dock lost all its icons"
  failure in place.
- **Model drift.** If the items no longer match `AppModel.build()`, it
  reconciles.
- **Detached root.** If the root actor is no longer on stage, it requests a
  rebuild.
- **Monitor geometry.** If the monitor geometry changed without a
  `monitors-changed` signal, it requests a rebuild.
- **Stuck animation.** If the frame timeline still runs after everything
  has settled, it is stopped, so an idle dock costs no frames.

Icons are also reloaded on `icon-theme-changed`, on
`gl-video-memory-purged` (GPU reset, common after suspend on Intel and
NVIDIA) and on resume from suspend (logind `PrepareForSleep`).

## Sanitized settings

`DockSettings` passes every value through `sanitize()` from
`lib/settingsSpec.ts`. Numbers are clamped to their range, and unknown
strings fall back to the default. A value written by hand with dconf
cannot crash the dock.

## How the tests check this

The headless run (`npm run test:headless`):

- Blanks an icon and expects the watchdog to restore it.
- Injects an exception into the frame loop and expects exactly one
  rebuilt dock.
- Disables the extension and expects no actors left behind and the
  overview dash restored.
- Stops the shell with the extension enabled and fails on any critical
  that mentions Harbor Dock.

Unit tests cover `CircuitBreaker`, `RateLimiter` and `sanitize()`.
