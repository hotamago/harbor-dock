/**
 * Dock: one dock on one monitor.
 *
 * Actor tree (all added through Main.layoutManager so GNOME tracks it):
 *
 *   root   St.Widget  chrome strip along the edge, non-reactive, trackFullscreen
 *   ├ strut Clutter.Actor  reserves the work area when hide-mode = never
 *   ├ edge zone (only while concealed, see visibility.ts)
 *   └ slider St.Widget  translated off-screen to conceal
 *       └ box DockBox  reactive, custom pick = current hit rect, DND target
 *           ├ background
 *           ├ indicators (one per app item)
 *           └ items / separators (fixed position, moved by translation + scale)
 *
 * Every frame of magnification only changes translation/scale/opacity of
 * items (paint-only) plus the background box. Rest geometry comes from the
 * pure lib/layout.ts + lib/magnification.ts functions.
 */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {
    computeMetrics, containsPoint, dockStrip, fitIconSize, hiddenOffset, isHorizontal, localRect,
    overviewReserve as computeOverviewReserve, restSlots, rootRect, strutRect, type DockMetrics, type DockPosition,
    type Rect, type SlotSpec,
} from '../lib/layout.ts';
import {approach, placeSlots, type Placement, type RestSlot} from '../lib/magnification.ts';
import {insertionIndex, planReconcile} from '../lib/resilience.ts';
import type {Config} from '../lib/settingsSpec.ts';
import {attempt, guard, quietly} from '../core/guard.ts';
import type {HealthMonitor} from '../core/health.ts';
import {ease} from '../core/ease.ts';
import {log, nowMs} from '../core/log.ts';
import type {Scope} from '../core/scope.ts';
import {AppModel, type Entry} from './appModel.ts';
import type {DockContext} from './context.ts';
import {
    AppItem, DockItem, DockSeparator, ShowAppsItem, TrashItem, isDockItem, type SlotActor,
} from './dockItems.ts';
import {DockMenu} from './dockMenu.ts';
import {Tooltip} from './tooltip.ts';
import {VisibilityController, type VisibilityHost} from './visibility.ts';
import {appForWindow, leaveOverview} from './windows.ts';

const TAU_MAGNIFY_IN = 70;
const TAU_MAGNIFY_OUT = 110;
const TAU_PRESENCE = 85;
const TAU_GAP = 65;
const TOOLTIP_DELAY_MS = 120;
const WATCHDOG_INTERVAL_MS = 10_000;
const SLIDE_MS = 220;
const UNPIN_DISTANCE_FACTOR = 1.2;

/** Box that is reactive only inside a configurable hit rectangle. */
class DockBox extends St.Widget {
    static {
        GObject.registerClass({GTypeName: 'HarborDockBox'}, this);
    }

    private hit: Rect = {x: 0, y: 0, width: 0, height: 0};

    setHitRect(rect: Rect): void {
        this.hit = rect;
    }

    override vfunc_pick(context: Clutter.PickContext): void {
        const r = this.hit;
        if (r.width > 0 && r.height > 0) {
            this.pick_box(context, new Clutter.ActorBox({
                x1: r.x, y1: r.y, x2: r.x + r.width, y2: r.y + r.height,
            }));
        }
        for (const child of this.get_children())
            child.pick(context);
    }
}

export interface DockOptions {
    scope: Scope;
    extensionPath: string;
    config: Config;
    safeMode: boolean;
    monitorIndex: number;
    health: HealthMonitor;
    /** Ask the runtime for a clean rebuild (not counted as a failure). */
    requestRebuild: (reason: string) => void;
    /** Open the extension's preferences window. */
    openPreferences: () => void;
}

interface FrameInfo {
    /** Rest slots in box coordinates (axis), same order as `this.slots` (no gap). */
    rest: RestSlot[];
    placement: Placement;
    bgStart: number;
    bgEnd: number;
}

export class Dock implements DockContext, VisibilityHost {
    readonly scope: Scope;
    readonly extensionPath: string;
    readonly position: DockPosition;
    readonly menuSide: St.Side;
    readonly monitorIndex: number;
    readonly monitorRect: Rect;
    /** Part of the monitor the dock strip may use (side docks skip the top bar). */
    private readonly stripRect: Rect;
    config: Config;
    safeMode: boolean;

    private readonly health: HealthMonitor;
    private readonly requestRebuild: (reason: string) => void;
    private readonly openPrefs: () => void;
    private dockMenu!: DockMenu;
    private metrics!: DockMetrics;
    private maxScale = 1;
    private root!: St.Widget;
    private slider!: St.Widget;
    private box!: DockBox;
    private background!: St.Widget;
    private strut: Clutter.Actor | null = null;
    private slots: SlotActor[] = [];
    private model!: AppModel;
    private tooltip!: Tooltip;
    private visibility!: VisibilityController;
    private timeline: Clutter.Timeline | null = null;
    private lastTick = 0;

    private pointer: number | null = null;
    private amount = 0;
    private amountTarget = 0;
    private gapIndex = -1;
    private gapPresence = 0;
    private gapTarget = 0;
    private hovered = false;
    private rootDestroyed = false;
    private menuOpen = false;
    private concealed = false;
    private dragKey: string | null = null;
    private externalDrag = false;
    private unpinning = new Set<string>();
    private dragMonitor: {dragMotion: (event: {targetActor: Clutter.Actor}) => number} | null = null;
    private tooltipTimer = 0;
    private frame: FrameInfo | null = null;
    private built = false;

