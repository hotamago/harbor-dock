// Headless integration scenario (gjs). Talks to the private GNOME Shell
// through org.gnome.Shell.Eval (unsafe mode is enabled by the test-helper
// extension) and org.gnome.Shell.Screenshot.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const OUT = GLib.getenv('HARBOR_TEST_OUT');
const UUID = GLib.getenv('HARBOR_UUID');
const bus = Gio.DBus.session;
let failures = 0;

function call(dest, path, iface, method, params, timeout = 15000) {
    return bus.call_sync(dest, path, iface, method, params, null, Gio.DBusCallFlags.NONE, timeout, null);
}

/** Evaluate JS in the shell. `code` is an expression (may be async). */
function shellEval(code) {
    const [ok, out] = call('org.gnome.Shell', '/org/gnome/Shell', 'org.gnome.Shell', 'Eval',
        new GLib.Variant('(s)', [code])).deepUnpack();
    if (!ok)
        throw new Error(`Eval failed: ${out}\n--- code ---\n${code}`);
    return out === '' ? undefined : JSON.parse(out);
}

function sleep(ms) {
    const loop = new GLib.MainLoop(null, false);
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        loop.quit();
        return GLib.SOURCE_REMOVE;
    });
    loop.run();
}

/** gsettings on the extension schema (not installed system-wide). */
function gsettings(verb, key, value = null) {
    const argv = ['gsettings', '--schemadir', `${GLib.getenv('HARBOR_EXT_DIR')}/schemas`, verb,
        'org.gnome.shell.extensions.harbor-dock', key];
    if (value !== null)
        argv.push(value);
    const [, , stderr, status] = GLib.spawn_sync(null, argv, null, GLib.SpawnFlags.SEARCH_PATH, null);
    if (status !== 0)
        throw new Error(`gsettings failed: ${new TextDecoder().decode(stderr)}`);
}

function screenshot(name) {
    const path = `${OUT}/${name}.png`;
    call('org.gnome.Shell.Screenshot', '/org/gnome/Shell/Screenshot', 'org.gnome.Shell.Screenshot',
        'Screenshot', new GLib.Variant('(bbs)', [false, false, path]));
    print(`  screenshot ${path}`);
}

const results = [];

function check(name, condition, detail = '') {
    const line = condition ? `ok   ${name}` : `FAIL ${name} ${detail}`;
    if (!condition)
        failures++;
    results.push(line);
    print(line);
    return condition;
}

/** Also written to $HARBOR_TEST_OUT/results.txt (stdout interleaves with shell noise). */
function writeResults(summary) {
    const out = GLib.getenv('HARBOR_TEST_OUT');
    if (out)
        GLib.file_set_contents(`${out}/results.txt`, `${results.join('\n')}\n${summary}\n`);
}

