import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {attempt} from '../core/guard.ts';

/**
 * Hides GNOME's built-in overview dash without touching its internals.
 *
 * The dash stays *mapped* but is scaled to 0 and given a fixed height
 * covering Harbor Dock plus overview preview chrome and magnification
 * clearance so window previews and the app grid stay above a bottom dock.
 * Do NOT use dash.hide(): an unmapped dash never styles its icons, and the
 * shell's own Dash._adjustIconSize() then throws "firstIcon.icon is null"
 * on the next app change (the same error Dash2Dock Animated produces).
 * Never re-parent or edit the dash's children either. restore() undoes
 * exactly what hide() did.
 */
export class OverviewDashController {
    private hidden = false;

    hide(reserveHeight: number): void {
        attempt('hide overview dash', () => {
            const dash = Main.overview.dash;
            if (!dash)
                return;
            dash.set_pivot_point(0.5, 1);
            dash.set_scale(0, 0);
            dash.set_height(Math.max(0, Math.round(reserveHeight)));
            this.hidden = true;
        });
    }

    restore(): void {
        if (!this.hidden)
            return;
        attempt('restore overview dash', () => {
            const dash = Main.overview.dash;
            if (!dash)
                return;
            dash.set_scale(1, 1);
            dash.set_height(-1);
        });
        this.hidden = false;
    }
}
