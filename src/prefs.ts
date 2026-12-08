/**
 * Preferences window (runs in a separate GTK4/libadwaita process, NOT in
 * gnome-shell: never import resource:///org/gnome/shell/ui/* here).
 */

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {
    ExtensionPreferences, gettext as _,
} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {SETTINGS, SETTING_KEYS, type SettingKey} from './lib/settingsSpec.ts';

const CONFLICTS: Record<string, string> = {
    'dash2dock-lite@icedman.github.com': 'Dash2Dock Animated',
    'dash-to-dock@micxgx.gmail.com': 'Dash to Dock',
    'ubuntu-dock@ubuntu.com': 'Ubuntu Dock',
    'dash-to-panel@jderose9.github.com': 'Dash to Panel',
};

type Choice = [value: string, label: string];

export default class HarborDockPreferences extends ExtensionPreferences {
    override async fillPreferencesWindow(window: Adw.PreferencesWindow): Promise<void> {
        const settings = this.getSettings();
        window.set_default_size(640, 760);
        window.set_search_enabled(true);

        window.add(this.appearancePage(settings));
        window.add(this.behaviorPage(settings));
        window.add(this.advancedPage(settings));
    }

    // ----- pages -------------------------------------------------------------

    private appearancePage(settings: Gio.Settings): Adw.PreferencesPage {
        const page = new Adw.PreferencesPage({
            title: _('Appearance'),
            icon_name: 'applications-graphics-symbolic',
        });

        const conflicts = this.enabledConflicts();
        if (conflicts.length > 0) {
            const group = new Adw.PreferencesGroup();
            const row = new Adw.ActionRow({
                title: _('Another dock extension is enabled'),
                subtitle: _('Disable %s to avoid two docks on screen.').replace('%s', conflicts.join(', ')),
                css_classes: ['warning'],
            });
            row.add_prefix(new Gtk.Image({icon_name: 'dialog-warning-symbolic'}));
            group.add(row);
            page.add(group);
        }

        const dock = new Adw.PreferencesGroup({title: _('Dock')});
        dock.add(this.comboRow(settings, 'dock-position', _('Position'), [
            ['bottom', _('Bottom')], ['left', _('Left')], ['right', _('Right')],
        ]));
        dock.add(this.spinRow(settings, 'icon-size', _('Icon size'), _('Shrinks automatically when the dock is full'), 2));
        dock.add(this.spinRow(settings, 'item-spacing', _('Icon spacing'), null, 1));
        dock.add(this.spinRow(settings, 'dock-margin', _('Distance from screen edge'), null, 1));
        page.add(dock);

        const zoom = new Adw.PreferencesGroup({
            title: _('Magnification'),
            description: _('Icons grow smoothly under the pointer, like macOS.'),
        });
        zoom.add(this.spinRow(settings, 'magnification-scale', _('Maximum scale'), _('1.0 turns magnification off'), 0.05, 2));
        zoom.add(this.spinRow(settings, 'magnification-spread', _('Spread'), _('How many neighbouring icons grow'), 0.25, 2));
        page.add(zoom);

        const look = new Adw.PreferencesGroup({title: _('Style')});
        look.add(this.comboRow(settings, 'theme', _('Colour scheme'), [
            ['auto', _('Follow system')], ['dark', _('Dark')], ['light', _('Light')],
        ]));
        look.add(this.scaleRow(settings, 'background-opacity', _('Background opacity')));
        look.add(this.spinRow(settings, 'corner-radius', _('Corner radius'), null, 1));
        look.add(this.comboRow(settings, 'indicator-style', _('Running indicator'), [
            ['dot', _('Single dot')], ['dots', _('One dot per window (max 3)')], ['none', _('None')],
        ]));
        look.add(this.switchRow(settings, 'show-tooltips', _('Show app names on hover')));
        page.add(look);

        return page;
    }

    private behaviorPage(settings: Gio.Settings): Adw.PreferencesPage {
        const page = new Adw.PreferencesPage({
            title: _('Behavior'),
            icon_name: 'preferences-system-symbolic',
        });

        const hide = new Adw.PreferencesGroup({title: _('Visibility')});
        hide.add(this.comboRow(settings, 'hide-mode', _('Hide the dock'), [
            ['intellihide', _('When a window overlaps it')],
            ['autohide', _('Always (show on hover)')],
            ['never', _('Never (windows stay above it)')],
        ]));
        hide.add(this.comboRow(settings, 'intellihide-scope', _('Windows that hide the dock'), [
            ['all-windows', _('Any window')], ['focused-app', _('Windows of the focused app')],
        ]));
        hide.add(this.spinRow(settings, 'hide-delay', _('Hide delay (ms)'), null, 50));
        hide.add(this.spinRow(settings, 'reveal-pressure', _('Reveal pressure'),
            _('Push this far against the edge to show a hidden dock (0 = instantly)'), 10));
        page.add(hide);

        const clicks = new Adw.PreferencesGroup({title: _('Clicks')});
        clicks.add(this.comboRow(settings, 'click-action', _('Clicking the focused app'), [
            ['focus-minimize', _('Minimizes it')],
            ['cycle', _('Cycles through its windows')],
            ['focus', _('Does nothing more')],
        ]));
        clicks.add(this.comboRow(settings, 'scroll-action', _('Scrolling over an app'), [
            ['cycle-windows', _('Cycles through its windows')], ['none', _('Does nothing')],
        ]));
        page.add(clicks);

        const items = new Adw.PreferencesGroup({title: _('Items')});
        items.add(this.switchRow(settings, 'show-apps-button', _('Show applications button')));
        items.add(this.comboRow(settings, 'apps-button-position', _('Applications button position'), [
            ['start', _('Start of the dock')], ['end', _('End of the dock')],
        ]));
        items.add(this.switchRow(settings, 'show-trash', _('Show trash')));
        items.add(this.switchRow(settings, 'isolate-workspaces', _('Only show apps of the current workspace'),
            _('Pinned apps are always shown')));
        page.add(items);

        const motion = new Adw.PreferencesGroup({title: _('Animation')});
        motion.add(this.switchRow(settings, 'bounce-on-launch', _('Bounce while an app starts')));
        motion.add(this.switchRow(settings, 'bounce-on-attention', _('Bounce when an app needs attention')));
        page.add(motion);

        return page;
    }

