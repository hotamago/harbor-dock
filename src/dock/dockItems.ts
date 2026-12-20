/**
 * Dock item actors.
 *
 *   DockItem (St.Button)          <- magnification: translation + scale, set by Dock
 *     └ iconBin (St.Widget)       <- bounce: translation along the cross axis
 *         └ St.Icon               <- rendered at renderSize, scaled down to iconSize
 *
 * Icons are rendered at the magnified size and scaled down at rest so the
 * magnified icon is sharp. Each item can verify that its texture exists
 * (checkIcon) and rebuild its St.Icon when it went blank: this is the
 * self-healing path for the "dock lost all its icons" failure mode.
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {decideClick, type ClickAction} from '../lib/policy.ts';
import type {Rect} from '../lib/layout.ts';
import {attempt, guard, quietly} from '../core/guard.ts';
import {ease} from '../core/ease.ts';
import {log, nowMs} from '../core/log.ts';
import type {Scope} from '../core/scope.ts';
import type {DockContext} from './context.ts';
import {addDockSettingsItem, attachMenu} from './menus.ts';
import {
    activateApp, appWindows, cycleWindows, focusedApp, launchApp, leaveOverview, minimizeApp,
    openNewWindow, restoreApp, workspaceWindowCounts,
} from './windows.ts';

const FALLBACK_ICON = 'application-x-executable';
const BLANK_ICON_GRACE_MS = 3000;
const SCROLL_THROTTLE_MS = 250;
const LAUNCH_BOUNCE_TIMEOUT_MS = 8000;

export type ItemKind = 'app' | 'show-apps' | 'trash';

/** Cross-axis unit vector pointing from the screen edge into the screen. */
function inwardVector(ctx: DockContext): [number, number] {
    switch (ctx.position) {
    case 'left':
        return [1, 0];
    case 'right':
        return [-1, 0];
    default:
        return [0, -1];
    }
}

export class DockItem extends St.Button {
    static {
        GObject.registerClass({GTypeName: 'HarborDockItem'}, this);
    }

    itemKey!: string;
    itemKind!: ItemKind;
    /** Animated by Dock: 0 = collapsed, 1 = fully present. */
    presence!: number;
    presenceTarget!: number;
    /** Set when the model dropped this item; destroyed once collapsed. */
    leaving!: boolean;
    /** Running-indicator actor; Dock places it in its indicator layer. */
    indicator!: St.Widget;
    private dots!: St.BoxLayout;

    protected ctx!: DockContext;
    /** Owns everything tied to this item's lifetime. */
    readonly itemScope!: Scope;
    protected iconBin!: St.Widget;
    protected iconActor: St.Icon | null = null;
    protected tooltipText = '';
    private blankSince = 0;
    private bouncesLeft = 0;
    private bounceUntil: (() => boolean) | null = null;
    private bouncing = false;
    private pressEffect: Clutter.BrightnessContrastEffect | null = null;

    constructor(ctx: DockContext, key: string, kind: ItemKind) {
        super({
            style_class: 'harbor-dock-item',
            reactive: true,
            can_focus: true,
            track_hover: true,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO,
            x_expand: false,
            y_expand: false,
        });
        this.ctx = ctx;
        this.itemKey = key;
        this.itemKind = kind;
        this.presence = 0;
        this.presenceTarget = 1;
        this.leaving = false;
        (this as {itemScope: Scope}).itemScope = ctx.scope.child(`item:${key}`);

        this.iconBin = new St.Widget({style_class: 'harbor-dock-icon-bin'});
        this.set_child(this.iconBin);

        this.indicator = new St.Widget({
            style_class: 'harbor-dock-indicator',
            layout_manager: new Clutter.BinLayout(),
            reactive: false,
            visible: false,
        });
        this.dots = new St.BoxLayout({
            style_class: 'harbor-dock-indicator-dots',
            orientation: ctx.position === 'bottom' ? Clutter.Orientation.HORIZONTAL : Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        });
        this.indicator.add_child(this.dots);

        this.pressEffect = new Clutter.BrightnessContrastEffect({enabled: false});
        this.pressEffect.set_brightness(-0.28);
        this.iconBin.add_effect(this.pressEffect);

        this.itemScope.connect(this, 'notify::pressed', () => {
            if (this.pressEffect)
                this.pressEffect.enabled = this.pressed;
        });
        this.itemScope.connect(this, 'clicked', (_self: DockItem, button: number) => this.onClicked(button));
        this.itemScope.connect(this, 'notify::mapped', () => {
            if (!this.mapped && (this.bouncing || this.bounceTransitionRunning()))
                this.resetBounce();
        });
        this.itemScope.connect(this, 'destroy', () => this.onDestroy());

        // Subclasses call reloadIcon() at the end of their constructor, once
        // the fields currentGIcon() depends on are initialised.
        this.applySize();
    }

