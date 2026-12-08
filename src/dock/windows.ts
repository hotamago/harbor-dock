/**
 * Window helpers shared by app items, the model and intellihide.
 * All functions tolerate windows disappearing between calls.
 */

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {nextIndex} from '../lib/policy.ts';

export function activeWorkspace(): Meta.Workspace {
    return global.workspace_manager.get_active_workspace();
}

export function isOnActiveWorkspace(win: Meta.Window): boolean {
    if (win.is_on_all_workspaces())
        return true;
    return win.get_workspace() === activeWorkspace();
}

/** Windows of `app` the user would expect the dock to act on. */
export function appWindows(app: Shell.App, onlyActiveWorkspace: boolean): Meta.Window[] {
    return app.get_windows().filter(win => {
        if (win.is_skip_taskbar())
            return false;
        return !onlyActiveWorkspace || isOnActiveWorkspace(win);
    });
}

export function focusedApp(): Shell.App | null {
    return Shell.WindowTracker.get_default().focus_app ?? null;
}

export function appKey(app: Shell.App): string {
    return app.get_id();
}

export function appForWindow(win: Meta.Window): Shell.App | null {
    return Shell.WindowTracker.get_default().get_window_app(win) ?? null;
}

function now(): number {
    return global.get_current_time();
}

export function leaveOverview(): void {
    if (Main.overview.visible)
        Main.overview.hide();
}

export function activateApp(app: Shell.App, onlyActiveWorkspace: boolean): void {
    if (onlyActiveWorkspace) {
        const windows = appWindows(app, true);
        if (windows.length > 0) {
            Main.activateWindow(windows[0], now());
            leaveOverview();
            return;
        }
    }
    app.activate();
    leaveOverview();
}

export function launchApp(app: Shell.App): void {
    app.activate();
    leaveOverview();
}

export function openNewWindow(app: Shell.App): void {
    app.open_new_window(-1);
    leaveOverview();
}

/** Minimize the app's windows on the active workspace. */
export function minimizeApp(app: Shell.App): void {
    for (const win of appWindows(app, true)) {
        if (win.can_minimize())
            win.minimize();
    }
}

/** Focus the next/previous window of the app on the active workspace. */
export function cycleWindows(app: Shell.App, direction: 1 | -1): void {
    const windows = appWindows(app, true)
        .sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
    if (windows.length === 0) {
        activateApp(app, false);
        return;
    }
    const focused = global.display.focus_window;
    const index = nextIndex(windows.findIndex(w => w === focused), windows.length, direction);
    Main.activateWindow(windows[index], now());
    leaveOverview();
}

/** Window types that can cover the dock (used by intellihide). */
export function isCoveringType(win: Meta.Window): boolean {
    switch (win.get_window_type()) {
    case Meta.WindowType.NORMAL:
    case Meta.WindowType.DIALOG:
    case Meta.WindowType.MODAL_DIALOG:
    case Meta.WindowType.UTILITY:
    case Meta.WindowType.TOOLBAR:
    case Meta.WindowType.SPLASHSCREEN:
        return true;
    default:
        return false;
    }
}
