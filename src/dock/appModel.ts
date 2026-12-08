/**
 * AppModel: computes the ordered list of dock entries from GNOME's
 * favourites (pinned apps, shared with the overview) and running apps.
 * It owns no actors; Dock reconciles actors against build() by key.
 */

import Shell from 'gi://Shell';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';

import type {Config} from '../lib/settingsSpec.ts';
import {stableRunningOrder} from '../lib/resilience.ts';
import type {Scope} from '../core/scope.ts';
import {appWindows} from './windows.ts';

export type StaticKind = 'separator' | 'show-apps' | 'trash';

export interface AppEntry {
    kind: 'app';
    key: string;
    app: Shell.App;
    pinned: boolean;
}

export interface StaticEntry {
    kind: StaticKind;
    key: string;
}

export type Entry = AppEntry | StaticEntry;

export const KEY_SHOW_APPS = 'show-apps';
export const KEY_TRASH = 'trash';
export const KEY_SEP_RUNNING = 'separator:running';
export const KEY_SEP_END = 'separator:end';

export class AppModel {
    private readonly scope: Scope;
    private readonly appSystem = Shell.AppSystem.get_default();
    private readonly onChanged: () => void;
    private config: Config;
    private runningOrder: string[] = [];
    private pendingId = 0;

    constructor(scope: Scope, config: Config, onChanged: () => void) {
        this.scope = scope;
        this.config = config;
        this.onChanged = onChanged;

        const queue = () => this.queueChanged();
        scope.connect(this.appSystem, 'installed-changed', queue);
        scope.connect(this.appSystem, 'app-state-changed', queue);
        scope.connect(AppFavorites.getAppFavorites(), 'changed', queue);
        // Workspace isolation depends on where windows live.
        scope.connect(global.workspace_manager, 'active-workspace-changed', () => {
            if (this.config['isolate-workspaces'])
                queue();
        });
        scope.connect(global.display, 'restacked', () => {
            if (this.config['isolate-workspaces'])
                queue();
        });
    }

    setConfig(config: Config): void {
        this.config = config;
        this.queueChanged();
    }

    private queueChanged(): void {
        if (this.pendingId)
            return;
        this.pendingId = this.scope.beforeRedraw('model-changed', () => {
            this.pendingId = 0;
            this.onChanged();
        });
    }

    build(): Entry[] {
        const config = this.config;
        const favorites = AppFavorites.getAppFavorites().getFavorites() as Shell.App[];
        const pinnedIds = new Set(favorites.map(app => app.get_id()));

        const running = this.appSystem.get_running().filter(app => {
            if (pinnedIds.has(app.get_id()))
                return false;
            if (config['isolate-workspaces'])
                return appWindows(app, true).length > 0;
            return true;
        });
        const runningById = new Map(running.map(app => [app.get_id(), app]));
        this.runningOrder = stableRunningOrder(this.runningOrder, running.map(app => app.get_id()));

        const entries: Entry[] = [];
        const showAppsAtStart = config['show-apps-button'] && config['apps-button-position'] === 'start';
        const showAppsAtEnd = config['show-apps-button'] && config['apps-button-position'] === 'end';

        if (showAppsAtStart)
            entries.push({kind: 'show-apps', key: KEY_SHOW_APPS});

        for (const app of favorites)
            entries.push({kind: 'app', key: app.get_id(), app, pinned: true});

        const runningEntries: AppEntry[] = [];
        for (const id of this.runningOrder) {
            const app = runningById.get(id);
            if (app)
                runningEntries.push({kind: 'app', key: id, app, pinned: false});
        }
        if (runningEntries.length > 0 && entries.length > 0)
            entries.push({kind: 'separator', key: KEY_SEP_RUNNING});
        entries.push(...runningEntries);

        if ((showAppsAtEnd || config['show-trash']) && entries.length > 0)
            entries.push({kind: 'separator', key: KEY_SEP_END});
        if (showAppsAtEnd)
            entries.push({kind: 'show-apps', key: KEY_SHOW_APPS});
        if (config['show-trash'])
            entries.push({kind: 'trash', key: KEY_TRASH});

        return entries;
    }
}