    /** Text shown in the tooltip above the item. */
    get tooltip(): string {
        return this.tooltipText;
    }

    private applySize(): void {
        const size = this.ctx.iconSize;
        this.set_size(size, size);
        this.iconBin.set_size(size, size);
    }

    /** Re-apply sizes and rebuild the icon (after a metrics change). */
    applyGeometry(): void {
        this.applySize();
        this.reloadIcon();
    }

    /** Subclasses return the icon to show. */
    protected currentGIcon(): Gio.Icon {
        return new Gio.ThemedIcon({name: FALLBACK_ICON});
    }

    protected setTooltipText(text: string): void {
        this.tooltipText = text;
        this.accessible_name = text;
    }

    reloadIcon(): void {
        attempt(`reload icon ${this.itemKey}`, () => {
            this.iconActor?.destroy();
            const render = this.ctx.renderSize;
            let gicon: Gio.Icon;
            try {
                gicon = this.currentGIcon();
            } catch (e) {
                log.error(`icon for ${this.itemKey}`, e);
                gicon = new Gio.ThemedIcon({name: FALLBACK_ICON});
            }
            const icon = new St.Icon({
                style_class: 'harbor-dock-icon',
                gicon,
                fallback_icon_name: FALLBACK_ICON,
                icon_size: render,
                width: render,
                height: render,
                reactive: false,
            });
            const scale = this.ctx.iconSize / render;
            icon.set_pivot_point(0, 0);
            icon.set_scale(scale, scale);
            // Smooth minification of the large texture (mipmaps).
            this.itemScope.connect(icon, 'child-added', (_i: St.Icon, child: Clutter.Actor) => {
                quietly(() => child.set_content_scaling_filters(
                    Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR));
            });
            this.iconBin.add_child(icon);
            this.iconActor = icon;
            this.blankSince = 0;
        });
    }

    /**
     * Self-check used by the watchdog. Returns false when the icon has had
     * no texture for longer than the grace period while visible.
     */
    checkIcon(now = nowMs()): boolean {
        const icon = this.iconActor;
        if (!icon)
            return false;
        if (!icon.mapped)
            return true;
        if (icon.get_n_children() > 0) {
            this.blankSince = 0;
            return true;
        }
        if (!this.blankSince) {
            this.blankSince = now;
            return true;
        }
        return now - this.blankSince < BLANK_ICON_GRACE_MS;
    }

    // ----- bounce ------------------------------------------------------
    //
    // Invariant: `bouncing` is true only while a translation transition is
    // running on iconBin. Clutter creates no transition for an unmapped
    // actor (the dock hides while a window is fullscreen), so ease() then
    // calls onStopped synchronously. A bounce loop that recursed on that
    // ran until the stack overflowed and left the icon stuck half an icon
    // up. So: no bouncing while unmapped, a synchronous stop ends the
    // bounce, unmapping cancels it, and the watchdog repairs violations.

    /** macOS-style bounce. `until` keeps bouncing while it returns true. */
    bounce(times: number, until: (() => boolean) | null = null): void {
        if (!this.ctx.animationsEnabled || this.ctx.safeMode || !this.mapped)
            return;
        this.bouncesLeft = Math.max(this.bouncesLeft, times);
        if (until)
            this.bounceUntil = until;
        if (!this.bouncing)
            this.bounceOnce();
    }

    stopBounce(): void {
        this.bouncesLeft = 0;
        this.bounceUntil = null;
    }

    /** Stop now and put the icon back at rest. */
    private resetBounce(): void {
        this.stopBounce();
        this.bouncing = false;
        quietly(() => {
            this.iconBin.remove_transition('translation-x');
            this.iconBin.remove_transition('translation-y');
            this.iconBin.set_translation(0, 0, 0);
        });
    }