// Helpers injected once into the shell's global scope.
const PRELUDE = `(() => {
    const Clutter = imports.gi.Clutter;
    globalThis.__harbor = {
        ext: () => Main.extensionManager.lookup('${UUID}'),
        runtime: () => Main.extensionManager.lookup('${UUID}')?.stateObj?.runtime ?? null,
        dock: () => globalThis.__harbor.runtime()?.dock ?? null,
        roots: () => Main.layoutManager.uiGroup.get_children().filter(a => a.name === 'harborDock'),
        pointer: null,
        device() {
            if (!this.pointer) {
                const seat = Clutter.get_default_backend().get_default_seat();
                this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
            }
            return this.pointer;
        },
        move(x, y) {
            this.device().notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        },
        rel(dx, dy) {
            this.device().notify_relative_motion(GLib.get_monotonic_time(), dx, dy);
        },
        // Clutter button numbers: 1 = primary, 2 = middle, 3 = secondary (mutter maps them to evdev)
        button(code, pressed) {
            this.device().notify_button(GLib.get_monotonic_time(), code,
                pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        },
        center(key) {
            const item = this.dock()?.slots.find(s => s.itemKey === key && !s.leaving);
            if (!item) return null;
            const [x, y] = item.get_transformed_position();
            const [w, h] = item.get_transformed_size();
            return [Math.round(x + w / 2), Math.round(y + h / 2)];
        },
        favorites: () => imports.gi.Gio.Settings.new('org.gnome.shell').get_strv('favorite-apps'),
        // What DND sees at (x, y): it picks drop targets with PickMode.ALL.
        dndTargetIsDock(x, y) {
            const actor = global.stage.get_actor_at_pos(Clutter.PickMode.ALL, x, y);
            const box = this.dock()?.box;
            return !!actor && !!box && (actor === box || box.contains(actor));
        },
        menuItemCenter(menu, text) {
            const item = menu?._getMenuItems().find(i => i.label?.text === text);
            if (!item || !item.mapped) return null;
            const [x, y] = item.get_transformed_position();
            const [w, h] = item.get_transformed_size();
            return [Math.round(x + w / 2), Math.round(y + h / 2)];
        },
        prefsWindows: () => global.get_window_actors().map(a => a.get_meta_window())
            .filter(w => (w.get_title() ?? '').includes('Harbor Dock')),
        items() {
            const dock = this.dock();
            if (!dock) return [];
            return dock.slots.filter(s => s.itemKind).map(s => ({
                key: s.itemKey, kind: s.itemKind, leaving: s.leaving,
                scale: Math.round(s.scale_x * 1000) / 1000,
                iconChildren: s.iconActor ? s.iconActor.get_n_children() : -1,
                hasGicon: !!s.iconActor?.gicon,
            }));
        },
        overviewClearance() {
            const dock = this.dock();
            if (!dock) return null;
            const dockTop = Math.round(dock.dockArea().y);
            const m = dock.metrics;
            const dockPeakTop = Math.round(
                dock.monitorRect.y + dock.monitorRect.height -
                Math.max(m.margin + m.thickness, m.margin + m.padCross + Math.ceil(m.iconSize * Math.max(1, dock.maxScale))));
            const controls = Main.overview._overview.controls;
            const wsBox = controls.layout_manager.getWorkspacesBoxForState(1);
            const workspaceBottom = wsBox ? Math.round(wsBox.y2) : null;
            const {scaleFactor} = imports.gi.St.ThemeContext.get_for_stage(global.stage);
            const previews = controls._workspacesDisplay._workspacesViews?.[0]
                ?.getActiveWorkspace?.()?._container?.get_children?.() ?? [];
            let previewIconBottom = null;
            let previewCaptionBottom = null;
            for (const p of previews) {
                if (!p._icon || !p._title)
                    continue;
                const [, iy] = p._icon.get_transformed_position();
                const [, ih] = p._icon.get_transformed_size();
                const iconBottom = Math.round(iy + ih);
                const [, titleH] = p._title.get_preferred_height(-1);
                const captionBottom = Math.round(iconBottom + 6 * scaleFactor + titleH);
                previewIconBottom = previewIconBottom === null ? iconBottom : Math.max(previewIconBottom, iconBottom);
                previewCaptionBottom = previewCaptionBottom === null
                    ? captionBottom : Math.max(previewCaptionBottom, captionBottom);
            }
            let appDisplayBottom = null;
            if (controls._appDisplay?.visible) {
                const [, ay] = controls._appDisplay.get_transformed_position();
                const [, ah] = controls._appDisplay.get_transformed_size();
                appDisplayBottom = Math.round(ay + ah);
            }
            return {
                dockTop,
                dockPeakTop,
                workspaceBottom,
                previewIconBottom,
                previewCaptionBottom,
                appDisplayBottom,
                dashHeight: Math.round(Main.overview.dash.height),
            };
        },
        state() {
            const dock = this.dock();
            const ext = this.ext();
            return {
                extState: ext?.state, extError: ext?.error ?? '',
                roots: this.roots().length,
                hasDock: !!dock,
                safeMode: dock?.safeMode ?? null,
                position: dock?.position ?? null,
                root: dock ? [dock.root.x, dock.root.y, dock.root.width, dock.root.height] : null,
                slider: dock ? [dock.slider.translation_x, dock.slider.translation_y] : null,
                concealed: dock?.concealed ?? null,
                amount: dock?.amount ?? null,
                overviewDashVisible: Main.overview.dash.visible && Main.overview.dash.scale_x > 0,
                items: this.items(),
            };
        },
    };
    return true;
})()`;

function state() {
    return shellEval('globalThis.__harbor.state()');
}

function waitFor(name, predicate, timeoutMs = 8000) {
    const start = Date.now();
    let last = null;
    while (Date.now() - start < timeoutMs) {
        last = state();
        if (predicate(last)) {
            check(name, true);
            return last;
        }
        sleep(150);
    }
    check(name, false, JSON.stringify(last));
    return last;
}

export {shellEval, sleep, screenshot, check, state, waitFor, gsettings, PRELUDE};

function center(key) {
    return shellEval(`globalThis.__harbor.center('${key}')`);
}

/**
 * Put the pointer on an item. Magnification moves items when the pointer
 * moves, so re-aim until the item settles under the pointer.
 */
function pointAt(key) {
    let pos = center(key);
    for (let i = 0; i < 6 && pos; i++) {
        shellEval(`globalThis.__harbor.move(${pos[0]}, ${pos[1]})`);
        sleep(250);
        const next = center(key);
        if (!next)
            return null;
        if (Math.abs(next[0] - pos[0]) <= 2 && Math.abs(next[1] - pos[1]) <= 2)
            return next;
        pos = next;
    }
    return pos;
}

