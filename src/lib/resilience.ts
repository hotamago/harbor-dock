/**
 * Pure building blocks for fault tolerance: a circuit breaker that decides
 * whether the dock may rebuild itself after an error, and a log rate
 * limiter. Time is injected so the logic is deterministic in tests.
 */

export interface BreakerOptions {
    /** Failures allowed inside `windowMs` before the breaker trips. */
    maxFailures: number;
    windowMs: number;
    /** How long the breaker stays open (safe mode) once tripped. */
    cooldownMs: number;
}

export type BreakerVerdict = 'rebuild' | 'safe-mode';

export class CircuitBreaker {
    private readonly opts: BreakerOptions;
    private failures: number[] = [];
    private openedAt: number | null = null;

    constructor(opts: BreakerOptions) {
        this.opts = opts;
    }

    /** Record a failure at `now` and return what the caller should do. */
    recordFailure(now: number): BreakerVerdict {
        if (this.isOpen(now))
            return 'safe-mode';
        this.failures = this.failures.filter(t => now - t < this.opts.windowMs);
        this.failures.push(now);
        if (this.failures.length > this.opts.maxFailures) {
            this.openedAt = now;
            this.failures = [];
            return 'safe-mode';
        }
        return 'rebuild';
    }

    isOpen(now: number): boolean {
        if (this.openedAt === null)
            return false;
        if (now - this.openedAt >= this.opts.cooldownMs) {
            this.openedAt = null;
            return false;
        }
        return true;
    }

    reset(): void {
        this.failures = [];
        this.openedAt = null;
    }
}

/** Allows one message per key per interval; counts what it suppressed. */
export class RateLimiter {
    private readonly intervalMs: number;
    private readonly last = new Map<string, number>();
    private readonly suppressed = new Map<string, number>();

    constructor(intervalMs: number) {
        this.intervalMs = intervalMs;
    }

    /** Returns the number of suppressed messages since the last allowed one, or -1 to drop. */
    check(key: string, now: number): number {
        const prev = this.last.get(key);
        if (prev !== undefined && now - prev < this.intervalMs) {
            this.suppressed.set(key, (this.suppressed.get(key) ?? 0) + 1);
            return -1;
        }
        this.last.set(key, now);
        const count = this.suppressed.get(key) ?? 0;
        this.suppressed.delete(key);
        if (this.last.size > 500)
            this.last.clear();
        return count;
    }
}

/**
 * Keyed reconciliation plan: which keys to create, drop and keep, and the
 * final order. Duplicate keys in `next` are ignored after the first.
 */
export interface ReconcilePlan {
    add: string[];
    remove: string[];
    keep: string[];
    /** Kept keys whose object changed: the item must be rebuilt in place. */
    replace: string[];
    order: string[];
}

/**
 * Objects behind each key, compared by identity. GNOME can hand out a new
 * Shell.App under an id it already used (a window-backed app is recreated
 * when its window changes WM_CLASS; a launcher is reloaded when its desktop
 * file changes). An item bound to the old object shows a dead app.
 */
export interface ReconcileIdentity {
    current: ReadonlyMap<string, unknown>;
    next: ReadonlyMap<string, unknown>;
}

export function planReconcile(current: readonly string[], next: readonly string[],
    identity?: ReconcileIdentity): ReconcilePlan {
    const order: string[] = [];
    const seen = new Set<string>();
    for (const key of next) {
        if (!seen.has(key)) {
            seen.add(key);
            order.push(key);
        }
    }
    const currentSet = new Set(current);
    const keep = order.filter(k => currentSet.has(k));
    return {
        add: order.filter(k => !currentSet.has(k)),
        remove: current.filter(k => !seen.has(k)),
        keep,
        replace: identity ? keep.filter(k => identity.current.get(k) !== identity.next.get(k)) : [],
        order,
    };
}

/**
 * Stable order for running (non-pinned) apps: keeps the previous order,
 * drops apps that stopped and appends newly started ones at the end, like
 * the macOS dock.
 */
export function stableRunningOrder(previous: readonly string[], running: readonly string[]): string[] {
    const runningSet = new Set(running);
    const kept = previous.filter(id => runningSet.has(id));
    const keptSet = new Set(kept);
    const added = running.filter(id => !keptSet.has(id));
    return [...kept, ...added];
}

/** Insertion index for a drag at axis coordinate `pos` over slot centres. */
export function insertionIndex(centers: readonly number[], pos: number): number {
    let i = 0;
    while (i < centers.length && pos > centers[i])
        i++;
    return i;
}
