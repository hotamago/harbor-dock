/**
 * Pure decision logic: what a click/scroll does and whether the dock is
 * visible. Kept free of GJS so every rule is unit-tested.
 */

import {rectsOverlap, type Rect} from './layout.ts';

export type ClickAction = 'focus' | 'focus-minimize' | 'cycle';
export type ClickDecision = 'launch' | 'activate' | 'new-window' | 'minimize' | 'cycle' | 'menu';

export interface ClickInput {
    /** 1 = primary, 2 = middle, 3 = secondary. */
    button: number;
    ctrl: boolean;
    /** App has at least one window or is otherwise running. */
    running: boolean;
    /** Windows of the app relevant to the current workspace filter. */
    windowCount: number;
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
