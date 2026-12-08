/**
 * Runtime: everything that exists while the extension is enabled.
 *
 * Owns settings, the HealthMonitor and the current Dock. Rebuilding the
 * dock (settings that change geometry, monitor changes, recovery after an
 * error) always goes through rebuild(), which destroys the old Dock scope
 * completely before creating a new one.
 */

import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import type {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {strongestApply, type Config} from './lib/settingsSpec.ts';
import {attempt, setErrorSink} from './core/guard.ts';
import {HealthMonitor} from './core/health.ts';
import {log, setDebugLogging} from './core/log.ts';
import {Scope} from './core/scope.ts';
import {DockSettings} from './core/settings.ts';
import {Dock} from './dock/dock.ts';
import {OverviewDashController} from './dock/overviewDash.ts';

const CONFLICTING_EXTENSIONS = [
    'dash2dock-lite@icedman.github.com',
    'dash-to-dock@micxgx.gmail.com',
    'ubuntu-dock@ubuntu.com',
    'dash-to-panel@jderose9.github.com',
];

export class Runtime {
    private readonly scope = new Scope('runtime');
    private readonly extension: Extension;
    private readonly settings: DockSettings;
    private readonly health: HealthMonitor;
    private readonly overviewDash = new OverviewDashController();
    private config: Config;
    private dock: Dock | null = null;

    constructor(extension: Extension) {
        this.extension = extension;
        this.settings = new DockSettings(extension.getSettings());
        this.config = this.settings.snapshot();
        setDebugLogging(this.config['debug-logging']);
        this.health = new HealthMonitor(this.scope.child('health'),
            (reason, safeMode) => this.rebuild(reason, safeMode));
        setErrorSink((context, error, severity) => this.health.report(context, error, severity));
        this.scope.add(() => setErrorSink(null));
    }

    start(): void {
        this.settings.watch(this.scope, keys => this.onSettingsChanged(keys));
        this.scope.connect(Main.layoutManager, 'monitors-changed',
            () => this.rebuild('monitors changed'));
        this.scope.connect(Main.overview, 'showing', () => this.syncOverviewDash());
        this.scope.add(() => this.overviewDash.restore());
        this.warnAboutConflicts();

        const layout = Main.layoutManager as unknown as {_startingUp?: boolean};
        if (layout._startingUp) {
            const id = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(id);
                this.rebuild('startup complete');
            });
            this.scope.add(() => {
                try {
                    Main.layoutManager.disconnect(id);
                } catch {
                    // already disconnected
                }
            });
        } else {
            this.rebuild('enabled');
        }
    }

    private onSettingsChanged(keys: Parameters<typeof strongestApply>[0]): void {
        this.config = this.settings.snapshot();
        setDebugLogging(this.config['debug-logging']);
        // The user is interacting: give a dock in safe mode another chance.
        this.health.tryRecover();
        const mode = strongestApply(keys);
        log.debug(`settings changed (${keys.join(', ')}) -> ${mode}`);
        if (!this.dock || mode === 'rebuild' || this.dock.safeMode !== this.health.safeMode) {
            this.rebuild('settings changed');
            return;
        }
        if (mode)
            this.dock.updateConfig(this.config, mode);
        this.syncOverviewDash();
    }

    private rebuild(reason: string, safeMode = this.health.safeMode): void {
        log.debug(`rebuild: ${reason}`);
        this.dock?.destroy();
        this.dock = null;

        const scope = this.scope.child('dock');
        const dock = attempt('build dock', () => new Dock({
            scope,
            extensionPath: this.extension.path,
            config: this.config,
            safeMode,
            monitorIndex: this.config['preferred-monitor'],
            health: this.health,
            requestRebuild: why => this.scope.idle('rebuild', () => this.rebuild(why)),
            openPreferences: () => this.extension.openPreferences(),
        }), null, 'fatal');

        if (dock) {
            this.dock = dock;
        } else {
            // Construction failed half-way: release whatever it created.
            scope.destroy();
        }
        this.syncOverviewDash();
    }

    private syncOverviewDash(): void {
        if (this.config['hide-overview-dash'] && this.dock)
            this.overviewDash.hide(this.dock.overviewReserve());
        else
            this.overviewDash.restore();
    }

    private warnAboutConflicts(): void {
        attempt('conflict check', () => {
            const shellSettings = new Gio.Settings({schema_id: 'org.gnome.shell'});
            const enabled = shellSettings.get_strv('enabled-extensions');
            const conflicts = CONFLICTING_EXTENSIONS.filter(uuid => enabled.includes(uuid));
            if (conflicts.length > 0) {
                log.warn(`other dock extensions are enabled and may overlap Harbor Dock: ${
                    conflicts.join(', ')}`);
            }
        });
    }

    destroy(): void {
        this.dock?.destroy();
        this.dock = null;
        this.scope.destroy();
    }
}
