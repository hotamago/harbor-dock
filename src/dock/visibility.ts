/**
 * Auto-hide / intellihide.
 *
 * VisibilityController owns the state flags, asks the pure policy
 * (lib/policy.ts shouldShow) what to do and drives the host. While the
 * dock is concealed it arms a reveal trigger: a pressure barrier on the
 * screen edge (like dash-to-dock), or a 1px edge zone when barriers are
 * unavailable or pressure is set to 0. OverlapWatcher feeds intellihide.
 */

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {barrierSpec, type DockPosition, type Rect} from '../lib/layout.ts';
import {
    shouldShow, windowsOverlap, type HideMode, type IntellihideScope, type VisibilityInput,
    type WindowInfo,
} from '../lib/policy.ts';
import type {Config} from '../lib/settingsSpec.ts';
import {log} from '../core/log.ts';
import type {Scope} from '../core/scope.ts';
import {appForWindow, focusedApp, isCoveringType, isOnActiveWorkspace} from './windows.ts';

const REVEAL_GRACE_MS = 1500;
const PRESSURE_TIMEOUT_MS = 1000;

export interface VisibilityHost {
    readonly position: DockPosition;
    readonly config: Config;
    /** Monitor rect in stage coordinates. */
    readonly monitorRect: Rect;
    /** Actor that hosts the edge zone (not moved when concealed). */
    readonly edgeParent: St.Widget;
    /** Rest area of the dock (background + margin to the edge), stage coords. */
    dockArea(): Rect;
    /** Axis span (monitor-relative) where the reveal trigger should be. */
    revealSpan(): {start: number; end: number};
    conceal(animate: boolean): void;
    reveal(animate: boolean): void;
}

type Flag = Exclude<keyof VisibilityInput, 'mode'>;

export class VisibilityController {
    private readonly scope: Scope;
    private readonly host: VisibilityHost;
    private readonly mode: HideMode;
    private flags: Omit<VisibilityInput, 'mode'> = {
        hovered: false, menuOpen: false, dragging: false, overview: false, revealed: false, overlap: false,
    };

    private shown = true;
    private hideTimer = 0;
    private revealTimer = 0;
    private triggerScope: Scope | null = null;
    private overlap: OverlapWatcher | null = null;

    constructor(scope: Scope, host: VisibilityHost) {
        this.scope = scope;
        this.host = host;
        this.mode = host.config['hide-mode'] as HideMode;

        this.flags.overview = Main.overview.visible;
        scope.connect(Main.overview, 'showing', () => this.set('overview', true));
        scope.connect(Main.overview, 'hidden', () => this.set('overview', false));

        if (this.mode === 'intellihide') {
            this.overlap = new OverlapWatcher(scope.child('overlap'), host,
                overlap => this.set('overlap', overlap));
        }
        this.scope.add(() => this.disarm());
    }

    get isShown(): boolean {
        return this.shown;
    }

    set(flag: Flag, value: boolean): void {
        if (this.flags[flag] === value)
            return;
        this.flags[flag] = value;
        if (flag === 'hovered' && !value && this.flags.revealed)
            this.flags.revealed = false;
        this.evaluate();
    }

    /** Re-run the overlap test (dock geometry changed). */
    recheck(): void {
        this.overlap?.queueCheck();
    }

    evaluate(): void {
        const show = shouldShow({mode: this.mode, ...this.flags});
        if (show) {
            this.hideTimer = this.scope.clear(this.hideTimer);
            if (!this.shown) {
                this.shown = true;
                this.disarm();
                this.host.reveal(true);
            }
            return;
        }
        if (!this.shown || this.hideTimer)
            return;
        this.hideTimer = this.scope.timeout(this.host.config['hide-delay'], 'hide', () => {
            this.hideTimer = 0;
            if (shouldShow({mode: this.mode, ...this.flags}))
                return;
            this.shown = false;
            this.host.conceal(true);
            this.arm();
        });
    }

    private onRevealRequested(): void {
        if (this.flags.revealed)
            return;
        this.flags.revealed = true;
        this.evaluate();
        // If the pointer never reaches the dock, hide again after a grace period.
        this.revealTimer = this.scope.clear(this.revealTimer);
        this.revealTimer = this.scope.timeout(REVEAL_GRACE_MS, 'reveal-grace', () => {
            this.revealTimer = 0;
            if (!this.flags.hovered && this.flags.revealed) {
                this.flags.revealed = false;
                this.evaluate();
            }
        });
    }

    /** Create the reveal trigger while concealed. */
    private arm(): void {
        this.disarm();
        const scope = this.scope.child('reveal-trigger');
        this.triggerScope = scope;
        const pressure = this.host.config['reveal-pressure'];
        const canBarrier = (global.backend.capabilities & Meta.BackendCapabilities.BARRIERS) !== 0;
        if (pressure > 0 && canBarrier && this.armBarrier(scope, pressure))
            return;
        this.armEdgeZone(scope);
    }

