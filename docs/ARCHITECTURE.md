# Architecture

## Lifecycle

```
extension.ts      enable()  -> new Runtime().start()
                  disable() -> runtime.destroy()

Runtime           owns: Scope('runtime'), DockSettings, HealthMonitor,
                        OverviewDashController, current Dock
                  rebuild(reason, safeMode):
                        old dock.destroy()  ->  new Dock({scope: runtime.child('dock'), ...})
                  triggers: enable, startup-complete, monitors-changed,
                            settings with apply = 'rebuild', HealthMonitor

Dock              everything visible; one instance per rebuild
```

A rebuild is the universal answer to "something changed that affects
geometry" and to "something went wrong". Because a whole Dock lives in one
`Scope`, a rebuild cannot leak anything.

## Actor tree

```
Main.layoutManager (addChrome, affectsStruts: false, trackFullscreen: true)
└── root          St.Widget 'harborDock'  full-length strip along the edge, not reactive
    ├── strut     Clutter.Actor           only in hide-mode 'never'; trackChrome(affectsStruts);
    │                                     bottom of the stack and hidden from pick (see AGENTS.md)
    └── slider    St.Widget               translated to slide the dock out/in
        └── box   DockBox                 reactive; custom vfunc_pick = only the hit rect
            ├── background   St.Widget    the rounded translucent plate
            ├── indicators   St.Widget    running-dots layer
            └── items        DockItem (St.Button) / DockSeparator, absolutely positioned
Main.uiGroup
├── tooltip label   (Tooltip)
└── popup menus     (AppMenu / PopupMenu per item, created lazily)
```

- The root strip is as deep as the dock plus the magnification headroom. It
  is not reactive, so it never steals clicks from windows behind it.
- `DockBox.vfunc_pick` paints its hit rect into the pick buffer, so only
  that rect takes input. At rest, the hit rect is the plate. While
  hovered, it also covers the magnified icons above the plate.
- Item sizes and positions are set by `applyGeometry()` only when the
  layout changes. The frame loop changes only translation, scale and
  opacity, so per-frame work causes no relayout.

## Magnification (`src/lib/magnification.ts`)

Each point `t` on the dock axis is moved by a monotonic warp centred on the
pointer `p`:

```
warp(t) = t + k · R · F((t − p) / R)
```

- `F` is the antiderivative of the bump `f(x) = cos²(πx/2)` on [−1, 1].
- `R` is the influence radius, `spread × iconSize`.
- `k` is chosen so the icon centred under the pointer reaches exactly
  `maxScale`.

An icon whose rest interval is `[a, b]` is drawn on `[warp(a), warp(b)]`.
Because `warp` is monotonic, icons can never overlap. The dock grows on
both sides of the pointer.

`placeSlots()` returns the magnified centre and scale of every slot.
`approach()` smooths the effect amount, item presence and the drag gap
with exponential decay, so the result is independent of frame rate.

Icons are rendered at `iconSize × maxScale` and scaled down at rest, with
trilinear filtering. The peak icon is therefore drawn at native resolution.

## Item model (`appModel.ts`, `Dock.reconcile()`)

`AppModel.build()` returns the ordered entries:

1. The Applications button, if its position is `start`.
2. Pinned favourites.
3. A separator, then running apps that are not pinned, in stable order.
4. A separator, then the Applications button if its position is `end`, then
   Trash.

Changes are coalesced to one per frame (`beforeRedraw`). `reconcile()`
diffs the entries with `planReconcile()`:

- New items fade in by growing their *presence* from 0 to 1.
- Removed items collapse in place, then are destroyed.
- Kept items move smoothly.
- Kept keys whose app object changed are rebuilt in place, without an
  animation. GNOME can hand out a new `Shell.App` under an id it already
  used, for example when a window changes WM_CLASS. An item bound to the
  old object shows a dead app: no running dot, a fallback icon, clicks
  that do nothing. `planReconcile()` compares the objects behind each key
  by identity and lists them in `replace`.

## Visibility (`visibility.ts`, `lib/policy.ts`)

`VisibilityController` keeps flags: hovered, menu open, dragging,
overview, revealed and overlap. It asks `shouldShow()` whether the dock
should be visible:

- Hiding waits for `hide-delay`.
- While the dock is hidden, a reveal trigger is armed. It is a
  `Meta.Barrier` plus `PressureBarrier` on the edge, or a 1 px edge zone
  when barriers are unavailable or the pressure is 0.
- `OverlapWatcher` tracks the windows on the dock's monitor and recomputes
  overlap once per frame for intellihide.

## Input

| Action | Result |
| --- | --- |
| Left click | `decideClick()`: launch, activate, restore, minimize or cycle windows, depending on state and `click-action` |
| Middle click or Ctrl+click | New window |
| Right click or long press on an app | App menu (`AppMenu`): the shell's own menu with windows, actions, pin and unpin |
| Right click on the Applications button | Show Applications and Dock Settings… |
| Right click on the plate or a separator | Dock menu (`dockMenu.ts`) with Dock Settings… |
| Scroll | Cycles the app's windows, throttled to one step per 250 ms |
| Drag an app | Reorders favourites, or pins a running app. Dropping it far from the dock unpins it |
| Drop an app from the app grid | Pins it at the drop position |

A click on an app whose windows on the active workspace are all minimized
restores every one of them (`restore`), whatever the `click-action`. A
normal activation raises every visible window of the app on the active
workspace and focuses the most recent one.

Each app item gives its windows the screen rectangle of its resting icon
(`setIconRect()`). The shell's minimize animation and effects such as
Magic Lamp fly towards that rectangle. The dock updates it from the rest
layout, so it does not move with the pointer or with intellihide.

## Overview integration (`overviewDash.ts`)

GNOME's overview dash stays mapped but is scaled to 0. Its height is set to
Harbor Dock's overview reservation (`overviewReserve()`), which covers both
the dock and the clearance needed for overview window-preview badges/captions
and dock magnification, so window previews and the app grid stay clear of a
bottom dock. We never call `hide()` on the dash and never touch its children.
The class comment explains why.

## Files at a glance

| File | Responsibility |
| --- | --- |
| `runtime.ts` | settings, rebuilds, overview dash, conflict warning |
| `dock/dock.ts` | actors, geometry, frame loop, DnD, watchdog, hit testing |
| `dock/dockItems.ts` | item classes: icon reload, bounce, indicator, menus, clicks |
| `dock/visibility.ts` | hide/show policy driver, barriers, overlap watcher |
| `dock/menus.ts`, `dock/dockMenu.ts` | menu lifetime plumbing; the dock's own right-click menu |
| `dock/windows.ts` | window helpers: activate, minimize, cycle, launch |
| `core/*` | Scope, guards, health, settings, ease, logging |
| `lib/*` | pure, unit-tested logic |
