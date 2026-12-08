import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
    approach, bump, bumpIntegral, maxGrowth, placeSlots, strengthOf, warp,
    type MagnifyOptions, type RestSlot,
} from '../src/lib/magnification.ts';

const opts: MagnifyOptions = {iconSize: 48, maxScale: 1.6, spread: 2.5, amount: 1};

function row(n: number, size = 48, spacing = 6): RestSlot[] {
    return Array.from({length: n}, (_, i) => ({start: i * (size + spacing), size, scalable: true}));
}

describe('bump profile', () => {
    it('peaks at 1 in the middle and vanishes at the edges', () => {
        assert.equal(bump(0), 1);
        assert.equal(bump(1), 0);
        assert.equal(bump(-1.5), 0);
        assert.ok(bump(0.5) > 0 && bump(0.5) < 1);
    });

    it('integral is odd, monotonic and saturates at ±1/2', () => {
        assert.equal(bumpIntegral(0), 0);
        assert.equal(bumpIntegral(5), 0.5);
        assert.equal(bumpIntegral(-5), -0.5);
        assert.ok(Math.abs(bumpIntegral(1 - 1e-9) - 0.5) < 1e-6);
        assert.ok(Math.abs(bumpIntegral(0.3) + bumpIntegral(-0.3)) < 1e-12);
        let prev = -1;
        for (let x = -1.2; x <= 1.2; x += 0.05) {
            const v = bumpIntegral(x);
            assert.ok(v >= prev);
            prev = v;
        }
    });
});

describe('placeSlots', () => {
    it('is the identity without a pointer', () => {
        const slots = row(5);
        const placed = placeSlots(slots, null, opts);
        placed.slots.forEach((p, i) => {
            assert.equal(p.scale, 1);
            assert.equal(p.center, slots[i].start + 24);
        });
        assert.equal(placed.start, 0);
        assert.equal(placed.end, slots[4].start + 48);
    });

    it('is the identity when magnification is disabled', () => {
        const placed = placeSlots(row(5), 100, {...opts, maxScale: 1});
        placed.slots.forEach(p => assert.equal(p.scale, 1));
    });

    it('scales the icon under the pointer to exactly maxScale', () => {
        const slots = row(9);
        const target = slots[4];
        const placed = placeSlots(slots, target.start + 24, opts);
        assert.ok(Math.abs(placed.slots[4].scale - 1.6) < 1e-9);
        // and keeps it centred under the pointer
        assert.ok(Math.abs(placed.slots[4].center - (target.start + 24)) < 1e-9);
    });

    it('never makes icons overlap and decreases scale away from the pointer', () => {
        const slots = row(12);
        const pointer = slots[5].start + 10;
        const placed = placeSlots(slots, pointer, opts).slots;
        for (let i = 1; i < placed.length; i++) {
            const prevEnd = placed[i - 1].center + placed[i - 1].size / 2;
            const start = placed[i].center - placed[i].size / 2;
            assert.ok(start >= prevEnd - 1e-9, `overlap at ${i}`);
        }
        assert.ok(placed[5].scale > placed[3].scale);
        assert.ok(placed[3].scale > placed[1].scale);
        assert.equal(placed[11].scale, 1);
    });

    it('grows the dock by at most maxGrowth', () => {
        const slots = row(15);
        const restLength = slots[14].start + 48;
        const growth = maxGrowth(opts);
        for (let p = -50; p < restLength + 50; p += 7) {
            const placed = placeSlots(slots, p, opts);
            const length = placed.end - placed.start;
            assert.ok(length <= restLength + growth + 1e-6);
            assert.ok(length >= restLength - 1e-6);
        }
    });

    it('scales the effect with amount', () => {
        const slots = row(5);
        const half = placeSlots(slots, slots[2].start + 24, {...opts, amount: 0.5});
        assert.ok(Math.abs(half.slots[2].scale - 1.3) < 1e-9);
    });

    it('moves but does not scale non-scalable slots', () => {
        const slots: RestSlot[] = [...row(3), {start: 162, size: 14, scalable: false}];
        const placed = placeSlots(slots, 100, opts);
        assert.equal(placed.slots[3].scale, 1);
        assert.equal(placed.slots[3].size, 14);
    });

    it('handles an empty dock', () => {
        assert.deepEqual(placeSlots([], 10, opts), {slots: [], start: 0, end: 0});
    });
});

describe('strength and warp', () => {
    it('is zero when inputs are degenerate', () => {
        assert.equal(strengthOf({...opts, amount: 0}), 0);
        assert.equal(strengthOf({...opts, iconSize: 0}), 0);
        assert.equal(strengthOf({...opts, spread: 0}), 0);
        assert.equal(warp(10, 0, 0, 100), 10);
    });
});

describe('approach', () => {
    it('converges monotonically and snaps', () => {
        let v = 0;
        for (let i = 0; i < 100; i++)
            v = approach(v, 1, 16, 60);
        assert.equal(v, 1);
    });

    it('snaps immediately with zero tau and ignores bad dt', () => {
        assert.equal(approach(0, 1, 16, 0), 1);
        assert.equal(approach(0.3, 1, 0, 50), 0.3);
        assert.equal(approach(0.3, 1, Number.NaN, 50), 0.3);
    });
});