    constructor(opts: DockOptions) {
        this.scope = opts.scope;
        this.extensionPath = opts.extensionPath;
        this.config = opts.config;
        this.safeMode = opts.safeMode;
        this.health = opts.health;
        this.requestRebuild = opts.requestRebuild;
        this.openPrefs = opts.openPreferences;
        this.position = opts.config['dock-position'] as DockPosition;
        this.menuSide = this.position === 'left' ? St.Side.LEFT
            : this.position === 'right' ? St.Side.RIGHT : St.Side.BOTTOM;

        const monitors = Main.layoutManager.monitors;
        const index = opts.monitorIndex >= 0 && opts.monitorIndex < monitors.length
            ? opts.monitorIndex : Main.layoutManager.primaryIndex;
        this.monitorIndex = index;
        const m = monitors[index];
        this.monitorRect = {x: m.x, y: m.y, width: m.width, height: m.height};
        this.stripRect = this.computeStripRect();

        this.build();
    }

    private computeStripRect(): Rect {
        const panel = Main.layoutManager.panelBox;
        const onPanelMonitor = this.monitorIndex === Main.layoutManager.primaryIndex;
        const inset = onPanelMonitor && panel?.visible ? panel.height : 0;
        return dockStrip(this.position, this.monitorRect, inset);
    }

    // ----- DockContext ---------------------------------------------------

    get iconSize(): number {
        return this.metrics.iconSize;
    }

    get renderSize(): number {
        return Math.ceil(this.metrics.iconSize * Math.max(1, this.maxScale));
    }

    get animationsEnabled(): boolean {
        return !this.safeMode && St.Settings.get().enable_animations;
    }

    get edgeParent(): St.Widget {
        return this.root;
    }

    openPreferences(): void {
        // The preferences window should not open hidden behind the overview.
        leaveOverview();
        this.openPrefs();
    }

    prepareMenu(): void {
        // Collapse magnification synchronously so the menu anchors to the
        // resting icon rather than the magnified one.
        this.amount = 0;
        this.amountTarget = 0;
        this.tooltip.hide();
        this.applyFrame();
    }

    menuStateChanged(open: boolean): void {
        if (this.scope.destroyed || this.menuOpen === open)
            return;
        this.menuOpen = open;
        this.visibility.set('menuOpen', open);
        if (open)
            this.tooltip.hide();
        this.amountTarget = this.hovered && this.canMagnify() ? 1 : 0;
        this.queueFrame();
    }

    itemDragBegin(key: string): void {
        this.dragKey = key;
        const item = this.findSlot(key);
        if (item)
            item.presenceTarget = 0;
        this.beginDrag();
    }

    itemDragEnd(key: string): void {
        this.dragKey = null;
        const item = this.findSlot(key);
        if (item && !item.leaving && !this.unpinning.has(key))
            item.presenceTarget = 1;
        this.endDrag();
    }

    itemDragCancelled(key: string): boolean {
        const item = this.findSlot(key);
        if (!(item instanceof AppItem) || !item.pinned)
            return false;
        const [px, py] = global.get_pointer();
        const area = this.dockArea();
        const limit = this.metrics.iconSize * UNPIN_DISTANCE_FACTOR;
        const dx = Math.max(area.x - px, 0, px - (area.x + area.width));
        const dy = Math.max(area.y - py, 0, py - (area.y + area.height));
        if (Math.hypot(dx, dy) < limit)
            return false;
        // Dragged far away from the dock: unpin (macOS "poof").
        this.unpinning.add(key);
        const laters = global.compositor.get_laters();
        laters.add(Meta.LaterType.BEFORE_REDRAW, guard('unpin', () => {
            AppFavorites.getAppFavorites().removeFavorite(key);
            return GLib.SOURCE_REMOVE;
        }, GLib.SOURCE_REMOVE));
        return true;
    }

    // ----- construction ------------------------------------------------