    private armBarrier(scope: Scope, threshold: number): boolean {
        try {
            const monitor = this.host.monitorRect;
            const span = this.host.revealSpan();
            const spec = barrierSpec(this.host.position, monitor, span.start, span.end);
            const direction = spec.direction === 'positive-x' ? Meta.BarrierDirection.POSITIVE_X
                : spec.direction === 'negative-x' ? Meta.BarrierDirection.NEGATIVE_X
                    : Meta.BarrierDirection.NEGATIVE_Y;
            const barrier = new Meta.Barrier({
                backend: global.backend,
                x1: spec.x1, y1: spec.y1, x2: spec.x2, y2: spec.y2,
                directions: direction,
            });
            scope.add(() => barrier.destroy());
            const pressureBarrier = new Layout.PressureBarrier(threshold, PRESSURE_TIMEOUT_MS,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW);
            pressureBarrier.addBarrier(barrier);
            scope.add(() => pressureBarrier.destroy());
            scope.connect(pressureBarrier, 'trigger', () => this.onRevealRequested());
            return true;
        } catch (e) {
            log.error('pressure barrier unavailable, using edge zone', e);
            return false;
        }
    }

    private armEdgeZone(scope: Scope): void {
        const parent = this.host.edgeParent;
        const zone = new St.Widget({name: 'harborDockRevealZone', reactive: true});
        const monitor = this.host.monitorRect;
        const raw = this.host.revealSpan();
        // revealSpan() is monitor-relative; the zone lives inside the root strip.
        const shift = this.host.position === 'bottom' ? parent.x - monitor.x : parent.y - monitor.y;
        const span = {start: raw.start - shift, end: raw.end - shift};
        const [pw, ph] = [parent.width, parent.height];
        switch (this.host.position) {
        case 'left':
            zone.set_position(0, span.start);
            zone.set_size(1, span.end - span.start);
            break;
        case 'right':
            zone.set_position(pw - 1, span.start);
            zone.set_size(1, span.end - span.start);
            break;
        default:
            zone.set_position(span.start, ph - 1);
            zone.set_size(span.end - span.start, 1);
        }
        parent.add_child(zone);
        scope.own(zone);
        scope.connect(zone, 'enter-event', () => {
            this.onRevealRequested();
            return Clutter.EVENT_PROPAGATE;
        }, Clutter.EVENT_PROPAGATE);
    }

    private disarm(): void {
        this.triggerScope?.destroy();
        this.triggerScope = null;
    }
}

/**
 * Watches windows on the dock's monitor and reports whether any of them
 * overlaps the dock area. Checks are coalesced to once per frame.
 */
class OverlapWatcher {
    private readonly scope: Scope;
    private readonly host: VisibilityHost;
    private readonly onChange: (overlap: boolean) => void;
    private readonly tracked = new Map<Meta.Window, Scope>();
    private pending = 0;
    private last: boolean | null = null;

    constructor(scope: Scope, host: VisibilityHost, onChange: (overlap: boolean) => void) {
        this.scope = scope;
        this.host = host;
        this.onChange = onChange;

        for (const actor of global.get_window_actors())
            this.track(actor.get_meta_window());

        scope.connect(global.display, 'window-created', (_d: Meta.Display, win: Meta.Window) => {
            this.track(win);
            this.queueCheck();
        });
        const queue = () => this.queueCheck();
        scope.connect(global.display, 'restacked', queue);
        scope.connect(global.display, 'notify::focus-window', queue);
        scope.connect(global.display, 'workareas-changed', queue);
        scope.connect(global.workspace_manager, 'active-workspace-changed', queue);
        this.queueCheck();
    }

    private track(win: Meta.Window | null): void {
        if (!win || this.tracked.has(win))
            return;
        const scope = this.scope.child('window');
        this.tracked.set(win, scope);
        const queue = () => this.queueCheck();
        scope.connect(win, 'position-changed', queue);
        scope.connect(win, 'size-changed', queue);
        scope.connect(win, 'notify::minimized', queue);
        scope.connect(win, 'workspace-changed', queue);
        scope.connect(win, 'unmanaged', () => {
            this.tracked.delete(win);
            scope.destroy();
            this.queueCheck();
        });
    }

    queueCheck(): void {
        if (this.pending || this.scope.destroyed)
            return;
        this.pending = this.scope.beforeRedraw('overlap', () => {
            this.pending = 0;
            this.check();
        });
    }

    private check(): void {
        const infos: WindowInfo[] = [];
        for (const win of this.tracked.keys()) {
            if (win.minimized || !win.showing_on_its_workspace() || !isOnActiveWorkspace(win))
                continue;
            if (!isCoveringType(win))
                continue;
            const type = win.get_window_type();
            if (win.is_skip_taskbar() && type !== Meta.WindowType.DIALOG &&
                type !== Meta.WindowType.MODAL_DIALOG)
                continue;
            const r = win.get_frame_rect();
            infos.push({
                rect: {x: r.x, y: r.y, width: r.width, height: r.height},
                appKey: appForWindow(win)?.get_id() ?? '',
            });
        }
        const scope = this.host.config['intellihide-scope'] as IntellihideScope;
        const overlap = windowsOverlap(this.host.dockArea(), infos, scope, focusedApp()?.get_id() ?? null);
        if (overlap !== this.last) {
            this.last = overlap;
            this.onChange(overlap);
        }
    }
}
