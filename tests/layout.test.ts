import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
    barrierSpec, computeMetrics, dockStrip, fitIconSize, hiddenOffset, localRect, overviewReserve, rectsOverlap,
    requiredLength, restSlots, rootRect, strutRect, type FitInput,
} from '../src/lib/layout.ts';

const monitor = {x: 1920, y: 0, width: 1920, height: 1080};
const metrics = computeMetrics({iconSize: 48, spacing: 6, margin: 6, maxScale: 1.6});

describe('metrics', () => {
    it('derives a background thicker than the icon and enough headroom', () => {
        assert.ok(metrics.thickness > metrics.iconSize);
        assert.ok(metrics.headroom >= 48 * 0.6 + metrics.bounceHeight);
    });
});

describe('restSlots', () => {
    it('lays out icons and separators with spacing', () => {
        const {slots, length} = restSlots([
            {kind: 'icon', presence: 1},
            {kind: 'separator', presence: 1},
            {kind: 'icon', presence: 1},
        ], metrics);
        assert.equal(slots[0].start, 0);
        assert.equal(slots[1].start, 48 + 6);
        assert.equal(slots[1].scalable, false);
        assert.equal(slots[2].start, 48 + 6 + metrics.separatorSize + 6);
        assert.equal(length, slots[2].start + 48);
    });

    it('collapses slots (and their spacing) with presence', () => {
        const {slots, length} = restSlots([
            {kind: 'icon', presence: 1},
            {kind: 'icon', presence: 0},
            {kind: 'icon', presence: 1},
        ], metrics);
        assert.equal(slots[1].size, 0);
        assert.equal(slots[2].start, 54);
        assert.equal(length, 102);
    });

    it('adds no leading spacing when the first slot is collapsed', () => {
        const {slots} = restSlots([
            {kind: 'icon', presence: 0},
            {kind: 'icon', presence: 1},
        ], metrics);
        assert.equal(slots[1].start, 0);
    });
});

describe('fitIconSize', () => {
    const base: FitInput = {requested: 64, iconCount: 10, separatorCount: 1, available: 1920,
        spacing: 6, margin: 6, maxScale: 1.6, spread: 2.5};

    it('keeps the requested size when it fits', () => {
        assert.equal(fitIconSize(base), 64);
    });

    it('shrinks icons when there are too many', () => {
        const size = fitIconSize({...base, iconCount: 40});
        assert.ok(size < 64);
        assert.ok(requiredLength(size, {...base, iconCount: 40}) <= 1920);
    });

    it('never goes below the minimum', () => {
        assert.equal(fitIconSize({...base, iconCount: 500, minSize: 16}), 16);
    });
});

describe('dockStrip', () => {
    it('keeps the full monitor for a bottom dock', () => {
        assert.deepEqual(dockStrip('bottom', monitor, 32), monitor);
    });
    it('skips the top bar for side docks', () => {
        assert.deepEqual(dockStrip('left', monitor, 32), {x: 1920, y: 32, width: 1920, height: 1048});
        assert.deepEqual(dockStrip('right', monitor, 31.6), {x: 1920, y: 32, width: 1920, height: 1048});
    });
    it('ignores invalid insets and never goes negative', () => {
        assert.deepEqual(dockStrip('left', monitor, 0), monitor);
        assert.deepEqual(dockStrip('left', monitor, -5), monitor);
        assert.deepEqual(dockStrip('left', monitor, Number.NaN), monitor);
        assert.deepEqual(dockStrip('left', monitor, 5000), {x: 1920, y: 1080, width: 1920, height: 0});
    });
});