    private build(): void {
        this.maxScale = this.safeMode ? 1 : this.config['magnification-scale'];
        this.model = new AppModel(this.scope.child('model'), this.config, () => this.reconcile());
        const entries = this.model.build();
        this.metrics = this.computeFittedMetrics(entries);

        this.root = new St.Widget({
            name: 'harborDock',
            style_class: 'harbor-dock',
            reactive: false,
            clip_to_allocation: false,
        });
        this.slider = new St.Widget({name: 'harborDockSlider', reactive: false});
        this.box = new DockBox({name: 'harborDockBox', reactive: true, track_hover: true});
        this.background = new St.Widget({style_class: 'harbor-dock-background', reactive: false});
        this.box.add_child(this.background);
        this.dockMenu = new DockMenu(this.scope.child('dock-menu'), this, this.background);
        this.slider.add_child(this.box);
        this.root.add_child(this.slider);
        (this.box as unknown as {_delegate: unknown})._delegate = this;

        // Register the cleanup BEFORE adding: if addChrome throws half-way
        // (actor already parented), the scope still removes the actor.
        this.scope.add(() => {
            // Destroyed from outside: LayoutManager already untracked it.
            if (this.rootDestroyed)
                return;
            quietly(() => Main.layoutManager.untrackChrome(this.root));
            this.root.get_parent()?.remove_child(this.root);
            this.root.destroy();
        });
        // GNOME 50 accepts only {affectsStruts, trackFullscreen}; unknown keys throw.
        Main.layoutManager.addChrome(this.root, {
            affectsStruts: false,
            trackFullscreen: true,
        });
        this.scope.connect(this.root, 'destroy', () => {
            if (this.scope.destroyed)
                return;
            // Someone else destroyed the dock (e.g. the shell tearing down
            // uiGroup at shutdown). 'destroy' handlers run before Clutter
            // destroys the children, so release everything *now*, while the
            // items still exist, instead of letting their own destroy
            // handlers call back into a half-dead dock.
            this.rootDestroyed = true;
            this.destroy();
            this.health.requestRebuild('dock actor destroyed externally');
        });

        this.tooltip = new Tooltip(this.position, this.monitorRect);
        this.scope.add(() => this.tooltip.destroy());

        this.applyGeometry();
        this.applyStyle();

        this.visibility = new VisibilityController(this.scope.child('visibility'), this);
        this.connectSignals();
        this.reconcile(entries);
        this.built = true;

        Main.ctrlAltTabManager.addGroup(this.box, _('Dock'), 'user-bookmarks-symbolic', {
            focusCallback: () => this.focusFirstItem(),
        });
        this.scope.add(() => quietly(() => Main.ctrlAltTabManager.removeGroup(this.box)));

        this.scope.timeout(WATCHDOG_INTERVAL_MS, 'watchdog', () => {
            this.selfCheck();
            return true;
        });
        log.debug(`dock built on monitor ${this.monitorIndex} (${this.position}), icon ${this.iconSize}px`);
    }

    private computeFittedMetrics(entries: readonly Entry[]): DockMetrics {
        const separators = entries.filter(e => e.kind === 'separator').length;
        const available = (isHorizontal(this.position) ? this.stripRect.width : this.stripRect.height) - 16;
        const size = fitIconSize({
            requested: this.config['icon-size'],
            iconCount: entries.length - separators,
            separatorCount: separators,
            available,
            spacing: this.config['item-spacing'],
            margin: this.config['dock-margin'],
            maxScale: this.maxScale,
            spread: this.config['magnification-spread'],
        });
        return computeMetrics({
            iconSize: size,
            spacing: this.config['item-spacing'],
            margin: this.config['dock-margin'],
            maxScale: this.maxScale,
        });
    }

    /** Position root/strut/box and static cross positions of all slots. */
    private applyGeometry(): void {
        const m = this.metrics;
        const r = rootRect(this.position, this.stripRect, m);
        this.root.set_position(r.x, r.y);
        this.root.set_size(r.width, r.height);
        this.slider.set_size(r.width, r.height);
        this.box.set_size(r.width, r.height);

        this.strut?.destroy();
        this.strut = null;
        if (this.config['hide-mode'] === 'never') {
            const s = strutRect(this.position, this.monitorRect, m);
            const strut = new Clutter.Actor({name: 'harborDockStrut', reactive: false});
            strut.set_position(s.x - r.x, s.y - r.y);
            strut.set_size(s.width, s.height);
            // DND finds drop targets with PickMode.ALL, which also picks
            // non-reactive actors. A strut above the box swallowed every
            // drop, so drag-to-reorder did nothing in hide-mode 'never'.
            this.root.insert_child_below(strut, null);
            Shell.util_set_hidden_from_pick(strut, true);
            this.strut = strut;
            Main.layoutManager.trackChrome(strut, {affectsStruts: true});
        }

        for (const slot of this.slots)
            this.placeSlotCross(slot);
    }

    private rootLocal(axisStart: number, axisSize: number, crossStart: number, crossSize: number): Rect {
        return localRect(this.position, {x: 0, y: 0, width: this.root.width, height: this.root.height},
            axisStart, axisSize, crossStart, crossSize);
    }

    private separatorCross(): number {
        return Math.round(this.metrics.iconSize * 0.62);
    }

    private placeSlotCross(slot: SlotActor): void {
        const m = this.metrics;
        if (isDockItem(slot)) {
            const r = this.rootLocal(0, m.iconSize, m.margin + m.padCross, m.iconSize);
            slot.set_position(r.x, r.y);
            const pivot = this.position === 'left' ? [0, 0.5] : this.position === 'right' ? [1, 0.5] : [0.5, 1];
            slot.set_pivot_point(pivot[0], pivot[1]);
            const ind = this.rootLocal(0, m.iconSize, m.margin, m.padCross);
            slot.indicator.set_position(ind.x, ind.y);
            slot.indicator.set_size(ind.width, ind.height);
        } else {
            const len = this.separatorCross();
            const r = this.rootLocal(0, 1, m.margin + m.padCross + (m.iconSize - len) / 2, len);
            slot.set_position(r.x, r.y);
            slot.set_size(r.width, r.height);
        }
    }

    applyStyle(): void {
        const theme = this.config.theme;
        const dark = theme === 'dark' ||
            (theme === 'auto' && St.Settings.get().color_scheme !== St.SystemColorScheme.PREFER_LIGHT);
        this.root.remove_style_class_name(dark ? 'light' : 'dark');
        this.root.add_style_class_name(dark ? 'dark' : 'light');
        this.tooltip.setDark(dark);
        const rgb = dark ? '30, 30, 34' : '246, 246, 250';
        const alpha = this.config['background-opacity'].toFixed(3);
        const radius = Math.min(this.config['corner-radius'], Math.floor(this.metrics.thickness / 2));
        this.background.style = `background-color: rgba(${rgb}, ${alpha}); border-radius: ${radius}px;`;
    }

