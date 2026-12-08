/**
 * HealthMonitor: turns reported errors into recovery actions.
 *
 * - A fatal error (layout/build/frame) schedules a soft rebuild.
 * - Minor errors (a signal handler hit a vanished window, ...) are only
 *   counted; a burst of them also schedules a rebuild.
 * - Rebuilds go through a CircuitBreaker: too many in a short window and
 *   the dock is rebuilt in SAFE MODE (no magnification, no animations,
 *   no blur) so the user always keeps a working dock.
 */

import {CircuitBreaker} from '../lib/resilience.ts';
import type {Severity} from './guard.ts';
import {log, nowMs} from './log.ts';
import type {Scope} from './scope.ts';

const MINOR_BURST = 5;
const MINOR_WINDOW_MS = 10_000;
const REBUILD_DELAY_MS = 250;
const SAFE_MODE_MIN_INTERVAL_MS = 30_000;

export type RebuildHandler = (reason: string, safeMode: boolean) => void;

export class HealthMonitor {
    private readonly scope: Scope;
    private readonly onRebuild: RebuildHandler;
    private readonly breaker = new CircuitBreaker({maxFailures: 4, windowMs: 60_000, cooldownMs: 10 * 60_000});
    private minor: number[] = [];
    private pendingId = 0;
    private pendingReason = '';
    private lastSafeRebuild = -Infinity;
    private rebuilding = false;
    private _safeMode = false;

    constructor(scope: Scope, onRebuild: RebuildHandler) {
        this.scope = scope;
        this.onRebuild = onRebuild;
    }

    get safeMode(): boolean {
        return this._safeMode;
    }

    report(context: string, _error: unknown, severity: Severity): void {
        if (this.rebuilding || this.scope.destroyed)
            return;
        const now = nowMs();
        if (severity === 'minor') {
            this.minor = this.minor.filter(t => now - t < MINOR_WINDOW_MS);
            this.minor.push(now);
            if (this.minor.length < MINOR_BURST)
                return;
            this.minor = [];
        }
        this.requestRebuild(`${severity} error in ${context}`);
    }

    /** Ask for a rebuild (debounced). Also used by the watchdog. */
    requestRebuild(reason: string): void {
        if (this.scope.destroyed || this.pendingId)
            return;
        const now = nowMs();
        const verdict = this.breaker.recordFailure(now);
        if (verdict === 'safe-mode') {
            if (this._safeMode && now - this.lastSafeRebuild < SAFE_MODE_MIN_INTERVAL_MS) {
                log.warn(`not rebuilding (${reason}): safe mode rebuild throttled`);
                return;
            }
            if (!this._safeMode)
                log.warn('too many failures; switching to safe mode (plain dock, no effects)');
            this._safeMode = true;
            this.lastSafeRebuild = now;
        }
        this.pendingReason = reason;
        this.pendingId = this.scope.timeout(REBUILD_DELAY_MS, 'rebuild', () => {
            this.pendingId = 0;
            this.run();
        });
    }

    /** Leave safe mode once the breaker cooled down (called on settings change / by the user). */
    tryRecover(): void {
        if (this._safeMode && !this.breaker.isOpen(nowMs())) {
            log.info('leaving safe mode');
            this._safeMode = false;
        }
    }

    private run(): void {
        log.warn(`rebuilding dock: ${this.pendingReason}${this._safeMode ? ' [safe mode]' : ''}`);
        this.rebuilding = true;
        try {
            this.onRebuild(this.pendingReason, this._safeMode);
        } catch (e) {
            log.error('rebuild', e);
        } finally {
            this.rebuilding = false;
        }
    }
}