function clickItem(key, code = 1) {
    const pos = pointAt(key);
    if (!pos)
        throw new Error(`no item ${key}`);
    click(pos[0], pos[1], code);
}

function click(x, y, code = 1) {
    shellEval(`globalThis.__harbor.move(${x}, ${y})`);
    sleep(120);
    shellEval(`globalThis.__harbor.button(${code}, true)`);
    sleep(60);
    shellEval(`globalThis.__harbor.button(${code}, false)`);
    sleep(150);
}

const DOCK_SETTINGS = 'Dock Settings…';

/** Test clients started by the scenario; killed when it ends. */
const clients = [];

function spawnClient(argv, env = {}) {
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
    });
    for (const [key, value] of Object.entries(env))
        launcher.setenv(key, value, true);
    const proc = launcher.spawnv(argv);
    clients.push(proc);
    return proc;
}

function killClients() {
    for (const proc of clients.splice(0))
        proc.force_exit();
}

function hasPythonXlib() {
    try {
        const [, , , status] = GLib.spawn_sync(null, ['python3', '-I', '-c', 'import Xlib'], null,
            GLib.SpawnFlags.SEARCH_PATH | GLib.SpawnFlags.STDOUT_TO_DEV_NULL | GLib.SpawnFlags.STDERR_TO_DEV_NULL,
            null);
        return status === 0;
    } catch {
        return false;
    }
}

/** Move the pointer off the dock and wait until nothing is magnified. */
function restPointer() {
    shellEval('globalThis.__harbor.move(960, 300)');
    waitFor('pointer away from the dock', st => st.amount === 0 && st.items.every(i => Math.abs(i.scale - 1) < 0.01));
}

const TEST_APP = 'io.github.hotamago.HarborDockTestApp.desktop';
const TEST_APP_EXPR = `Shell.AppSystem.get_default().lookup_app('${TEST_APP}')`;
const slotExpr = key => `globalThis.__harbor.dock().slots.find(s => s.itemKey === '${key}' && !s.leaving)`;

function bounceState(key) {
    return shellEval(`(() => {
        const s = ${slotExpr(key)};
        return {tx: s.iconBin.translation_x, ty: s.iconBin.translation_y, bouncing: s.bouncing};
    })()`);
}

/**
 * Two windows of one app: the click that minimized both is undone for both
 * by the next click. Also: the windows' icon geometry points at the dock
 * icon, and a bounce cut short by a fullscreen window leaves no raised icon.
 */
function checkTwoWindowApp() {
    if (!shellEval(`!!${TEST_APP_EXPR}`)) {
        print('skip two-window test: test app not installed');
        return;
    }
    shellEval(`${TEST_APP_EXPR}.activate()`);
    waitFor('test app opens two windows', () => shellEval(`${TEST_APP_EXPR}.get_windows().length`) === 2, 20000);
    if (shellEval(`${TEST_APP_EXPR}.get_windows().length`) !== 2)
        return;
    waitFor('test app has focus',
        () => shellEval(`Shell.WindowTracker.get_default().focus_app === ${TEST_APP_EXPR}`), 5000);
    restPointer();

    clickItem(TEST_APP);
    waitFor('click on the focused app minimizes both windows',
        () => shellEval(`${TEST_APP_EXPR}.get_windows().every(w => w.minimized)`), 5000);
    sleep(400);
    clickItem(TEST_APP);
    waitFor('the next click restores both windows, not just one',
        () => shellEval(`${TEST_APP_EXPR}.get_windows().every(w => !w.minimized)`), 5000);
    check('restored app has focus',
        shellEval(`Shell.WindowTracker.get_default().focus_app === ${TEST_APP_EXPR}`) === true);
    screenshot('09a-two-windows-restored');

    restPointer();
    sleep(300);
    const geo = shellEval(`(() => {
        const item = ${slotExpr(TEST_APP)};
        const [x, y] = item.get_transformed_position();
        const [w, h] = item.get_transformed_size();
        return {
            item: [x, y, w, h].map(Math.round),
            windows: ${TEST_APP_EXPR}.get_windows().map(win => {
                const [ok, r] = win.get_icon_geometry();
                return ok ? [r.x, r.y, r.width, r.height] : null;
            }),
        };
    })()`);
    check('windows aim their minimize animation at the dock icon',
        geo.windows.length === 2 && geo.windows.every(r => r && r.every((v, i) => Math.abs(v - geo.item[i]) <= 2)),
        JSON.stringify(geo));

    // A launch bounce while a window goes fullscreen: the shell hides the
    // dock (trackFullscreen) mid-bounce.
    shellEval(`(() => {
        globalThis.__harborBounce = true;
        ${slotExpr(TEST_APP)}.bounce(1, () => globalThis.__harborBounce);
        return true;
    })()`);
    sleep(120);
    check('icon bounces', bounceState(TEST_APP).ty < 0, JSON.stringify(bounceState(TEST_APP)));
    shellEval(`${TEST_APP_EXPR}.get_windows()[0].make_fullscreen()`);
    waitFor('fullscreen window hides the dock', () => shellEval('globalThis.__harbor.dock().root.visible') === false, 5000);
    sleep(600);
    shellEval(`${TEST_APP_EXPR}.get_windows().forEach(w => w.unmake_fullscreen())`);
    waitFor('dock shows again after fullscreen', () => shellEval('globalThis.__harbor.dock().root.visible') === true, 5000);
    sleep(300);
    let b = bounceState(TEST_APP);
    check('a bounce cut short by fullscreen leaves the icon at rest',
        b.tx === 0 && b.ty === 0 && b.bouncing === false, JSON.stringify(b));
    shellEval(`(() => { globalThis.__harborBounce = false; ${slotExpr(TEST_APP)}.bounce(1); return true; })()`);
    sleep(120);
    b = bounceState(TEST_APP);
    check('the icon can bounce again afterwards', b.bouncing === true && b.ty < 0, JSON.stringify(b));
    sleep(800);
    b = bounceState(TEST_APP);
    check('the bounce ends at rest', b.ty === 0 && b.bouncing === false, JSON.stringify(b));

    shellEval(`${TEST_APP_EXPR}.get_windows().forEach(w => w.delete(global.get_current_time()))`);
    waitFor('test app closes', () => shellEval(`${TEST_APP_EXPR}.state === Shell.AppState.STOPPED`), 10000);
}