    private connectSignals(): void {
        const scope = this.scope;
        scope.connect(this.box, 'notify::hover', () => this.onHoverChanged());
        scope.connect(this.box, 'captured-event', (_a: unknown, event: Clutter.Event) => {
            const type = event.type();
            if (type === Clutter.EventType.MOTION)
                this.onMotion(event);
            else if (type === Clutter.EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_SECONDARY)
                return this.onSecondaryPress(event);
            return Clutter.EVENT_PROPAGATE;
        }, Clutter.EVENT_PROPAGATE);

        scope.connect(St.Settings.get(), 'notify::color-scheme', () => this.applyStyle());
        scope.connect(St.Settings.get(), 'notify::enable-animations', () => this.queueFrame());

        // Icon self-healing triggers.
        const reloadAll = (reason: string) => () => this.reloadIcons(reason);
        scope.connect(St.TextureCache.get_default(), 'icon-theme-changed', reloadAll('icon theme changed'));
        scope.connect(global.display, 'gl-video-memory-purged', reloadAll('GPU memory purged'));
        scope.connect(LoginManager.getLoginManager(), 'prepare-for-sleep',
            (_lm: unknown, aboutToSuspend: boolean) => {
                if (!aboutToSuspend)
                    scope.timeout(1500, 'resume-reload', () => this.reloadIcons('resumed from suspend'));
            });
        scope.connect(St.ThemeContext.get_for_stage(global.stage), 'notify::scale-factor',
            () => this.requestRebuild('scale factor changed'));

        // Attention requests.
        const onAttention = (_d: unknown, win: Meta.Window) => {
            if (win === global.display.focus_window)
                return;
            const app = appForWindow(win);
            const item = app ? this.findSlot(app.get_id()) : null;
            if (item instanceof AppItem)
                item.setAttention(true);
        };
        scope.connect(global.display, 'window-demands-attention', onAttention);
        scope.connect(global.display, 'window-marked-urgent', onAttention);
        scope.connect(global.display, 'notify::focus-window', () => {
            const win = global.display.focus_window;
            const app = win ? appForWindow(win) : null;
            const item = app ? this.findSlot(app.get_id()) : null;
            if (item instanceof AppItem)
                item.setAttention(false);
        });

        // Window counts per workspace when isolating workspaces.
        scope.connect(global.workspace_manager, 'active-workspace-changed', () => this.syncIndicators());

        // Drags started in the overview (app grid) can be dropped on the dock.
        scope.connect(Main.overview, 'item-drag-begin', () => {
            this.externalDrag = true;
            this.beginDrag();
        });
        const endExternal = () => {
            if (!this.externalDrag)
                return;
            this.externalDrag = false;
            this.endDrag();
        };
        scope.connect(Main.overview, 'item-drag-end', endExternal);
        scope.connect(Main.overview, 'item-drag-cancelled', endExternal);

        // Keyboard focus inside the dock reveals it.
        scope.connect(global.stage, 'notify::key-focus', () => {
            const focus = global.stage.get_key_focus();
            this.visibility.set('revealed', !!focus && this.box.contains(focus));
        });
    }

    // ----- model reconciliation -------------------------------------------

    private createSlot(entry: Entry): SlotActor {
        switch (entry.kind) {
        case 'app':
            return new AppItem(this, entry.app, entry.pinned);
        case 'show-apps':
            return new ShowAppsItem(this, entry.key);
        case 'trash':
            return new TrashItem(this, entry.key);
        default:
            return new DockSeparator(entry.key, !isHorizontal(this.position));
        }
    }

    /** What each slot or entry is bound to, for identity checks (apps only). */
    private static slotIdentity(slots: readonly SlotActor[]): Map<string, unknown> {
        return new Map(slots.filter(s => s instanceof AppItem).map(s => [s.itemKey, (s as AppItem).app]));
    }

    private static entryIdentity(entries: readonly Entry[]): Map<string, unknown> {
        return new Map(entries.filter(e => e.kind === 'app').map(e => [e.key, e.app]));
    }