    private bounceTransitionRunning(): boolean {
        return !!(this.iconBin.get_transition('translation-x') ?? this.iconBin.get_transition('translation-y'));
    }

    /**
     * Watchdog check: returns false (after repairing) when the icon was
     * left off its rest position or `bouncing` has no transition behind it.
     */
    checkBounce(): boolean {
        if (this.itemScope.destroyed)
            return true;
        const displaced = this.iconBin.translation_x !== 0 || this.iconBin.translation_y !== 0;
        const running = this.bounceTransitionRunning();
        if (this.bouncing ? running : !displaced)
            return true;
        this.resetBounce();
        return false;
    }

    private bounceOnce(): void {
        if (this.itemScope.destroyed || !this.mapped) {
            this.resetBounce();
            return;
        }
        const [vx, vy] = inwardVector(this.ctx);
        const height = this.ctx.iconSize * 0.5;
        this.bouncing = true;
        let upStarted = false;
        ease(this.iconBin, {
            translation_x: vx * height,
            translation_y: vy * height,
            duration: 200,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: guard('bounce up', (finished: boolean) => {
                // Stopped before ease() returned: no transition was created.
                if (!upStarted || !finished || this.itemScope.destroyed) {
                    this.resetBounce();
                    return;
                }
                let downStarted = false;
                ease(this.iconBin, {
                    translation_x: 0,
                    translation_y: 0,
                    duration: 230,
                    mode: Clutter.AnimationMode.EASE_IN_QUAD,
                    onStopped: guard('bounce down', (finishedDown: boolean) => {
                        this.bouncesLeft = Math.max(0, this.bouncesLeft - 1);
                        const more = this.bouncesLeft > 0 || (this.bounceUntil?.() ?? false);
                        if (downStarted && finishedDown && more && !this.itemScope.destroyed)
                            this.bounceOnce();
                        else
                            this.resetBounce();
                    }),
                });
                downStarted = true;
            }),
        });
        upStarted = true;
    }

    // ----- indicator ---------------------------------------------------

    protected setIndicator(count: number, attention = false): void {
        const style = this.ctx.config['indicator-style'];
        const dots = style === 'none' ? 0 : style === 'dot' ? Math.min(1, count) : Math.min(3, count);
        const box = this.dots;
        if (box.get_n_children() !== dots) {
            box.destroy_all_children();
            for (let i = 0; i < dots; i++)
                box.add_child(new St.Widget({style_class: 'harbor-dock-indicator-dot', reactive: false}));
        }
        this.indicator.visible = dots > 0;
        if (attention)
            this.indicator.add_style_class_name('attention');
        else
            this.indicator.remove_style_class_name('attention');
    }

    // ----- input -------------------------------------------------------

    protected onClicked(_button: number): void {
        // Overridden.
    }

    /** Open the item's context menu, if any. */
    openMenu(): void {
        // Overridden.
    }

    protected onDestroy(): void {
        this.stopBounce();
        this.indicator?.destroy();
        this.itemScope.destroy();
    }
}

/** Shared popup-menu plumbing for items. */
class MenuItemBase extends DockItem {
    static {
        GObject.registerClass({GTypeName: 'HarborDockMenuItemBase'}, this);
    }

    protected menu: PopupMenu.PopupMenu | null = null;

    constructor(ctx: DockContext, key: string, kind: ItemKind) {
        super(ctx, key, kind);

        const rightClick = new Clutter.ClickGesture({
            required_button: Clutter.BUTTON_SECONDARY,
            recognize_on_press: true,
        });
        this.itemScope.connect(rightClick, 'recognize', () => this.openMenu());
        this.add_action(rightClick);

        const longPress = new Clutter.LongPressGesture();
        this.itemScope.connect(longPress, 'recognize', () => this.openMenu());
        this.add_action(longPress);

        this.itemScope.connect(this, 'popup-menu', () => this.openMenu());
    }

    protected createMenu(): PopupMenu.PopupMenu | null {
        return null;
    }

    override openMenu(): void {
        if (!this.menu) {
            const menu = this.createMenu();
            if (!menu)
                return;
            this.menu = menu;
            attachMenu(this.itemScope, this, menu, open => {
                this.ctx.menuStateChanged(open);
                if (!open)
                    this.sync_hover();
            }, () => {
                if (this.menu === menu)
                    this.menu = null;
            });
            this.itemScope.add(() => {
                this.menu = null;
            });
        }
        this.ctx.prepareMenu();
        this.ctx.menuStateChanged(true);
        this.menu.open(BoxPointer.PopupAnimation.FULL);
    }
}

