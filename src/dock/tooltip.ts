import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import type {DockPosition, Rect} from '../lib/layout.ts';
import {ease} from '../core/ease.ts';
import {quietly} from '../core/guard.ts';

const GAP = 10;

/**
 * One shared label that follows the hovered item (macOS shows the app
 * name above the magnified icon). It lives in uiGroup, is never reactive
 * and is repositioned by Dock after every magnification frame.
 */
export class Tooltip {
    private readonly label: St.Label;
    private readonly position: DockPosition;
    private target: Clutter.Actor | null = null;
    private bounds: Rect;
    /** The label was destroyed (by us or by the shell tearing down uiGroup). */
    private dead = false;

    constructor(position: DockPosition, monitor: Rect) {
        this.position = position;
        this.bounds = monitor;
        this.label = new St.Label({
            style_class: 'harbor-dock-tooltip',
            reactive: false,
            visible: false,
            opacity: 0,
        });
        this.label.clutter_text.single_line_mode = true;
        this.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        Main.uiGroup.add_child(this.label);
        this.label.connect('destroy', () => {
            this.dead = true;
            this.target = null;
        });
    }

    setDark(dark: boolean): void {
        if (this.dead)
            return;
        this.label.remove_style_class_name(dark ? 'light' : 'dark');
        this.label.add_style_class_name(dark ? 'dark' : 'light');
    }

    get visibleFor(): Clutter.Actor | null {
        return !this.dead && this.label.visible ? this.target : null;
    }

    show(target: Clutter.Actor, text: string, animate: boolean): void {
        if (this.dead)
            return;
        if (!text) {
            this.hide();
            return;
        }
        this.target = target;
        this.label.text = text;
        const wasVisible = this.label.visible && this.label.opacity > 0;
        Main.uiGroup.set_child_above_sibling(this.label, null);
        this.label.show();
        this.reposition();
        this.label.remove_all_transitions();
        if (wasVisible || !animate) {
            this.label.opacity = 255;
        } else {
            ease(this.label, {opacity: 255, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        }
    }

    hide(): void {
        this.target = null;
        if (this.dead || !this.label.visible)
            return;
        this.label.remove_all_transitions();
        ease(this.label, {
            opacity: 0,
            duration: 90,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => quietly(() => {
                if (!this.target && !this.dead)
                    this.label.hide();
            }),
        });
    }

    /** Place the label beside the target's current (magnified) extents. */
    reposition(): void {
        const target = this.target;
        if (this.dead || !target || !this.label.visible)
            return;
        const [x, y] = target.get_transformed_position();
        const [w, h] = target.get_transformed_size();
        const [, , labelW, labelH] = this.label.get_preferred_size();
        const b = this.bounds;
        let lx: number;
        let ly: number;
        switch (this.position) {
        case 'left':
            lx = x + w + GAP;
            ly = y + (h - labelH) / 2;
            break;
        case 'right':
            lx = x - labelW - GAP;
            ly = y + (h - labelH) / 2;
            break;
        default:
            lx = x + (w - labelW) / 2;
            ly = y - labelH - GAP;
        }
        lx = Math.max(b.x + 4, Math.min(lx, b.x + b.width - labelW - 4));
        ly = Math.max(b.y + 4, Math.min(ly, b.y + b.height - labelH - 4));
        this.label.set_position(Math.round(lx), Math.round(ly));
    }

    destroy(): void {
        this.target = null;
        if (!this.dead)
            this.label.destroy();
    }
}