describe('rects', () => {
    it('places the root strip along each edge', () => {
        const depth = metrics.margin + metrics.thickness + metrics.headroom;
        assert.deepEqual(rootRect('bottom', monitor, metrics),
            {x: 1920, y: 1080 - depth, width: 1920, height: depth});
        assert.deepEqual(rootRect('left', monitor, metrics), {x: 1920, y: 0, width: depth, height: 1080});
        assert.deepEqual(rootRect('right', monitor, metrics),
            {x: 3840 - depth, y: 0, width: depth, height: 1080});
    });

    it('converts axis/cross boxes to root-local rects', () => {
        const root = rootRect('bottom', monitor, metrics);
        assert.deepEqual(localRect('bottom', root, 100, 50, 0, 10),
            {x: 100, y: root.height - 10, width: 50, height: 10});
        const side = rootRect('right', monitor, metrics);
        assert.deepEqual(localRect('right', side, 100, 50, 0, 10),
            {x: side.width - 10, y: 100, width: 10, height: 50});
        assert.deepEqual(localRect('left', side, 100, 50, 4, 10), {x: 4, y: 100, width: 10, height: 50});
    });

    it('reserves a strut of margin + thickness', () => {
        const strut = strutRect('bottom', monitor, metrics);
        assert.equal(strut.height, metrics.margin + metrics.thickness);
        assert.equal(strut.y + strut.height, 1080);
    });

    it('hides towards the edge', () => {
        assert.ok(hiddenOffset('bottom', metrics).y > 0);
        assert.ok(hiddenOffset('left', metrics).x < 0);
        assert.ok(hiddenOffset('right', metrics).x > 0);
    });

    it('builds edge barriers in monitor space', () => {
        assert.deepEqual(barrierSpec('bottom', monitor, 100, 300),
            {x1: 2020, y1: 1080, x2: 2220, y2: 1080, direction: 'negative-y'});
        assert.equal(barrierSpec('left', monitor, 0, 10).direction, 'positive-x');
        assert.equal(barrierSpec('right', monitor, 0, 10).x1, 3840);
    });

    it('detects overlap strictly', () => {
        const a = {x: 0, y: 0, width: 10, height: 10};
        assert.ok(rectsOverlap(a, {x: 5, y: 5, width: 10, height: 10}));
        assert.ok(!rectsOverlap(a, {x: 10, y: 0, width: 10, height: 10}));
    });
});

describe('overviewReserve', () => {
    it('returns 0 for side docks or non-primary monitors', () => {
        assert.equal(overviewReserve({
            position: 'left', onPrimaryMonitor: true, metrics, maxScale: 1.6, scaleFactor: 1,
        }), 0);
        assert.equal(overviewReserve({
            position: 'right', onPrimaryMonitor: true, metrics, maxScale: 1.6, scaleFactor: 1,
        }), 0);
        assert.equal(overviewReserve({
            position: 'bottom', onPrimaryMonitor: false, metrics, maxScale: 1.6, scaleFactor: 1,
        }), 0);
    });

    it('adds chrome clearance above the resting dock plate', () => {
        const reserved = overviewReserve({
            position: 'bottom', onPrimaryMonitor: true, metrics, maxScale: 1.6, scaleFactor: 1,
        });
        assert.equal(reserved, 120);
        assert.ok(reserved > metrics.margin + metrics.thickness);

        const compact = computeMetrics({iconSize: 38, spacing: 6, margin: 0, maxScale: 1.4});
        assert.equal(overviewReserve({
            position: 'bottom', onPrimaryMonitor: true, metrics: compact, maxScale: 1.4, scaleFactor: 1,
        }), 100);
    });

    it('scales clearance with stage scale factor', () => {
        assert.equal(overviewReserve({
            position: 'bottom', onPrimaryMonitor: true, metrics, maxScale: 1.6, scaleFactor: 2,
        }), 172);
    });

    it('uses peak magnification height when it dominates chrome clearance', () => {
        const large = computeMetrics({iconSize: 64, spacing: 6, margin: 6, maxScale: 2.0});
        // restHeight = 6 + 64 + 18 = 88 -> 88 + 52 = 140
        // peakHeight = 6 + 9 + 128 = 143 -> 143 + 16 = 159
        assert.equal(overviewReserve({
            position: 'bottom', onPrimaryMonitor: true, metrics: large, maxScale: 2.0, scaleFactor: 1,
        }), 159);
    });

    it('falls back to scaleFactor 1 for invalid values', () => {
        const expected = 120;
        for (const sf of [0, -1, Number.NaN]) {
            assert.equal(overviewReserve({
                position: 'bottom', onPrimaryMonitor: true, metrics, maxScale: 1.6, scaleFactor: sf,
            }), expected);
        }
    });
});