    private reconcile(prebuilt?: Entry[]): void {
        attempt('reconcile', () => {
            const entries = prebuilt ?? this.model.build();
            const live = this.slots.filter(s => !s.leaving);
            const plan = planReconcile(live.map(s => s.itemKey), entries.map(e => e.key), {
                current: Dock.slotIdentity(live),
                next: Dock.entryIdentity(entries),
            });
            const byKey = new Map(live.map(s => [s.itemKey, s]));
            const entryByKey = new Map(entries.map(e => [e.key, e]));
            const animate = this.built && this.animationsEnabled;

            // Same key, new Shell.App: rebuild the item in place, without an
            // animation. The old item would show a stopped app: no running
            // dot, a fallback icon and clicks that do nothing.
            for (const key of plan.replace) {
                const old = byKey.get(key);
                const entry = entryByKey.get(key);
                if (!old || !entry || key === this.dragKey)
                    continue;
                const fresh = this.createSlot(entry);
                fresh.presence = old.presence;
                fresh.presenceTarget = old.presenceTarget;
                this.addSlotActor(fresh);
                this.slots[this.slots.indexOf(old)] = fresh;
                byKey.set(key, fresh);
                if (this.tooltip.visibleFor === old)
                    this.tooltip.hide();
                old.destroy();
                log.debug(`rebuilt ${key}: its app object changed`);
            }

            for (const key of plan.remove) {
                const slot = byKey.get(key);
                if (!slot)
                    continue;
                slot.leaving = true;
                slot.presenceTarget = 0;
                if (!animate)
                    slot.presence = 0;
            }

            // Fit icon size to the new item count; relayout everything if it changed.
            const fitted = this.computeFittedMetrics(entries);
            if (fitted.iconSize !== this.metrics.iconSize) {
                this.metrics = fitted;
                this.applyGeometry();
                this.applyStyle();
                for (const slot of this.slots) {
                    if (isDockItem(slot))
                        slot.applyGeometry();
                }
            }

            const next: SlotActor[] = [];
            for (const key of plan.order) {
                let slot = byKey.get(key);
                const entry = entryByKey.get(key)!;
                if (!slot) {
                    slot = this.createSlot(entry);
                    slot.presence = animate ? 0 : 1;
                    this.addSlotActor(slot);
                }
                if (slot instanceof AppItem && entry.kind === 'app')
                    slot.setPinned(entry.pinned);
                if (slot.itemKey !== this.dragKey)
                    slot.presenceTarget = 1;
                next.push(slot);
            }
            this.unpinning.clear();

            // Keep leaving slots where they were so they collapse in place.
            const leaving = this.slots.filter(s => s.leaving);
            for (const slot of leaving) {
                const oldIndex = this.slots.indexOf(slot);
                const before = this.slots.slice(0, oldIndex).reverse().find(s => next.includes(s));
                const at = before ? next.indexOf(before) + 1 : 0;
                next.splice(at, 0, slot);
            }
            this.slots = next;
            this.gapIndex = -1;
            this.gapPresence = 0;
            this.gapTarget = 0;
            this.queueFrame();
            this.visibility?.recheck();
        }, undefined, 'fatal');
    }

    private addSlotActor(slot: SlotActor): void {
        if (isDockItem(slot)) {
            this.box.add_child(slot.indicator);
            this.box.add_child(slot);
            slot.itemScope.connect(slot, 'notify::hover', () => this.queueTooltip());
        } else {
            this.box.insert_child_above(slot, this.background);
        }
        this.placeSlotCross(slot);
    }

    private findSlot(key: string): SlotActor | null {
        return this.slots.find(s => s.itemKey === key && !s.leaving) ?? null;
    }

    private syncIndicators(): void {
        for (const slot of this.slots) {
            if (slot instanceof AppItem)
                slot.syncIndicator();
        }
    }

    private reloadIcons(reason: string): void {
        log.info(`reloading icons: ${reason}`);
        for (const slot of this.slots) {
            if (isDockItem(slot))
                slot.reloadIcon();
        }
    }

    // ----- input -----------------------------------------------------------

    private onHoverChanged(): void {
        const hovered = this.box.hover && !this.concealed;
        if (hovered === this.hovered)
            return;
        this.hovered = hovered;
        this.amountTarget = hovered && this.canMagnify() ? 1 : 0;
        this.visibility.set('hovered', hovered);
        if (!hovered)
            this.queueTooltip();
        this.queueFrame();
    }

    private canMagnify(): boolean {
        return this.maxScale > 1 && !this.menuOpen && !this.dragKey && !this.externalDrag;
    }

    private onMotion(event: Clutter.Event): void {
        const [x, y] = event.get_coords();
        const [ok, lx, ly] = this.box.transform_stage_point(x, y);
        if (!ok)
            return;
        this.pointer = isHorizontal(this.position) ? lx : ly;
        if (this.hovered && this.canMagnify())
            this.amountTarget = 1;
        this.queueFrame();
    }

    private queueTooltip(): void {
        this.tooltipTimer = this.scope.clear(this.tooltipTimer);
        const hovered = this.slots.find(s => isDockItem(s) && s.hover && !s.leaving) as DockItem | undefined;
        const showing = this.tooltip.visibleFor;
        if (!hovered || !this.config['show-tooltips'] || this.menuOpen || this.dragKey) {
            // Small delay avoids flicker when moving between icons.
            this.tooltipTimer = this.scope.timeout(60, 'tooltip-hide', () => {
                this.tooltipTimer = 0;
                if (!this.slots.some(s => isDockItem(s) && s.hover))
                    this.tooltip.hide();
            });
            return;
        }
        if (showing) {
            this.tooltip.show(hovered, hovered.tooltip, false);
            return;
        }
        this.tooltipTimer = this.scope.timeout(TOOLTIP_DELAY_MS, 'tooltip-show', () => {
            this.tooltipTimer = 0;
            if (hovered.hover && !this.menuOpen)
                this.tooltip.show(hovered, hovered.tooltip, this.animationsEnabled);
        });
    }

    private focusFirstItem(): void {
        const first = this.slots.find(s => isDockItem(s) && !s.leaving) as DockItem | undefined;
        first?.grab_key_focus();
    }

    /** Right click on the plate itself (not on an item) opens the dock menu. */
    private onSecondaryPress(event: Clutter.Event): boolean {
        // Items sit above the box in the pick, so the event actor is the box
        // only for the plate, separators and gaps; items open their own menu.
        if (global.stage.get_event_actor(event) !== this.box)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        const [px, py] = this.background.get_transformed_position();
        const [pw, ph] = this.background.get_transformed_size();
        if (!containsPoint({x: px, y: py, width: pw, height: ph}, x, y))
            return Clutter.EVENT_PROPAGATE;
        this.dockMenu.open(x, y);
        return Clutter.EVENT_STOP;
    }

