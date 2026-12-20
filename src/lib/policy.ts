/**
 * Pure decision logic: what a click/scroll does and whether the dock is
 * visible. Kept free of GJS so every rule is unit-tested.
 */

import {rectsOverlap, type Rect} from './layout.ts';

export type ClickAction = 'focus' | 'focus-minimize' | 'cycle';
export type ClickDecision = 'launch' | 'activate' | 'restore' | 'new-window' | 'minimize' | 'cycle' | 'menu';

export interface ClickInput {
    /** 1 = primary, 2 = middle, 3 = secondary. */
    button: number;
    ctrl: boolean;
    /** App has at least one window or is otherwise running. */
    running: boolean;
    /** Windows of the app relevant to the current workspace filter. */
    windowCount: number;
    /**
     * Windows of the app on the active workspace, and how many of them are
     * minimized. This is the set a minimize click acts on, whatever the
     * workspace filter.
     */
    workspaceWindows: number;
    workspaceMinimized: number;
    /** The focused window belongs to this app. */
    appFocused: boolean;
    canOpenNewWindow: boolean;
    action: ClickAction;
}

export function decideClick(i: ClickInput): ClickDecision {
    if (i.button === 3)
        return 'menu';

    const wantsNew = i.button === 2 || i.ctrl;
    if (wantsNew) {
        if (!i.running)
            return 'launch';
        return i.canOpenNewWindow ? 'new-window' : 'activate';
    }

    if (!i.running)
        return 'launch';

    // Every window on this workspace is minimized (typically by the previous
    // click): bring them all back, not just the most recent one.
    if (i.workspaceWindows > 0 && i.workspaceMinimized >= i.workspaceWindows)
        return 'restore';

    if (!i.appFocused || i.windowCount === 0)
        return 'activate';

    switch (i.action) {
    case 'focus-minimize':
        return 'minimize';
    case 'cycle':
        return i.windowCount > 1 ? 'cycle' : 'minimize';
    default:
        return 'activate';
    }
}

export interface WindowState {
    minimized: boolean;
}

/**
 * Which windows to show when the app is brought forward, in raise order:
 * the last one is focused. `windows` is in most-recently-used order (first =
 * most recent), as Shell.App.get_windows() returns them. A restore brings
 * back every window; an activation raises the visible ones and leaves
 * windows the user minimized one by one alone. If none is visible, the
 * most recent window comes back, as a plain activation always did.
 */
export function windowsToShow<W extends WindowState>(windows: readonly W[], restore: boolean): W[] {
    let shown = restore ? [...windows] : windows.filter(w => !w.minimized);
    if (shown.length === 0 && windows.length > 0)
        shown = [windows[0]];
    return shown.reverse();
}

/** Index of the next window to focus when cycling (wraps around). */
export function nextIndex(current: number, count: number, direction: 1 | -1): number {
    if (count <= 0)
        return -1;
    if (current < 0 || current >= count)
        return direction > 0 ? 0 : count - 1;
    return (current + direction + count) % count;
}

export type HideMode = 'never' | 'intellihide' | 'autohide';

export interface VisibilityInput {
    mode: HideMode;
    /** Pointer is over the dock (or its magnified area). */
    hovered: boolean;
    /** A context menu of the dock is open. */
    menuOpen: boolean;
    /** A drag-and-drop operation involving the dock is in progress. */
    dragging: boolean;
    /** The overview (activities) is visible. */
    overview: boolean;
    /** The user pushed against the screen edge to reveal the dock. */
    revealed: boolean;
    /** Intellihide: some relevant window overlaps the dock area. */
    overlap: boolean;
}

export function shouldShow(v: VisibilityInput): boolean {
    if (v.mode === 'never')
        return true;
    if (v.hovered || v.menuOpen || v.dragging || v.overview || v.revealed)
        return true;
    if (v.mode === 'intellihide')
        return !v.overlap;
    return false;
}

export type IntellihideScope = 'all-windows' | 'focused-app';

export interface WindowInfo {
    rect: Rect;
    /** Stable identifier of the owning app (desktop id or window-backed id). */
    appKey: string;
}

/** Does any relevant window overlap the dock's rest area? */
export function windowsOverlap(dock: Rect, windows: readonly WindowInfo[], scope: IntellihideScope,
    focusedAppKey: string | null): boolean {
    for (const w of windows) {
        if (scope === 'focused-app' && w.appKey !== focusedAppKey)
            continue;
        if (rectsOverlap(dock, w.rect))
            return true;
    }
    return false;
}