/**
 * An X11 window (no desktop file, no icon: a game) that changes WM_CLASS.
 * GNOME replaces the window's app with a new one under the same id; the
 * dock must follow, or the icon shows a stopped app (no dot, fallback icon).
 */
function checkWindowBackedApp() {
    if (!hasPythonXlib()) {
        print('skip X11 window test: python3-xlib not installed');
        return;
    }
    const [display, xauth] = shellEval(`[GLib.getenv('DISPLAY') ?? '', GLib.getenv('XAUTHORITY') ?? '']`);
    if (!display) {
        print('skip X11 window test: no Xwayland (HARBOR_X11=0?)');
        return;
    }
    const env = {DISPLAY: display};
    if (xauth)
        env.XAUTHORITY = xauth;
    const proc = spawnClient(['python3', '-I', `${GLib.getenv('HARBOR_REPO')}/tools/headless/clients/x11-window.py`,
        'harbor-x11-before', 'harbor-x11-after', '3'], env);
    const probe = `(() => {
        const win = global.get_window_actors().map(a => a.get_meta_window())
            .find(w => (w.get_wm_class() ?? '').startsWith('harbor-x11'));
        if (!win) return null;
        const app = Shell.WindowTracker.get_default().get_window_app(win);
        const item = globalThis.__harbor.dock().slots.find(s => s.itemKey === app?.get_id() && !s.leaving);
        return {
            wmClass: win.get_wm_class(), key: app?.get_id() ?? null, item: !!item,
            sameApp: !!item && item.app === app,
            running: !!item && item.app.state === Shell.AppState.RUNNING,
            dot: !!item && item.indicator.visible,
        };
    })()`;
    const ready = st => st && st.item && st.sameApp && st.running && st.dot;
    waitFor('X11 window without a desktop file gets a running dock item', () => ready(shellEval(probe)), 15000);
    waitFor('the window changes WM_CLASS', () => shellEval(probe)?.wmClass === 'harbor-x11-after', 10000);
    sleep(500);
    const after = shellEval(probe);
    check('dock item follows the new app of a window that changed WM_CLASS', ready(after), JSON.stringify(after));
    proc.force_exit();
    waitFor('X11 window item goes away', () => shellEval(probe) === null, 10000);
}

/** Click a menu entry by its label; `menuExpr` evaluates to the PopupMenu in the shell. */
function clickMenuItem(menuExpr, text) {
    let pos = null;
    for (let i = 0; i < 20 && !pos; i++) {
        pos = shellEval(`globalThis.__harbor.menuItemCenter(${menuExpr}, ${JSON.stringify(text)})`);
        if (!pos)
            sleep(100);
    }
    if (!check(`menu has "${text}"`, pos !== null))
        return false;
    sleep(300); // let the open animation finish
    pos = shellEval(`globalThis.__harbor.menuItemCenter(${menuExpr}, ${JSON.stringify(text)})`);
    click(pos[0], pos[1]);
    return true;
}

