import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
    decideClick, nextIndex, shouldShow, windowsOverlap, type ClickInput, type VisibilityInput,
} from '../src/lib/policy.ts';

const click: ClickInput = {
    button: 1, ctrl: false, running: true, windowCount: 2, appFocused: false,
    canOpenNewWindow: true, action: 'focus-minimize',
};

describe('decideClick', () => {
    it('opens the menu on right click', () => {
        assert.equal(decideClick({...click, button: 3}), 'menu');
    });

    it('launches stopped apps', () => {
        assert.equal(decideClick({...click, running: false, windowCount: 0}), 'launch');
        assert.equal(decideClick({...click, running: false, button: 2}), 'launch');
    });

    it('opens a new window on middle click or ctrl+click when possible', () => {
        assert.equal(decideClick({...click, button: 2}), 'new-window');
        assert.equal(decideClick({...click, ctrl: true}), 'new-window');
        assert.equal(decideClick({...click, button: 2, canOpenNewWindow: false}), 'activate');
    });

    it('activates unfocused apps', () => {
        assert.equal(decideClick(click), 'activate');
    });

    it('applies the focused-app action', () => {
        const focused = {...click, appFocused: true};
        assert.equal(decideClick({...focused, action: 'focus'}), 'activate');
        assert.equal(decideClick({...focused, action: 'focus-minimize'}), 'minimize');
        assert.equal(decideClick({...focused, action: 'cycle'}), 'cycle');
        assert.equal(decideClick({...focused, action: 'cycle', windowCount: 1}), 'minimize');
    });

    it('activates a running app without windows on this workspace', () => {
        assert.equal(decideClick({...click, appFocused: true, windowCount: 0}), 'activate');
    });
});

describe('nextIndex', () => {
    it('wraps in both directions', () => {
        assert.equal(nextIndex(0, 3, 1), 1);
        assert.equal(nextIndex(2, 3, 1), 0);
        assert.equal(nextIndex(0, 3, -1), 2);
        assert.equal(nextIndex(-1, 3, 1), 0);
        assert.equal(nextIndex(-1, 3, -1), 2);
        assert.equal(nextIndex(0, 0, 1), -1);
    });
});

describe('shouldShow', () => {
    const idle: VisibilityInput = {mode: 'intellihide', hovered: false, menuOpen: false, dragging: false,
        overview: false, revealed: false, overlap: false};

    it('always shows in never mode', () => {
        assert.ok(shouldShow({...idle, mode: 'never', overlap: true}));
    });

    it('intellihide hides only on overlap', () => {
        assert.ok(shouldShow(idle));
        assert.ok(!shouldShow({...idle, overlap: true}));
    });

    it('autohide hides when idle', () => {
        assert.ok(!shouldShow({...idle, mode: 'autohide'}));
    });

    it('stays visible while interacting', () => {
        for (const flag of ['hovered', 'menuOpen', 'dragging', 'overview', 'revealed'] as const) {
            assert.ok(shouldShow({...idle, mode: 'autohide', overlap: true, [flag]: true}), flag);
        }
    });
});

describe('windowsOverlap', () => {
    const dock = {x: 0, y: 1000, width: 1920, height: 80};
    const windows = [
        {rect: {x: 0, y: 0, width: 800, height: 600}, appKey: 'a'},
        {rect: {x: 900, y: 500, width: 800, height: 560}, appKey: 'b'},
    ];

    it('considers all windows by default', () => {
        assert.ok(windowsOverlap(dock, windows, 'all-windows', null));
    });

    it('can restrict to the focused app', () => {
        assert.ok(!windowsOverlap(dock, windows, 'focused-app', 'a'));
        assert.ok(windowsOverlap(dock, windows, 'focused-app', 'b'));
    });
});
