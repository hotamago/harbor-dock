import type Gio from 'gi://Gio';

import {
    SETTINGS, SETTING_KEYS, sanitize, type Config, type SettingKey, type SettingValue,
} from '../lib/settingsSpec.ts';
import type {Scope} from './scope.ts';

/**
 * Typed, sanitizing view over the extension's Gio.Settings. Values are
 * always clamped/validated through settingsSpec so a hand-edited dconf
 * value can never crash the dock.
 */
export class DockSettings {
    readonly gsettings: Gio.Settings;

    constructor(gsettings: Gio.Settings) {
        this.gsettings = gsettings;
    }

    get<K extends SettingKey>(key: K): SettingValue<K> {
        const spec = SETTINGS[key];
        let raw: unknown;
        switch (spec.type) {
        case 'b':
            raw = this.gsettings.get_boolean(key);
            break;
        case 'i':
            raw = this.gsettings.get_int(key);
            break;
        case 'd':
            raw = this.gsettings.get_double(key);
            break;
        case 's':
            raw = this.gsettings.get_string(key);
            break;
        }
        return sanitize(key, raw);
    }

    snapshot(): Config {
        const out: Record<string, unknown> = {};
        for (const key of SETTING_KEYS)
            out[key] = this.get(key);
        return out as Config;
    }

    /**
     * Calls `callback` with the batch of keys changed in the same main-loop
     * iteration (dconf writes from the prefs window arrive in bursts).
     */
    watch(scope: Scope, callback: (keys: SettingKey[]) => void): void {
        const pending = new Set<SettingKey>();
        let idleId = 0;
        scope.connect(this.gsettings, 'changed', (_s: Gio.Settings, key: string) => {
            if (!(key in SETTINGS))
                return;
            pending.add(key as SettingKey);
            if (!idleId) {
                idleId = scope.idle('settings-batch', () => {
                    idleId = 0;
                    const keys = [...pending];
                    pending.clear();
                    callback(keys);
                });
            }
        });
    }
}