function prefsOpen() {
    return shellEval('globalThis.__harbor.prefsWindows().length') > 0;
}

function closePrefs(label) {
    shellEval('globalThis.__harbor.prefsWindows().forEach(w => w.delete(global.get_current_time()))');
    waitFor(`preferences window closes (${label})`, () => !prefsOpen(), 10000);
}

/** Drag the third favourite to the front and expect the favourites to follow. */
function checkDragReorder(label, shot) {
    const favs = shellEval('globalThis.__harbor.favorites()');
    const items = state().items;
    const dragKey = favs[2];
    if (!dragKey || !items.some(i => i.key === dragKey)) {
        print(`skip drag test (${label}): fewer than 3 visible favourites`);
        return;
    }
    const from = pointAt(dragKey);
    check(`drop target under an icon is the dock (${label})`,
        shellEval(`globalThis.__harbor.dndTargetIsDock(${from[0]}, ${from[1]})`) === true);
    const to = center(favs[0]);
    shellEval(`globalThis.__harbor.move(${from[0]}, ${from[1]})`);
    sleep(150);
    shellEval('globalThis.__harbor.button(1, true)');
    sleep(80);
    const steps = 14;
    for (let i = 1; i <= steps; i++) {
        const x = from[0] + (to[0] - 20 - from[0]) * i / steps;
        const y = from[1] - Math.sin(Math.PI * i / steps) * 20;
        shellEval(`globalThis.__harbor.move(${Math.round(x)}, ${Math.round(y)})`);
        sleep(40);
    }
    sleep(300);
    if (shot)
        screenshot(shot);
    shellEval('globalThis.__harbor.button(1, false)');
    waitFor(`drag and drop reorders favourites (${label})`,
        () => shellEval('globalThis.__harbor.favorites()[0]') === dragKey);
    shellEval(`Gio.Settings.new('org.gnome.shell').set_strv('favorite-apps', ${JSON.stringify(favs)})`);
    waitFor(`favourites restored (${label})`,
        () => JSON.stringify(shellEval('globalThis.__harbor.favorites()')) === JSON.stringify(favs));
    sleep(400);
}