export class AppItem extends MenuItemBase {
    static {
        GObject.registerClass({GTypeName: 'HarborDockAppItem'}, this);
    }

    app!: Shell.App;
    pinned!: boolean;
    private attention = false;
    private lastScroll = 0;
    private scrollAccumulator = 0;
    private launchStarted = 0;
    private iconRect: Rect | null = null;

    constructor(ctx: DockContext, app: Shell.App, pinned: boolean) {
        super(ctx, app.get_id(), 'app');
        this.app = app;
        this.pinned = pinned;
        this.setTooltipText(app.get_name() ?? app.get_id());
        this.reloadIcon();

        this.itemScope.connect(app, 'notify::state', () => this.onStateChanged());
        this.itemScope.connect(app, 'windows-changed', () => {
            this.syncIndicator();
            this.applyIconRect();
        });
        this.itemScope.add(() => {
            // Leave no window pointing at an icon that is gone.
            if (this.iconRect) {
                this.iconRect = null;
                this.applyIconRect();
            }
        });
        this.itemScope.connect(app, 'notify::icon', () => this.reloadIcon());
        this.itemScope.connect(this, 'scroll-event', (_a: unknown, event: Clutter.Event) => this.onScroll(event),
            Clutter.EVENT_PROPAGATE);
        this.syncIndicator();

        if (!app.is_window_backed()) {
            // DND looks up `actor._delegate` for getDragActor()/source.app.
            (this as unknown as {_delegate: unknown})._delegate = this;
            const draggable = DND.makeDraggable(this, {});
            this.itemScope.connect(draggable, 'drag-begin', () => this.ctx.itemDragBegin(this.itemKey));
            this.itemScope.connect(draggable, 'drag-cancelled', () => this.ctx.itemDragCancelled(this.itemKey));
            this.itemScope.connect(draggable, 'drag-end', () => this.ctx.itemDragEnd(this.itemKey));
        }
    }

    protected override currentGIcon(): Gio.Icon {
        return this.app.get_icon() ?? new Gio.ThemedIcon({name: FALLBACK_ICON});
    }

    setPinned(pinned: boolean): void {
        this.pinned = pinned;
    }

    /**
     * Screen rectangle of the resting icon. Windows of the app get it as
     * their icon geometry, which the shell's minimize animation (and
     * effects such as Magic Lamp) fly towards.
     */
    setIconRect(rect: Rect | null): void {
        const old = this.iconRect;
        if (old && rect && old.x === rect.x && old.y === rect.y &&
            old.width === rect.width && old.height === rect.height)
            return;
        if (!old && !rect)
            return;
        this.iconRect = rect;
        this.applyIconRect();
    }

    private applyIconRect(): void {
        const r = this.iconRect;
        const rect = r ? new Mtk.Rectangle({x: r.x, y: r.y, width: r.width, height: r.height}) : null;
        for (const win of this.app.get_windows())
            quietly(() => win.set_icon_geometry(rect));
    }

    /** Called by DND to build the actor that follows the pointer. */
    getDragActor(): Clutter.Actor {
        return this.app.create_icon_texture(this.ctx.iconSize);
    }

    getDragActorSource(): Clutter.Actor {
        return this.iconBin;
    }

    get running(): boolean {
        return this.app.state !== Shell.AppState.STOPPED;
    }

    private windows() {
        return appWindows(this.app, this.ctx.config['isolate-workspaces']);
    }

    syncIndicator(): void {
        const count = this.running ? Math.max(1, this.windows().length) : 0;
        this.setIndicator(count, this.attention);
    }

    setAttention(on: boolean): void {
        if (this.attention === on)
            return;
        this.attention = on;
        this.syncIndicator();
        if (on && this.ctx.config['bounce-on-attention'])
            this.bounce(3);
    }

    private onStateChanged(): void {
        this.syncIndicator();
        if (this.app.state === Shell.AppState.STARTING && this.ctx.config['bounce-on-launch'])
            this.startLaunchBounce();
        if (this.app.state !== Shell.AppState.STARTING && this.launchStarted)
            this.launchStarted = 0;
    }

