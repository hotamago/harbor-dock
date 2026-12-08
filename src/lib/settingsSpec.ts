/**
 * Single source of truth for every GSettings key: type, default, bounds
 * and how a change is applied. tests/settingsSpec.test.ts checks that
 * data/schemas/org.gnome.shell.extensions.harbor-dock.gschema.xml matches
 * this table exactly, so add new keys in BOTH places.
 *
 * Pure module (no GJS imports).
 */

/**
 * How the running dock reacts when a key changes:
 * - rebuild: tear down and recreate the dock (geometry/monitor changes)
 * - layout:  recompute metrics and relayout in place
 * - style:   restyle only
 * - behavior: read lazily at use time, nothing to do
 */
export type ApplyMode = 'rebuild' | 'layout' | 'style' | 'behavior';

interface Base {
    summary: string;
    apply: ApplyMode;
}
export interface BoolSpec extends Base { type: 'b'; default: boolean }
export interface IntSpec extends Base { type: 'i'; default: number; min: number; max: number }
export interface DoubleSpec extends Base { type: 'd'; default: number; min: number; max: number }
export interface StringSpec extends Base { type: 's'; default: string; choices: readonly string[] }
export type KeySpec = BoolSpec | IntSpec | DoubleSpec | StringSpec;

export const SCHEMA_ID = 'org.gnome.shell.extensions.harbor-dock';

export const SETTINGS = {
    'dock-position': {type: 's', default: 'bottom', choices: ['bottom', 'left', 'right'],
        summary: 'Screen edge the dock is attached to', apply: 'rebuild'},
    'preferred-monitor': {type: 'i', default: -1, min: -1, max: 16,
        summary: 'Monitor index for the dock (-1 = primary)', apply: 'rebuild'},
    'icon-size': {type: 'i', default: 48, min: 24, max: 128,
        summary: 'Resting icon size in logical pixels', apply: 'rebuild'},
    'item-spacing': {type: 'i', default: 6, min: 0, max: 24,
        summary: 'Space between icons', apply: 'rebuild'},
    'dock-margin': {type: 'i', default: 6, min: 0, max: 64,
        summary: 'Gap between the dock and the screen edge', apply: 'rebuild'},
    'magnification-scale': {type: 'd', default: 1.6, min: 1.0, max: 2.5,
        summary: 'Peak magnification of the hovered icon (1.0 disables)', apply: 'rebuild'},
    'magnification-spread': {type: 'd', default: 2.5, min: 1.0, max: 6.0,
        summary: 'How many neighbouring icons are magnified', apply: 'layout'},
    'hide-mode': {type: 's', default: 'intellihide', choices: ['never', 'intellihide', 'autohide'],
        summary: 'When the dock hides itself', apply: 'rebuild'},
    'intellihide-scope': {type: 's', default: 'all-windows', choices: ['all-windows', 'focused-app'],
        summary: 'Which windows make the dock hide in intellihide mode', apply: 'behavior'},
    'hide-delay': {type: 'i', default: 400, min: 0, max: 3000,
        summary: 'Delay before hiding (ms)', apply: 'behavior'},
    'reveal-pressure': {type: 'i', default: 80, min: 0, max: 500,
        summary: 'Pointer pressure needed at the edge to reveal a hidden dock (0 = instant)',
        apply: 'rebuild'},
    'click-action': {type: 's', default: 'focus-minimize', choices: ['focus', 'focus-minimize', 'cycle'],
        summary: 'What clicking the icon of the focused app does', apply: 'behavior'},
    'scroll-action': {type: 's', default: 'cycle-windows', choices: ['none', 'cycle-windows'],
        summary: 'What scrolling over an app icon does', apply: 'behavior'},
    'indicator-style': {type: 's', default: 'dot', choices: ['none', 'dot', 'dots'],
        summary: 'Running app indicator', apply: 'layout'},
    'show-apps-button': {type: 'b', default: true,
        summary: 'Show the applications grid button', apply: 'layout'},
    'apps-button-position': {type: 's', default: 'start', choices: ['start', 'end'],
        summary: 'Where the applications button sits', apply: 'layout'},
    'show-trash': {type: 'b', default: true,
        summary: 'Show the trash at the end of the dock', apply: 'layout'},
    'isolate-workspaces': {type: 'b', default: false,
        summary: 'Only show running apps that have windows on the current workspace', apply: 'layout'},
    'theme': {type: 's', default: 'auto', choices: ['auto', 'light', 'dark'],
        summary: 'Dock colour scheme', apply: 'style'},
    'background-opacity': {type: 'd', default: 0.42, min: 0.0, max: 1.0,
        summary: 'Opacity of the dock background', apply: 'style'},
    'corner-radius': {type: 'i', default: 18, min: 0, max: 40,
        summary: 'Corner radius of the dock background', apply: 'style'},
    'hide-overview-dash': {type: 'b', default: true,
        summary: 'Hide the built-in dash in the overview', apply: 'behavior'},
    'bounce-on-launch': {type: 'b', default: true,
        summary: 'Bounce icons while an app is starting', apply: 'behavior'},
    'bounce-on-attention': {type: 'b', default: true,
        summary: 'Bounce icons when an app requests attention', apply: 'behavior'},
    'show-tooltips': {type: 'b', default: true,
        summary: 'Show app names above hovered icons', apply: 'behavior'},
    'debug-logging': {type: 'b', default: false,
        summary: 'Verbose logging to the journal', apply: 'behavior'},
} as const satisfies Record<string, KeySpec>;

export type SettingKey = keyof typeof SETTINGS;

type ValueOf<S> = S extends {type: 'b'} ? boolean
    : S extends {type: 'i' | 'd'} ? number
        : S extends {type: 's'; choices: readonly (infer C)[]} ? C
            : never;

export type SettingValue<K extends SettingKey> = ValueOf<(typeof SETTINGS)[K]>;
export type Config = {readonly [K in SettingKey]: SettingValue<K>};

export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

/** Clamp/validate a raw value; invalid values fall back to the default. */
export function sanitize<K extends SettingKey>(key: K, raw: unknown): SettingValue<K> {
    const spec: KeySpec = SETTINGS[key];
    switch (spec.type) {
    case 'b':
        return (typeof raw === 'boolean' ? raw : spec.default) as SettingValue<K>;
    case 'i': {
        const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : spec.default;
        return Math.min(spec.max, Math.max(spec.min, n)) as SettingValue<K>;
    }
    case 'd': {
        const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : spec.default;
        return Math.min(spec.max, Math.max(spec.min, n)) as SettingValue<K>;
    }
    case 's':
        return (typeof raw === 'string' && spec.choices.includes(raw) ? raw : spec.default) as SettingValue<K>;
    }
}

export function defaultConfig(): Config {
    const out: Record<string, unknown> = {};
    for (const key of SETTING_KEYS)
        out[key] = SETTINGS[key].default;
    return out as Config;
}

/** Strongest apply mode among changed keys (rebuild > layout > style > behavior). */
export function strongestApply(keys: readonly SettingKey[]): ApplyMode | null {
    const rank: Record<ApplyMode, number> = {behavior: 0, style: 1, layout: 2, rebuild: 3};
    let best: ApplyMode | null = null;
    for (const key of keys) {
        const mode = SETTINGS[key].apply;
        if (best === null || rank[mode] > rank[best])
            best = mode;
    }
    return best;
}