function main() {
    // 1. Shell up and unsafe mode on.
    let ready = false;
    for (let i = 0; i < 150 && !ready; i++) {
        try {
            ready = shellEval('global.context.unsafe_mode') === true;
        } catch {
            ready = false;
        }
        if (!ready)
            sleep(200);
    }
    if (!ready) {
        print('FAIL shell did not come up');
        return 1;
    }
    shellEval(PRELUDE);
    sleep(1500);

    // 2. Extension active, one dock, overview dash hidden.
    let s = waitFor('dock created', st => st.hasDock && st.items.length > 0);
    check('extension active', s.extState === 1, `state=${s.extState} error=${s.extError}`);
    check('exactly one dock root', s.roots === 1, `roots=${s.roots}`);
    check('not in safe mode', s.safeMode === false);
    check('overview dash hidden', s.overviewDashVisible === false);
    check('every icon has a texture', s.items.every(i => i.iconChildren > 0 && i.hasGicon), JSON.stringify(s.items));
    check('has show-apps and trash items', s.items.some(i => i.kind === 'show-apps') && s.items.some(i => i.kind === 'trash'));
    print(`  items: ${s.items.map(i => i.key).join(', ')}`);
    screenshot('01-rest');

    // 3. Magnification follows the pointer and collapses afterwards.
    const [rx, ry, rw, rh] = s.root;
    const y = ry + rh - 30;
    shellEval(`globalThis.__harbor.move(${rx + rw / 2 - 200}, ${ry - 200})`);
    sleep(100);
    shellEval(`globalThis.__harbor.move(${rx + rw / 2}, ${y})`);
    sleep(150);
    shellEval(`globalThis.__harbor.move(${rx + rw / 2 + 3}, ${y})`);
    s = waitFor('magnification ramps up', st => st.amount === 1);
    const maxScale = Math.max(...s.items.map(i => i.scale));
    check('hovered icon is magnified', maxScale > 1.3, `max scale ${maxScale}`);
    screenshot('02-magnified');
    shellEval(`globalThis.__harbor.move(${rx + rw / 2}, ${ry - 300})`);
    s = waitFor('magnification collapses', st => st.amount === 0 && st.items.every(i => Math.abs(i.scale - 1) < 0.01));

    // 4. Intellihide: a window covering the dock hides it.
    const app = shellEval(`(() => {
        const sys = Shell.AppSystem.get_default();
        const ids = ['org.gnome.TextEditor.desktop', 'org.gnome.Calculator.desktop', 'org.gnome.Settings.desktop', 'org.gnome.Nautilus.desktop'];
        for (const id of ids) { const a = sys.lookup_app(id); if (a) { a.activate(); return id; } }
        return null;
    })()`);
    if (app) {
        const appeared = waitFor('app window appears', () =>
            shellEval(`Shell.AppSystem.get_default().lookup_app('${app}').get_windows().length`) > 0, 15000);
        if (appeared) {
            shellEval(`Shell.AppSystem.get_default().lookup_app('${app}').get_windows()[0].maximize()`);
            s = waitFor('dock hides behind a maximized window (intellihide)', st => st.concealed === true, 6000);
            sleep(500); // let the slide-out animation finish
            check('concealed dock is invisible', shellEval('globalThis.__harbor.dock().slider.opacity') === 0);
            screenshot('03-intellihide');
            shellEval(`Shell.AppSystem.get_default().lookup_app('${app}').get_windows()[0].minimize()`);
            s = waitFor('dock comes back when the window is minimized', st => st.concealed === false, 6000);
            sleep(500);
            check('running app has an indicator', shellEval(`globalThis.__harbor.dock().slots.find(s => s.itemKey === '${app}')?.indicator.visible ?? false`) === true);
        }
    } else {
        print('skip intellihide: no test app installed');
    }

    // 5. Self-healing: blank an icon and let the watchdog repair it.
    const blanked = shellEval(`(() => {
        const item = globalThis.__harbor.dock().slots.find(s => s.itemKind === 'app');
        // What a real failed icon load looks like: St.Icon without a texture.
        // (Do not destroy St.Icon's private children: that corrupts St itself.)
        item.iconActor.fallback_gicon = null;
        item.iconActor.fallback_icon_name = null;
        item.iconActor.gicon = null;
        const blank = item.iconActor.get_n_children() === 0;
        globalThis.__harbor.dock().selfCheck();
        return blank;
    })()`);
    check('icon went blank after injection', blanked === true);
    sleep(3300);
    shellEval('globalThis.__harbor.dock().selfCheck()');
    s = state();
    check('watchdog restored blank icon', s.items.every(i => i.iconChildren > 0), JSON.stringify(s.items));

    // 6. Fault tolerance: an exception in the frame loop triggers a clean rebuild.
    const before = shellEval(`(() => { globalThis.__harborOld = globalThis.__harbor.dock(); return true; })()`);
    shellEval(`(() => {
        const dock = globalThis.__harbor.dock();
        dock.applyFrameUnsafe = () => { throw new Error('injected-by-test'); };
        dock.queueFrame();
        return true;
    })()`);
    s = waitFor('dock rebuilt after injected error', () =>
        shellEval('globalThis.__harbor.dock() !== null && globalThis.__harbor.dock() !== globalThis.__harborOld'));
    s = waitFor('rebuilt dock is populated', st => st.hasDock && st.items.length > 0 && st.roots === 1);
    check('rebuild left a single dock root', s.roots === 1, `roots=${s.roots}`);
    check(before === true ? 'injection ran' : 'injection setup', before === true);

    // 7. Settings: moving the dock to the left rebuilds it there.
    gsettings('set', 'dock-position', "'left'");
    s = waitFor('dock moves to the left edge', st => st.position === 'left' && st.root?.[0] === 0, 8000);
    screenshot('04-left');
    gsettings('reset', 'dock-position');
    waitFor('dock back at the bottom', st => st.position === 'bottom');


    // 7b. Overview: the dock stays visible and the apps button toggles the app grid.
    shellEval('Main.overview.show()');
    waitFor('overview shown', () => shellEval('Main.overview.visible && !Main.overview.animationInProgress'));
    s = state();
    check('dock visible in the overview', s.concealed === false && s.roots === 1);
    check('overview dash hidden in the overview', s.overviewDashVisible === false);
    screenshot('06-overview');
    const cOverview = shellEval('globalThis.__harbor.overviewClearance()');
    check('window preview icons stay above magnified dock',
        cOverview?.previewIconBottom !== null && cOverview.previewIconBottom < cOverview.dockPeakTop,
        JSON.stringify(cOverview));
    check('window preview captions stay above dock plate',
        cOverview?.previewCaptionBottom !== null && cOverview.previewCaptionBottom < cOverview.dockTop,
        JSON.stringify(cOverview));
    clickItem('show-apps');
    waitFor('apps button opens the app grid', () => shellEval('Main.overview.dash.showAppsButton.checked === true'));
    sleep(400);
    screenshot('07-app-grid');
    const cGrid = shellEval('globalThis.__harbor.overviewClearance()');
    check('app grid stays above magnified dock',
        cGrid?.appDisplayBottom !== null && cGrid.appDisplayBottom < cGrid.dockPeakTop,
        JSON.stringify(cGrid));
    clickItem('show-apps');
    waitFor('apps button closes the overview again', () => shellEval('!Main.overview.visible && !Main.overview.animationInProgress'));

    // 7c. Right click opens the app menu.
    const firstPinned = s.items.find(i => i.kind === 'app').key;
    clickItem(firstPinned, 3);
    waitFor('right click opens the app menu', () =>
        shellEval(`globalThis.__harbor.dock().slots.find(s => s.itemKey === '${firstPinned}').menu?.isOpen === true`));
    sleep(300);
    screenshot('08-app-menu');
    shellEval(`globalThis.__harbor.dock().slots.find(s => s.itemKey === '${firstPinned}').menu.close()`);
    waitFor('menu closes', () => shellEval('globalThis.__harbor.dock().menuOpen === false'));

    // 7c'. The Applications button menu opens the preferences.
    clickItem('show-apps', 3);
    const appsMenu = "globalThis.__harbor.dock().slots.find(s => s.itemKey === 'show-apps').menu";
    waitFor('right click on the apps button opens its menu', () => shellEval(`${appsMenu}?.isOpen === true`));
    if (clickMenuItem(appsMenu, DOCK_SETTINGS)) {
        waitFor('"Dock Settings…" on the apps button opens preferences', () => prefsOpen(), 20000);
        closePrefs('apps button');
    }
    waitFor('apps menu closed', () => shellEval('globalThis.__harbor.dock().menuOpen === false'));
    shellEval('globalThis.__harbor.move(960, 400)');
    sleep(400);

    // 7d. Click launches a pinned app; clicking it again (focused) minimizes it.
    const launchKey = ['org.gnome.Settings.desktop', 'org.gnome.Nautilus.desktop']
        .find(k => s.items.some(i => i.key === k) &&
            shellEval(`Shell.AppSystem.get_default().lookup_app('${k}')?.state === Shell.AppState.STOPPED`));
    if (launchKey) {
        clickItem(launchKey);
        waitFor('click launches the app', () =>
            shellEval(`Shell.AppSystem.get_default().lookup_app('${launchKey}').get_windows().length > 0`), 15000);
        sleep(1200);
        shellEval(`globalThis.__harbor.move(960, 400)`);
        sleep(600);
        waitFor('dock visible again for the second click', st => st.concealed === false, 6000);
        clickItem(launchKey);
        waitFor('clicking the focused app minimizes it', () =>
            shellEval(`Shell.AppSystem.get_default().lookup_app('${launchKey}').get_windows().every(w => w.minimized)`), 5000);
    } else {
        print('skip launch test: no stopped pinned app');
    }

    // 7d'. Two windows of one app; bounce vs fullscreen; icon geometry.
    checkTwoWindowApp();
    // 7d''. Window-backed app whose window changes WM_CLASS.
    checkWindowBackedApp();

    // 7e. Drag a pinned app to the front to reorder favourites.
    checkDragReorder('intellihide', '09-drag');

    // 7f. Autohide: hides when idle, pressure at the bottom edge reveals it.
    gsettings('set', 'hide-mode', "'autohide'");
    waitFor('autohide rebuild', () => shellEval("globalThis.__harbor.dock()?.config['hide-mode'] === 'autohide'"));
    shellEval('globalThis.__harbor.move(960, 300)');
    waitFor('autohide conceals the idle dock', st => st.concealed === true, 6000);
    shellEval('globalThis.__harbor.move(960, 1079)');
    for (let i = 0; i < 25; i++) {
        shellEval('globalThis.__harbor.rel(0, 15)');
        sleep(25);
    }
    waitFor('edge pressure reveals the dock', st => st.concealed === false, 4000);
    sleep(400);
    screenshot('10-autohide-revealed');
    gsettings('reset', 'hide-mode');
    waitFor('hide mode reset', () => shellEval("globalThis.__harbor.dock()?.config['hide-mode'] === 'intellihide'"));

    // 7g. hide-mode 'never': the dock reserves screen space, drag and drop
    // still works (regression: the strut actor swallowed DND drops), and a
    // right click on the plate opens the dock menu.
    gsettings('set', 'hide-mode', "'never'");
    waitFor('never-hide rebuild', () => shellEval("globalThis.__harbor.dock()?.config['hide-mode'] === 'never'"));
    sleep(500);
    check('never-hide reserves screen space (strut)', shellEval(`(() => {
        const wa = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const m = Main.layoutManager.primaryMonitor;
        return wa.y + wa.height < m.y + m.height;
    })()`) === true);
    checkDragReorder('never', null);
    const plate = pointAt('separator:end');
    if (check('dock has an end separator to right-click', plate !== null)) {
        click(plate[0], plate[1], 3);
        waitFor('right click on the plate opens the dock menu',
            () => shellEval('globalThis.__harbor.dock().dockMenu.isOpen === true'));
        sleep(300);
        screenshot('10b-dock-menu');
        if (clickMenuItem('globalThis.__harbor.dock().dockMenu.menu', DOCK_SETTINGS)) {
            waitFor('"Dock Settings…" on the plate opens preferences', () => prefsOpen(), 20000);
            sleep(1500);
            screenshot('11-prefs');
            closePrefs('dock menu');
        }
    }
    gsettings('set', 'icon-size', '38');
    gsettings('set', 'dock-margin', '0');
    gsettings('set', 'magnification-scale', '1.4');
    waitFor('compact never-hide rebuild', () => shellEval(
        "globalThis.__harbor.dock()?.config['icon-size'] === 38 && " +
        "globalThis.__harbor.dock()?.config['dock-margin'] === 0 && " +
        "Math.abs((globalThis.__harbor.dock()?.config['magnification-scale'] ?? 0) - 1.4) < 0.01"));
    shellEval('Main.overview.show()');
    waitFor('compact overview shown', () => shellEval('Main.overview.visible && !Main.overview.animationInProgress'));
    sleep(200);
    screenshot('10c-overview-never-compact');
    const cCompact = shellEval('globalThis.__harbor.overviewClearance()');
    check('compact never-hide: window preview icons stay above magnified dock',
        cCompact?.previewIconBottom !== null && cCompact.previewIconBottom < cCompact.dockPeakTop,
        JSON.stringify(cCompact));
    check('compact never-hide: window preview captions stay above dock plate',
        cCompact?.previewCaptionBottom !== null && cCompact.previewCaptionBottom < cCompact.dockTop,
        JSON.stringify(cCompact));
    clickItem('show-apps');
    waitFor('compact never-hide: apps button opens the app grid',
        () => shellEval('Main.overview.dash.showAppsButton.checked === true'));
    sleep(400);
    const cCompactGrid = shellEval('globalThis.__harbor.overviewClearance()');
    check('compact never-hide: app grid stays above magnified dock',
        cCompactGrid?.appDisplayBottom !== null && cCompactGrid.appDisplayBottom < cCompactGrid.dockPeakTop,
        JSON.stringify(cCompactGrid));
    shellEval('Main.overview.hide()');
    waitFor('compact overview closes', () => shellEval('!Main.overview.visible && !Main.overview.animationInProgress'));
    gsettings('reset', 'icon-size');
    gsettings('reset', 'dock-margin');
    gsettings('reset', 'magnification-scale');
    gsettings('reset', 'hide-mode');
    waitFor('hide mode reset after never', () => shellEval("globalThis.__harbor.dock()?.config['hide-mode'] === 'intellihide'"));

    // 8. Lifecycle: disable removes everything and restores the shell; enable brings it back.
    shellEval(`Main.extensionManager.disableExtension('${UUID}')`);
    s = waitFor('disable removes the dock', st => st.roots === 0 && !st.hasDock);
    check('overview dash restored on disable', s.overviewDashVisible === true);
    const leftovers = shellEval(`Main.uiGroup.get_children().filter(a => a.constructor.name.includes('Harbor') || (a.style_class ?? '').includes('harbor')).length`);
    check('no Harbor actors left in uiGroup', leftovers === 0, `leftovers=${leftovers}`);
    shellEval(`Main.extensionManager.enableExtension('${UUID}')`);
    s = waitFor('re-enable recreates the dock', st => st.hasDock && st.roots === 1 && st.items.length > 0);
    screenshot('05-reenabled');

    const summary = failures === 0 ? `ALL ${results.length} CHECKS PASSED`
        : `${failures} OF ${results.length} CHECK(S) FAILED`;
    print(summary);
    writeResults(summary);
    return failures === 0 ? 0 : 1;
}

export function waitForShell() {
    for (let i = 0; i < 150; i++) {
        try {
            if (shellEval('global.context.unsafe_mode') === true) {
                shellEval(PRELUDE);
                return true;
            }
        } catch {
            // not up yet
        }
        sleep(200);
    }
    return false;
}

if (import.meta.url.endsWith('/scenario.js') && GLib.getenv('HARBOR_SCENARIO') === null) {
    let status = 1;
    try {
        status = main();
    } catch (e) {
        print(`FAIL scenario crashed: ${e}\n${e.stack}`);
        results.push(`FAIL scenario crashed: ${e}`);
        writeResults('SCENARIO CRASHED');
    } finally {
        killClients();
    }
    System.exit(status);
}