    // ----- drag and drop (DND target interface on box._delegate) ----------

    private beginDrag(): void {
        this.visibility.set('dragging', true);
        this.amountTarget = 0;
        this.tooltip.hide();
        if (!this.dragMonitor) {
            this.dragMonitor = {
                dragMotion: guard('drag monitor', (event: {targetActor: Clutter.Actor}) => {
                    if (!event.targetActor || !this.box.contains(event.targetActor))
                        this.setGap(-1);
                    return DND.DragMotionResult.CONTINUE;
                }, DND.DragMotionResult.CONTINUE),
            };
            DND.addDragMonitor(this.dragMonitor);
        }
        this.queueFrame();
    }

    private endDrag(): void {
        if (this.dragKey || this.externalDrag)
            return;
        if (this.dragMonitor) {
            DND.removeDragMonitor(this.dragMonitor);
            this.dragMonitor = null;
        }
        this.setGap(-1);
        this.visibility.set('dragging', false);
        if (this.hovered && this.canMagnify())
            this.amountTarget = 1;
        this.queueFrame();
    }

    private setGap(index: number): void {
        if (index < 0) {
            this.gapTarget = 0;
        } else {
            if (index !== this.gapIndex) {
                this.gapIndex = index;
                this.gapPresence = this.animationsEnabled ? Math.min(this.gapPresence, 0.4) : 1;
            }
            this.gapTarget = 1;
        }
        this.queueFrame();
    }

    private static appFromSource(source: unknown): Shell.App | null {
        const app = (source as {app?: unknown} | null)?.app;
        return app instanceof Shell.App ? app : null;
    }

    /** Slot index (in this.slots) before which a dropped app would be pinned. */
    private dropSlotIndex(axis: number, app: Shell.App): number {
        const m = this.metrics;
        const specs: SlotSpec[] = this.slots.map(s => ({
            kind: isDockItem(s) ? 'icon' : 'separator',
            presence: s.presence,
        }));
        const {slots: rest, length} = restSlots(specs, m);
        const offset = this.restOffset(length);
        const pinned: {index: number; center: number}[] = [];
        this.slots.forEach((s, i) => {
            if (s instanceof AppItem && s.pinned && !s.leaving && s.app !== app)
                pinned.push({index: i, center: offset + rest[i].start + rest[i].size / 2});
        });
        if (pinned.length === 0)
            return this.slots[0] instanceof ShowAppsItem ? 1 : 0;
        const k = insertionIndex(pinned.map(p => p.center), axis);
        return k < pinned.length ? pinned[k].index : pinned[pinned.length - 1].index + 1;
    }

    handleDragOver(source: unknown, _actor: Clutter.Actor, x: number, y: number): number {
        const app = Dock.appFromSource(source);
        if (!app || app.is_window_backed() || !global.settings.is_writable('favorite-apps'))
            return DND.DragMotionResult.NO_DROP;
        this.setGap(this.dropSlotIndex(isHorizontal(this.position) ? x : y, app));
        return source instanceof AppItem ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.COPY_DROP;
    }

    acceptDrop(source: unknown, _actor: Clutter.Actor, x: number, y: number): boolean {
        const app = Dock.appFromSource(source);
        if (!app || app.is_window_backed() || !global.settings.is_writable('favorite-apps'))
            return false;
        const index = this.dropSlotIndex(isHorizontal(this.position) ? x : y, app);
        const position = this.slots.slice(0, index)
            .filter(s => s instanceof AppItem && s.pinned && !s.leaving && s.app !== app).length;
        const id = app.get_id();
        const favorites = AppFavorites.getAppFavorites();
        const laters = global.compositor.get_laters();
        laters.add(Meta.LaterType.BEFORE_REDRAW, guard('pin from drop', () => {
            if (favorites.isFavorite(id))
                favorites.moveFavoriteToPos(id, position);
            else
                favorites.addFavoriteAtPos(id, position);
            return GLib.SOURCE_REMOVE;
        }, GLib.SOURCE_REMOVE));
        this.setGap(-1);
        return true;
    }

    // ----- animation loop ----------------------------------------------------

    private queueFrame(): void {
        if (this.scope.destroyed)
            return;
        if (this.isSettled()) {
            this.applyFrame();
            this.finishSettled();
            return;
        }
        if (!this.timeline) {
            this.timeline = new Clutter.Timeline({actor: this.box, duration: 1000, repeat_count: -1});
            this.scope.connect(this.timeline, 'new-frame', () => this.tick());
            const timeline = this.timeline;
            this.scope.add(() => quietly(() => timeline.stop()));
        }
        if (!this.timeline.is_playing()) {
            this.lastTick = 0;
            this.timeline.start();
        }
    }

    private isSettled(): boolean {
        if (this.amount !== this.amountTarget || this.gapPresence !== this.gapTarget)
            return false;
        return this.slots.every(s => s.presence === s.presenceTarget);
    }