    private advancedPage(settings: Gio.Settings): Adw.PreferencesPage {
        const page = new Adw.PreferencesPage({
            title: _('Advanced'),
            icon_name: 'applications-engineering-symbolic',
        });

        const shell = new Adw.PreferencesGroup({title: _('Shell integration')});
        shell.add(this.switchRow(settings, 'hide-overview-dash', _('Hide the overview dash'),
            _('Harbor Dock replaces it')));
        shell.add(this.spinRow(settings, 'preferred-monitor', _('Monitor'), _('-1 follows the primary monitor'), 1));
        page.add(shell);

        const debug = new Adw.PreferencesGroup({title: _('Troubleshooting')});
        debug.add(this.switchRow(settings, 'debug-logging', _('Verbose logging'),
            _('journalctl --user -f -o cat /usr/bin/gnome-shell | grep "Harbor Dock"')));
        const reset = new Adw.ActionRow({title: _('Reset all settings'), activatable: true});
        const button = new Gtk.Button({label: _('Reset'), valign: Gtk.Align.CENTER, css_classes: ['destructive-action']});
        button.connect('clicked', () => {
            for (const key of SETTING_KEYS)
                settings.reset(key);
        });
        reset.add_suffix(button);
        reset.set_activatable_widget(button);
        debug.add(reset);
        page.add(debug);

        const about = new Adw.PreferencesGroup({title: _('About')});
        const link = new Adw.ActionRow({
            title: 'Harbor Dock',
            subtitle: this.metadata.url ?? '',
            activatable: true,
        });
        link.add_suffix(new Gtk.Image({icon_name: 'adw-external-link-symbolic'}));
        link.connect('activated', () => {
            if (this.metadata.url)
                new Gtk.UriLauncher({uri: this.metadata.url}).launch(link.get_root() as Gtk.Window, null, null);
        });
        about.add(link);
        page.add(about);

        return page;
    }

    // ----- row helpers ---------------------------------------------------------

    private switchRow(settings: Gio.Settings, key: SettingKey, title: string, subtitle?: string): Adw.SwitchRow {
        const row = new Adw.SwitchRow({title, subtitle: subtitle ?? ''});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    private spinRow(settings: Gio.Settings, key: SettingKey, title: string, subtitle: string | null,
        step: number, digits = 0): Adw.SpinRow {
        const spec = SETTINGS[key];
        if (spec.type !== 'i' && spec.type !== 'd')
            throw new Error(`${key} is not numeric`);
        const adjustment = new Gtk.Adjustment({
            lower: spec.min, upper: spec.max, step_increment: step, page_increment: step * 10,
        });
        const row = new Adw.SpinRow({title, subtitle: subtitle ?? '', adjustment, digits});
        settings.bind(key, adjustment, 'value', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    private scaleRow(settings: Gio.Settings, key: SettingKey, title: string): Adw.ActionRow {
        const spec = SETTINGS[key];
        if (spec.type !== 'd')
            throw new Error(`${key} is not a double`);
        const row = new Adw.ActionRow({title});
        const scale = Gtk.Scale.new_with_range(Gtk.Orientation.HORIZONTAL, spec.min, spec.max, 0.01);
        scale.set_hexpand(true);
        scale.set_size_request(220, -1);
        scale.set_draw_value(false);
        settings.bind(key, scale.get_adjustment(), 'value', Gio.SettingsBindFlags.DEFAULT);
        row.add_suffix(scale);
        return row;
    }

    private comboRow(settings: Gio.Settings, key: SettingKey, title: string, choices: Choice[]): Adw.ComboRow {
        const model = new Gtk.StringList();
        for (const [, label] of choices)
            model.append(label);
        const row = new Adw.ComboRow({title, model});
        const sync = () => {
            const index = choices.findIndex(([value]) => value === settings.get_string(key));
            row.set_selected(Math.max(0, index));
        };
        sync();
        const id = settings.connect(`changed::${key}`, sync);
        row.connect('destroy', () => settings.disconnect(id));
        row.connect('notify::selected', () => {
            const choice = choices[row.get_selected()];
            if (choice && settings.get_string(key) !== choice[0])
                settings.set_string(key, choice[0]);
        });
        return row;
    }

    private enabledConflicts(): string[] {
        try {
            const shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
            const enabled = shell.get_strv('enabled-extensions');
            return Object.entries(CONFLICTS)
                .filter(([uuid]) => enabled.includes(uuid))
                .map(([, name]) => name);
        } catch {
            return [];
        }
    }
}
