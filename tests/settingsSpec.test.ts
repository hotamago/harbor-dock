import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, it} from 'node:test';

import {
    SETTINGS, SETTING_KEYS, defaultConfig, sanitize, strongestApply,
} from '../src/lib/settingsSpec.ts';
// @ts-expect-error -- plain JS build tool without type declarations
import {renderSchema, renderSettingsDoc, schemaPath, settingsDocPath} from '../tools/gen-schema.mjs';

describe('settings spec', () => {
    it('matches the committed GSettings schema (run `npm run gen:schema` if this fails)', () => {
        assert.equal(readFileSync(schemaPath as string, 'utf8'), renderSchema() as string);
    });

    it('matches docs/SETTINGS.md (run `npm run gen:schema` if this fails)', () => {
        assert.equal(readFileSync(settingsDocPath as string, 'utf8'), renderSettingsDoc() as string);
    });

    it('has defaults inside bounds and choices', () => {
        for (const key of SETTING_KEYS) {
            const spec = SETTINGS[key];
            if (spec.type === 'i' || spec.type === 'd')
                assert.ok(spec.default >= spec.min && spec.default <= spec.max, key);
            if (spec.type === 's')
                assert.ok((spec.choices as readonly string[]).includes(spec.default), key);
        }
    });

    it('sanitizes bad values to safe ones', () => {
        assert.equal(sanitize('icon-size', 9999), 128);
        assert.equal(sanitize('icon-size', 47.6), 48);
        assert.equal(sanitize('icon-size', 'big'), 48);
        assert.equal(sanitize('magnification-scale', Number.NaN), 1.6);
        assert.equal(sanitize('dock-position', 'top'), 'bottom');
        assert.equal(sanitize('show-trash', 1), true);
        assert.equal(sanitize('show-trash', false), false);
    });

    it('builds a default config with every key', () => {
        const config = defaultConfig();
        assert.deepEqual(Object.keys(config).sort(), [...SETTING_KEYS].sort());
    });

    it('ranks apply modes', () => {
        assert.equal(strongestApply([]), null);
        assert.equal(strongestApply(['debug-logging', 'theme']), 'style');
        assert.equal(strongestApply(['theme', 'dock-position']), 'rebuild');
    });
});