    private startLaunchBounce(): void {
        if (!this.ctx.config['bounce-on-launch'])
            return;
        this.launchStarted = nowMs();
        this.bounce(1, () => this.launchStarted > 0 &&
            this.app.state !== Shell.AppState.RUNNING &&
            nowMs() - this.launchStarted < LAUNCH_BOUNCE_TIMEOUT_MS);
    }

    protected override onClicked(button: number): void {
        const event = Clutter.get_current_event();
        const state = event ? event.get_state() : 0;
        const ctrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const windows = this.windows();
        const here = workspaceWindowCounts(this.app);
        const decision = decideClick({
            button,
            ctrl,
            running: this.running,
            windowCount: windows.length,
            workspaceWindows: here.windows,
            workspaceMinimized: here.minimized,
            appFocused: focusedApp() === this.app,
            canOpenNewWindow: this.app.can_open_new_window(),
            action: this.ctx.config['click-action'] as ClickAction,
        });
        log.debug(`click ${this.itemKey}: ${decision}`);
        switch (decision) {
        case 'menu':
            this.openMenu();
            break;
        case 'launch':
            this.startLaunchBounce();
            launchApp(this.app);
            break;
        case 'new-window':
            this.startLaunchBounce();
            openNewWindow(this.app);
            break;
        case 'minimize':
            minimizeApp(this.app);
            break;
        case 'restore':
            restoreApp(this.app);
            break;
        case 'cycle':
            cycleWindows(this.app, 1);
            break;
        default:
            activateApp(this.app);
        }
    }

    private onScroll(event: Clutter.Event): boolean {
        if (this.ctx.config['scroll-action'] !== 'cycle-windows' || !this.running)
            return Clutter.EVENT_PROPAGATE;
        let step = 0;
        switch (event.get_scroll_direction()) {
        case Clutter.ScrollDirection.UP:
        case Clutter.ScrollDirection.LEFT:
            step = -1;
            break;
        case Clutter.ScrollDirection.DOWN:
        case Clutter.ScrollDirection.RIGHT:
            step = 1;
            break;
        case Clutter.ScrollDirection.SMOOTH: {
            const [dx, dy] = event.get_scroll_delta();
            this.scrollAccumulator += Math.abs(dy) >= Math.abs(dx) ? dy : dx;
            if (Math.abs(this.scrollAccumulator) >= 1) {
                step = this.scrollAccumulator > 0 ? 1 : -1;
                this.scrollAccumulator = 0;
            }
            break;
        }
        default:
            break;
        }
        const now = nowMs();
        if (step === 0 || now - this.lastScroll < SCROLL_THROTTLE_MS)
            return Clutter.EVENT_STOP;
        this.lastScroll = now;
        cycleWindows(this.app, step as 1 | -1);
        return Clutter.EVENT_STOP;
    }

    protected override createMenu(): PopupMenu.PopupMenu {
        const menu = new AppMenu(this, this.ctx.menuSide, {
            favoritesSection: true,
            showSingleWindow: true,
        });
        menu.setApp(this.app);
        return menu;
    }
}

export class ShowAppsItem extends MenuItemBase {
    static {
        GObject.registerClass({GTypeName: 'HarborDockShowAppsItem'}, this);
    }

    constructor(ctx: DockContext, key: string) {
        super(ctx, key, 'show-apps');
        this.setTooltipText(_('Applications'));
        this.reloadIcon();
    }

    protected override currentGIcon(): Gio.Icon {
        const file = Gio.File.new_for_path(`${this.ctx.extensionPath}/icons/harbor-apps.svg`);
        return file.query_exists(null)
            ? new Gio.FileIcon({file})
            : new Gio.ThemedIcon({name: 'view-app-grid-symbolic'});
    }

    protected override createMenu(): PopupMenu.PopupMenu {
        const menu = new PopupMenu.PopupMenu(this, 0.5, this.ctx.menuSide);
        menu.actor.add_style_class_name('app-menu');
        menu.addAction(_('Show Applications'), guard('show applications', () => this.onClicked(1)));
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        addDockSettingsItem(menu, this.ctx);
        return menu;
    }

    protected override onClicked(_button: number): void {
        // Overview.show()/showApps() are no-ops while the overview is already
        // shown; inside the overview the app grid is driven by this toggle.
        const toggle = Main.overview.dash.showAppsButton;
        if (!Main.overview.visible)
            Main.overview.showApps();
        else if (toggle.checked)
            Main.overview.hide();
        else
            toggle.checked = true;
    }
}

