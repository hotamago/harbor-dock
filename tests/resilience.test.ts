import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
    CircuitBreaker, RateLimiter, insertionIndex, planReconcile, stableRunningOrder,
} from '../src/lib/resilience.ts';

describe('CircuitBreaker', () => {
    it('allows rebuilds until too many failures, then enters safe mode', () => {
        const b = new CircuitBreaker({maxFailures: 3, windowMs: 1000, cooldownMs: 5000});
        assert.equal(b.recordFailure(0), 'rebuild');
        assert.equal(b.recordFailure(10), 'rebuild');
        assert.equal(b.recordFailure(20), 'rebuild');
        assert.equal(b.recordFailure(30), 'safe-mode');
        assert.ok(b.isOpen(100));
        assert.equal(b.recordFailure(200), 'safe-mode');
    });

    it('forgets failures outside the window', () => {
        const b = new CircuitBreaker({maxFailures: 2, windowMs: 100, cooldownMs: 1000});
        b.recordFailure(0);
        b.recordFailure(50);
        assert.equal(b.recordFailure(500), 'rebuild');
    });

    it('closes again after the cooldown', () => {
        const b = new CircuitBreaker({maxFailures: 0, windowMs: 100, cooldownMs: 1000});
        assert.equal(b.recordFailure(0), 'safe-mode');
        assert.ok(b.isOpen(999));
        assert.ok(!b.isOpen(1000));
        b.reset();
        assert.ok(!b.isOpen(1001));
    });
});

describe('RateLimiter', () => {
    it('drops repeats inside the interval and reports how many', () => {
        const r = new RateLimiter(1000);
        assert.equal(r.check('x', 0), 0);
        assert.equal(r.check('x', 10), -1);
        assert.equal(r.check('x', 20), -1);
        assert.equal(r.check('y', 20), 0);
        assert.equal(r.check('x', 1500), 2);
    });
});

describe('planReconcile', () => {
    it('computes adds, removes and order', () => {
        const plan = planReconcile(['a', 'b', 'c'], ['c', 'a', 'd', 'a']);
        assert.deepEqual(plan.order, ['c', 'a', 'd']);
        assert.deepEqual(plan.add, ['d']);
        assert.deepEqual(plan.remove, ['b']);
        assert.deepEqual(plan.keep, ['c', 'a']);
    });

    it('replaces kept keys whose object changed and nothing else', () => {
        const oldApp = {}, newApp = {}, same = {};
        const plan = planReconcile(['sep', 'window:7', 'pinned', 'gone'], ['sep', 'pinned', 'window:7', 'new'], {
            current: new Map<string, unknown>([['window:7', oldApp], ['pinned', same], ['gone', {}]]),
            next: new Map<string, unknown>([['window:7', newApp], ['pinned', same], ['new', {}]]),
        });
        assert.deepEqual(plan.replace, ['window:7']);
        assert.deepEqual(plan.add, ['new']);
        assert.deepEqual(plan.remove, ['gone']);
    });

    it('replaces nothing without identity information', () => {
        assert.deepEqual(planReconcile(['a'], ['a']).replace, []);
    });
});

describe('stableRunningOrder', () => {
    it('keeps old order, drops stopped apps, appends new ones', () => {
        assert.deepEqual(stableRunningOrder(['a', 'b', 'c'], ['c', 'x', 'a']), ['a', 'c', 'x']);
        assert.deepEqual(stableRunningOrder([], ['b', 'a']), ['b', 'a']);
    });
});

describe('insertionIndex', () => {
    it('finds the slot before which to insert', () => {
        assert.equal(insertionIndex([10, 20, 30], 5), 0);
        assert.equal(insertionIndex([10, 20, 30], 15), 1);
        assert.equal(insertionIndex([10, 20, 30], 99), 3);
        assert.equal(insertionIndex([], 5), 0);
    });
});
