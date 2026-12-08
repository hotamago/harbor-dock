/**
 * Pure math for the macOS-style "fish-eye" magnification.
 *
 * This module has NO GJS imports so it can be unit-tested under Node
 * (see tests/magnification.test.ts). Keep it that way.
 *
 * Model
 * -----
 * Every point `t` on the dock axis (rest coordinates, px) is moved by a
 * continuous, monotonic "warp" function centred on the pointer `p`:
 *
 *     warp(t) = t + k * R * F((t - p) / R)
 *
 * where F is the antiderivative of the bump f(x) = cos²(πx/2) on [-1, 1]
 * (0 outside), R is the influence radius in px and k the strength.
 * The local scale is warp'(t) = 1 + k * f((t - p) / R), so an icon whose
 * rest interval is [a, b] is drawn on [warp(a), warp(b)]. Because warp is
 * monotonic, magnified icons never overlap, the icon under the pointer
 * stays under the pointer and the dock grows smoothly on both sides.
 */

export interface MagnifyOptions {
    /** Resting icon size along the dock axis (px). */
    iconSize: number;
    /** Peak scale of an icon centred under the pointer (1 = disabled). */
    maxScale: number;
    /** Half-width of the magnification bump, measured in icons. */
    spread: number;
    /** Animation progress of the effect: 0 = at rest, 1 = fully magnified. */
    amount: number;
}

export interface RestSlot {
    /** Rest start coordinate along the axis (px). */
    start: number;
    /** Rest size along the axis (px). May be 0 for collapsed items. */
    size: number;
    /** Separators and gaps move with the warp but do not scale. */
    scalable: boolean;
}

export interface PlacedSlot {
    /** Magnified centre along the axis (px). */
    center: number;
    /** Magnified size along the axis (px). */
    size: number;
    /** size / rest size (1 for non-scalable slots). */
    scale: number;
}

export interface Placement {
    slots: PlacedSlot[];
    /** Magnified start of the first slot. */
    start: number;
    /** Magnified end of the last slot. */
    end: number;
}

export function clamp(value: number, min: number, max: number): number {
    if (Number.isNaN(value))
        return min;
    return Math.min(max, Math.max(min, value));
}

/** The bump profile f(x) = cos²(πx/2) for |x| < 1, else 0. */
export function bump(x: number): number {
    if (x <= -1 || x >= 1)
        return 0;
    const c = Math.cos((Math.PI * x) / 2);
    return c * c;
}

/** F(x) = ∫₀ˣ f, clamped to ±1/2 outside [-1, 1]. */
export function bumpIntegral(x: number): number {
    if (x >= 1)
        return 0.5;
    if (x <= -1)
        return -0.5;
    return x / 2 + Math.sin(Math.PI * x) / (2 * Math.PI);
}

/** Influence radius in px. */
export function radiusOf(opts: MagnifyOptions): number {
    return Math.max(0, opts.spread) * Math.max(0, opts.iconSize);
}

/**
 * Strength k, normalised so an icon centred under the pointer is drawn at
 * exactly `maxScale` when `amount` is 1.
 */
export function strengthOf(opts: MagnifyOptions): number {
    const R = radiusOf(opts);
    if (opts.maxScale <= 1 || opts.amount <= 0 || opts.iconSize <= 0 || R <= 0)
        return 0;
    const half = opts.iconSize / (2 * R);
    const denom = R * 2 * bumpIntegral(half);
    if (denom <= 0)
        return 0;
    const k = ((opts.maxScale - 1) * opts.iconSize) / denom;
    return k * clamp(opts.amount, 0, 1);
}

export function warp(t: number, pointer: number, strength: number, radius: number): number {
    if (strength <= 0 || radius <= 0)
        return t;
    return t + strength * radius * bumpIntegral((t - pointer) / radius);
}

/**
 * Largest total growth of the dock length for the given options
 * (pointer in the middle of a long dock). Each side grows at most half.
 */
export function maxGrowth(opts: MagnifyOptions): number {
    return strengthOf({...opts, amount: 1}) * radiusOf(opts);
}

/**
 * Place rest slots under magnification. `pointer` is the axis coordinate
 * of the pointer in the same space as the slots, or null when the pointer
 * is not over the dock (identity placement).
 */
export function placeSlots(slots: readonly RestSlot[], pointer: number | null,
    opts: MagnifyOptions): Placement {
    const k = pointer === null ? 0 : strengthOf(opts);
    const R = radiusOf(opts);
    const p = pointer ?? 0;

    const placed: PlacedSlot[] = slots.map(slot => {
        const a = warp(slot.start, p, k, R);
        const b = warp(slot.start + slot.size, p, k, R);
        const center = (a + b) / 2;
        if (!slot.scalable || slot.size <= 0)
            return {center, size: slot.size, scale: 1};
        const size = b - a;
        return {center, size, scale: size / slot.size};
    });

    if (slots.length === 0)
        return {slots: placed, start: 0, end: 0};

    const first = slots[0];
    const last = slots[slots.length - 1];
    return {
        slots: placed,
        start: warp(first.start, p, k, R),
        end: warp(last.start + last.size, p, k, R),
    };
}

/**
 * Exponential smoothing step: moves `current` towards `target` with time
 * constant `tau` (ms) over `dt` (ms). Snaps when close enough.
 */
export function approach(current: number, target: number, dt: number, tau: number,
    epsilon = 0.001): number {
    if (tau <= 0)
        return target;
    if (!(dt > 0) || !Number.isFinite(dt))
        return current;
    const next = current + (target - current) * (1 - Math.exp(-dt / tau));
    return Math.abs(target - next) < epsilon ? target : next;
}
