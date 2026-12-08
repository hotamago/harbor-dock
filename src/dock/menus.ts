/**
 * Popup-menu plumbing shared by dock items and the dock's own menu.
 */

import type St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {guard, quietly} from '../core/guard.ts';
import type {Scope} from '../core/scope.ts';
import type {DockContext} from './context.ts';

/**
 * Put `menu` on screen and tie its lifetime to `scope`:
 * - its actor goes to uiGroup and a PopupMenuManager handles the grab;
 * - open/close is reported to `onOpenChanged`;
 * - it closes when the overview hides;
 * - it is destroyed with the scope. If the shell destroys its actor first
 *   (uiGroup teardown at shutdown), `onLost` runs and the scope leaves the
 *   disposed menu alone.
 */
export function attachMenu(scope: Scope, owner: St.Widget, menu: PopupMenu.PopupMenu,
    onOpenChanged: (open: boolean) => void, onLost: () => void): void {
    const manager = new PopupMenu.PopupMenuManager(owner);
    Main.uiGroup.add_child(menu.actor);
    manager.addMenu(menu);
    scope.connect(menu, 'open-state-changed', (_m: unknown, open: boolean) => onOpenChanged(open));
    scope.connect(Main.overview, 'hiding', () => menu.close());

    let actorAlive = true;
    menu.actor.connect('destroy', () => {
        actorAlive = false;
        onLost();
    });
    scope.add(() => {
        if (actorAlive)
            quietly(() => menu.destroy());
    });
}

/** The "Dock Settings…" entry of the dock's own menus (macOS has the same). */
export function addDockSettingsItem(menu: PopupMenu.PopupMenu, ctx: DockContext): void {
    menu.addAction(_('Dock Settings…'), guard('open preferences', () => ctx.openPreferences()));
}
