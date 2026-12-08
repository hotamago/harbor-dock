/**
 * Menu shown when the user right-clicks an empty part of the dock (the
 * plate around the icons, or a separator). Items have their own menus.
 */

import type St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {isHorizontal} from '../lib/layout.ts';
import {clamp} from '../lib/magnification.ts';
import type {Scope} from '../core/scope.ts';
import type {DockContext} from './context.ts';
import {addDockSettingsItem, attachMenu} from './menus.ts';

export class DockMenu {
    private readonly scope: Scope;
    private readonly ctx: DockContext;
    /** The dock plate; the menu arrow points at the clicked spot on it. */
    private readonly plate: St.Widget;
    private menu: PopupMenu.PopupMenu | null = null;

    constructor(scope: Scope, ctx: DockContext, plate: St.Widget) {
        this.scope = scope;
        this.ctx = ctx;
        this.plate = plate;
    }

    get isOpen(): boolean {
        return this.menu?.isOpen ?? false;
    }

    /** Open at stage point (x, y), which must be on the plate. */
    open(x: number, y: number): void {
        if (this.scope.destroyed)
            return;
        // Collapse magnification first so the plate is at rest size.
        this.ctx.prepareMenu();
        const menu = this.menu ?? this.create();
        const [ok, localX, localY] = this.plate.transform_stage_point(x, y);
        const horizontal = isHorizontal(this.ctx.position);
        const length = horizontal ? this.plate.width : this.plate.height;
        const along = ok && length > 0 ? (horizontal ? localX : localY) / length : 0.5;
        menu.setSourceAlignment(clamp(along, 0, 1));
        this.ctx.menuStateChanged(true);
        menu.open(BoxPointer.PopupAnimation.FULL);
    }

    close(): void {
        this.menu?.close();
    }

    private create(): PopupMenu.PopupMenu {
        const menu = new PopupMenu.PopupMenu(this.plate, 0.5, this.ctx.menuSide);
        menu.actor.add_style_class_name('app-menu');
        addDockSettingsItem(menu, this.ctx);
        attachMenu(this.scope, this.plate, menu,
            open => this.ctx.menuStateChanged(open),
            () => {
                if (this.menu === menu)
                    this.menu = null;
            });
        this.scope.add(() => {
            this.menu = null;
        });
        this.menu = menu;
        return menu;
    }
}