const NAUTILUS_BUS = 'org.gnome.Nautilus';
const NAUTILUS_OPS_PATH = '/org/gnome/Nautilus/FileOperations2';
const NAUTILUS_OPS_IFACE = 'org.gnome.Nautilus.FileOperations2';

export class TrashItem extends MenuItemBase {
    static {
        GObject.registerClass({GTypeName: 'HarborDockTrashItem'}, this);
    }

    private itemCount = 0;
    private monitor: Gio.FileMonitor | null = null;
    private countQueued = 0;
    private emptyItem: PopupMenu.PopupBaseMenuItem | null = null;

    constructor(ctx: DockContext, key: string) {
        super(ctx, key, 'trash');
        this.setTooltipText(_('Trash'));
        this.reloadIcon();
        attempt('trash monitor', () => {
            const trash = Gio.File.new_for_uri('trash:///');
            this.monitor = trash.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this.itemScope.connect(this.monitor, 'changed', () => this.queueCount());
            this.itemScope.add(() => {
                quietly(() => this.monitor?.cancel());
                this.monitor = null;
            });
        });
        this.updateCount();
    }

    protected override currentGIcon(): Gio.Icon {
        return new Gio.ThemedIcon({name: this.itemCount > 0 ? 'user-trash-full' : 'user-trash'});
    }

    private queueCount(): void {
        if (this.countQueued)
            return;
        this.countQueued = this.itemScope.timeout(300, 'trash-count', () => {
            this.countQueued = 0;
            this.updateCount();
        });
    }

    private updateCount(): void {
        const trash = Gio.File.new_for_uri('trash:///');
        trash.query_info_async('trash::item-count', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, null, guard('trash count', (_f: Gio.File | null, res: Gio.AsyncResult) => {
                if (this.itemScope.destroyed)
                    return;
                const info = trash.query_info_finish(res);
                const count = info.get_attribute_uint32('trash::item-count');
                const wasEmpty = this.itemCount === 0;
                this.itemCount = count;
                if (wasEmpty !== (count === 0))
                    this.reloadIcon();
                if (this.emptyItem)
                    this.emptyItem.setSensitive(count > 0);
            }));
    }

    private openTrash(): void {
        Gio.AppInfo.launch_default_for_uri('trash:///', global.create_app_launch_context(0, -1));
        leaveOverview();
    }

    private emptyTrash(): void {
        // Nautilus shows its own confirmation dialog (ask_confirmation = true).
        Gio.DBus.session.call(NAUTILUS_BUS, NAUTILUS_OPS_PATH, NAUTILUS_OPS_IFACE, 'EmptyTrash',
            new GLib.Variant('(ba{sv})', [true, {}]), null, Gio.DBusCallFlags.NONE, -1, null,
            guard('empty trash', (conn: Gio.DBusConnection | null, res: Gio.AsyncResult) => {
                conn?.call_finish(res);
            }));
    }

    protected override onClicked(_button: number): void {
        this.openTrash();
    }

    protected override createMenu(): PopupMenu.PopupMenu {
        const menu = new PopupMenu.PopupMenu(this, 0.5, this.ctx.menuSide);
        menu.actor.add_style_class_name('app-menu');
        menu.addAction(_('Open Trash'), guard('open trash', () => this.openTrash()));
        this.emptyItem = menu.addAction(_('Empty Trash…'), guard('empty trash', () => this.emptyTrash()));
        this.emptyItem.setSensitive(this.itemCount > 0);
        return menu;
    }
}

export class DockSeparator extends St.Widget {
    static {
        GObject.registerClass({GTypeName: 'HarborDockSeparator'}, this);
    }

    itemKey!: string;
    presence!: number;
    presenceTarget!: number;
    leaving!: boolean;

    constructor(key: string, vertical: boolean) {
        super({
            style_class: vertical ? 'harbor-dock-separator vertical' : 'harbor-dock-separator',
            reactive: false,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
        });
        this.itemKey = key;
        this.presence = 0;
        this.presenceTarget = 1;
        this.leaving = false;
    }
}

export type SlotActor = DockItem | DockSeparator;

export function isDockItem(actor: SlotActor): actor is DockItem {
    return actor instanceof DockItem;
}