    private tick(): void {
        const now = nowMs();
        const dt = this.lastTick ? Math.min(50, now - this.lastTick) : 16;
        this.lastTick = now;
        const snap = !this.animationsEnabled;
        const tauAmount = this.amountTarget > this.amount ? TAU_MAGNIFY_IN : TAU_MAGNIFY_OUT;
        this.amount = snap ? this.amountTarget : approach(this.amount, this.amountTarget, dt, tauAmount);
        this.gapPresence = snap ? this.gapTarget : approach(this.gapPresence, this.gapTarget, dt, TAU_GAP);
        for (const slot of this.slots) {
            slot.presence = snap ? slot.presenceTarget
                : approach(slot.presence, slot.presenceTarget, dt, TAU_PRESENCE);
        }
        this.applyFrame();
        if (this.isSettled()) {
            this.timeline?.stop();
            this.finishSettled();
        }
    }

    private finishSettled(): void {
        if (this.gapTarget === 0 && this.gapPresence === 0)
            this.gapIndex = -1;
        const dead = this.slots.filter(s => s.leaving && s.presence === 0);
        if (dead.length > 0) {
            this.slots = this.slots.filter(s => !dead.includes(s));
            for (const slot of dead)
                slot.destroy();
            this.visibility.recheck();
            // The frame still lists the removed slots; recompute it so the
            // icon rectangles below match the slots that remain.
            this.applyFrame();
        }
        this.syncIconGeometry();
    }

    /**
     * Tell each app's windows where its icon rests, in screen coordinates.
     * Uses the rest layout (not the magnified one, and as if revealed), so
     * the target does not move with the pointer or with intellihide. Items
     * skip the update when their rectangle did not change.
     */
    private syncIconGeometry(): void {
        const f = this.frame;
        if (!f || f.rest.length !== this.slots.length)
            return;
        const m = this.metrics;
        this.slots.forEach((slot, i) => {
            if (!(slot instanceof AppItem) || slot.leaving || slot.presence < 1)
                return;
            const r = f.rest[i];
            const local = this.rootLocal(r.start, r.size, m.margin + m.padCross, m.iconSize);
            slot.setIconRect({
                x: Math.round(this.root.x + local.x),
                y: Math.round(this.root.y + local.y),
                width: Math.max(1, Math.round(local.width)),
                height: Math.max(1, Math.round(local.height)),
            });
        });
    }

    private restOffset(length: number): number {
        const axisLength = isHorizontal(this.position) ? this.root.width : this.root.height;
        return Math.round((axisLength - (length + 2 * this.metrics.padAxis)) / 2) + this.metrics.padAxis;
    }

    private applyFrame(): void {
        attempt('apply frame', () => this.applyFrameUnsafe(), undefined, 'fatal');
    }

    private applyFrameUnsafe(): void {
        const m = this.metrics;
        const horizontal = isHorizontal(this.position);
        const specs: SlotSpec[] = [];
        const slotSpecIndex: number[] = [];
        this.slots.forEach((slot, i) => {
            if (i === this.gapIndex && this.gapPresence > 0)
                specs.push({kind: 'gap', presence: this.gapPresence});
            slotSpecIndex.push(specs.length);
            specs.push({kind: isDockItem(slot) ? 'icon' : 'separator', presence: slot.presence});
        });
        if (this.gapIndex >= this.slots.length && this.gapPresence > 0)
            specs.push({kind: 'gap', presence: this.gapPresence});

        const {slots: rest, length} = restSlots(specs, m);
        const offset = this.restOffset(length);
        const absolute = rest.map(r => ({...r, start: r.start + offset}));
        const pointer = this.amount > 0 ? this.pointer : null;
        const placement = placeSlots(absolute, pointer, {
            iconSize: m.iconSize,
            maxScale: this.maxScale,
            spread: this.config['magnification-spread'],
            amount: this.amount,
        });

        this.slots.forEach((slot, i) => {
            const placed = placement.slots[slotSpecIndex[i]];
            const opacity = Math.round(Math.min(1, slot.presence) * 255);
            if (isDockItem(slot)) {
                const scale = placed.size / m.iconSize;
                const t = placed.center - m.iconSize / 2;
                slot.set_scale(scale, scale);
                slot.opacity = opacity;
                if (horizontal) {
                    slot.translation_x = t;
                    slot.indicator.translation_x = t;
                } else {
                    slot.translation_y = t;
                    slot.indicator.translation_y = t;
                }
                slot.indicator.opacity = opacity;
                slot.reactive = !slot.leaving && slot.presence > 0.5;
            } else {
                const t = placed.center - 0.5;
                slot.opacity = opacity;
                if (horizontal)
                    slot.translation_x = t;
                else
                    slot.translation_y = t;
            }
        });

        const empty = this.slots.length === 0;
        const bgStart = empty ? offset - m.padAxis : placement.start - m.padAxis;
        const bgEnd = empty ? offset + m.padAxis : placement.end + m.padAxis;
        const bg = this.rootLocal(bgStart, bgEnd - bgStart, m.margin, m.thickness);
        this.background.set_position(bg.x, bg.y);
        this.background.set_size(Math.max(1, bg.width), Math.max(1, bg.height));

        this.frame = {
            rest: slotSpecIndex.map(j => absolute[j]),
            placement,
            bgStart,
            bgEnd,
        };
        this.box.setHitRect(this.hitRect());
        this.tooltip.reposition();
    }

    private hitRect(): Rect {
        const f = this.frame;
        if (!f || this.concealed)
            return {x: 0, y: 0, width: 0, height: 0};
        const m = this.metrics;
        // While dragging, also accept drops a little beside/above the plate.
        if (this.hovered || this.dragKey !== null || this.externalDrag) {
            const extra = m.iconSize * 0.5;
            const depth = m.margin + m.padCross + m.iconSize * this.maxScale + 6;
            return this.rootLocal(f.bgStart - extra, f.bgEnd - f.bgStart + 2 * extra, 0, depth);
        }
        return this.rootLocal(f.bgStart, f.bgEnd - f.bgStart, 0, m.margin + m.thickness);
    }

    // ----- VisibilityHost ---------------------------------------------------

    dockArea(): Rect {
        const m = this.metrics;
        const f = this.frame;
        const start = f ? f.bgStart : 0;
        const end = f ? f.bgEnd : 0;
        const local = this.rootLocal(start, end - start, 0, m.margin + m.thickness);
        return {x: this.root.x + local.x, y: this.root.y + local.y, width: local.width, height: local.height};
    }

    /** Monitor-relative axis span for the reveal trigger. */
    revealSpan(): {start: number; end: number} {
        const f = this.frame;
        const horizontal = isHorizontal(this.position);
        const inset = horizontal ? this.stripRect.x - this.monitorRect.x : this.stripRect.y - this.monitorRect.y;
        const length = horizontal ? this.stripRect.width : this.stripRect.height;
        if (!f)
            return {start: inset, end: inset + length};
        // Generous span so the user does not need to aim precisely.
        const pad = this.metrics.iconSize;
        return {start: inset + Math.max(0, f.bgStart - pad), end: inset + Math.min(length, f.bgEnd + pad)};
    }

    conceal(animate: boolean): void {
        this.concealed = true;
        this.hovered = false;
        this.amountTarget = 0;
        this.amount = 0;
        this.tooltip.hide();
        const offset = hiddenOffset(this.position, this.metrics);
        this.slider.remove_all_transitions();
        if (animate && this.animationsEnabled) {
            ease(this.slider, {
                translation_x: offset.x,
                translation_y: offset.y,
                opacity: 0,
                duration: SLIDE_MS,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
            });
        } else {
            this.slider.set_translation(offset.x, offset.y, 0);
            this.slider.opacity = 0;
        }
        this.applyFrame();
    }

    reveal(animate: boolean): void {
        this.concealed = false;
        this.slider.remove_all_transitions();
        if (animate && this.animationsEnabled) {
            ease(this.slider, {
                translation_x: 0,
                translation_y: 0,
                opacity: 255,
                duration: SLIDE_MS,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            this.slider.set_translation(0, 0, 0);
            this.slider.opacity = 255;
        }
        this.applyFrame();
        this.onHoverChanged();
    }

    // ----- config / health -----------------------------------------------------

    /** Apply a non-rebuild config change. */
    updateConfig(config: Config, mode: 'layout' | 'style' | 'behavior'): void {
        this.config = config;
        this.model.setConfig(config);
        if (mode === 'style' || mode === 'layout')
            this.applyStyle();
        if (mode === 'layout') {
            this.syncIndicators();
            this.queueFrame();
        }
    }

    /** Overview dash reservation height (bottom docks on the primary monitor). */
    overviewReserve(): number {
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return computeOverviewReserve({
            position: this.position,
            onPrimaryMonitor: this.monitorIndex === Main.layoutManager.primaryIndex,
            metrics: this.metrics,
            maxScale: this.maxScale,
            scaleFactor,
        });
    }

    /** Watchdog: verify invariants and repair what can be repaired in place. */
    selfCheck(): void {
        if (this.scope.destroyed)
            return;
        if (this.root.get_parent() !== Main.layoutManager.uiGroup) {
            this.health.requestRebuild('dock root detached from the stage');
            return;
        }
        const m = Main.layoutManager.monitors[this.monitorIndex];
        if (!m || m.x !== this.monitorRect.x || m.y !== this.monitorRect.y ||
            m.width !== this.monitorRect.width || m.height !== this.monitorRect.height) {
            this.requestRebuild('monitor geometry changed');
            return;
        }
        const now = nowMs();
        let repaired = 0;
        for (const slot of this.slots) {
            if (isDockItem(slot) && !slot.leaving && !slot.checkIcon(now)) {
                slot.reloadIcon();
                repaired++;
            }
        }
        if (repaired > 0)
            log.warn(`watchdog: reloaded ${repaired} blank icon(s)`);

        let bounces = 0;
        for (const slot of this.slots) {
            if (isDockItem(slot) && !slot.checkBounce())
                bounces++;
        }
        if (bounces > 0)
            log.warn(`watchdog: reset ${bounces} stuck bounce(s)`);

        const entries = this.model.build();
        const live = this.slots.filter(s => !s.leaving);
        const plan = planReconcile(live.map(s => s.itemKey), entries.map(e => e.key), {
            current: Dock.slotIdentity(live),
            next: Dock.entryIdentity(entries),
        });
        const inOrder = plan.order.join('|') === live.map(s => s.itemKey).join('|');
        if (!inOrder || plan.replace.length > 0) {
            log.warn('watchdog: dock items out of sync with the model, reconciling');
            this.reconcile(entries);
        }
        if (this.timeline?.is_playing() && this.isSettled())
            this.timeline.stop();
    }

    /** Pointer currently over the dock (used by tests and the runtime). */
    containsPointer(): boolean {
        const [x, y] = global.get_pointer();
        return containsPoint(this.dockArea(), x, y);
    }

    destroy(): void {
        if (this.dragMonitor) {
            DND.removeDragMonitor(this.dragMonitor);
            this.dragMonitor = null;
        }
        this.scope.destroy();
    }
}

