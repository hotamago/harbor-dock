/**
 * Pure dock geometry: rest slots, icon-size fitting and the rectangles the
 * runtime needs (root strip, struts, hit areas, pressure barrier).
 *
 * Coordinates: "axis" runs along the dock (x for a bottom dock, y for a
 * side dock). "cross" is the distance from the screen edge the dock is
 * attached to, growing towards the screen centre.
 *
 * No GJS imports: unit-tested under Node.
 */

import {clamp, maxGrowth, type RestSlot} from './magnification.ts';

export type DockPosition = 'bottom' | 'left' | 'right';

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export function isHorizontal(position: DockPosition): boolean {
    return position === 'bottom';
}

export function rectsOverlap(a: Rect, b: Rect): boolean {
    return a.x < b.x + b.width && b.x < a.x + a.width &&
        a.y < b.y + b.height && b.y < a.y + a.height;
}

export function containsPoint(r: Rect, x: number, y: number): boolean {
    return x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
}

/** Visual metrics derived from the icon size; one place to tune proportions. */
export interface DockMetrics {
    iconSize: number;
    spacing: number;
    /** Padding between the background edge and the first/last icon (axis). */
    padAxis: number;
    /** Padding between the background edge and the icons (cross). */
    padCross: number;
    /** Background thickness (cross). */
    thickness: number;
    /** Gap between the screen edge and the background. */
    margin: number;
    /** Axis size of a separator slot (line plus breathing room). */
    separatorSize: number;
    /** Extra cross space above the background for magnified/bouncing icons. */
    headroom: number;
    /** Height of the launch/attention bounce (cross). */
    bounceHeight: number;
}

export interface MetricsInput {
    iconSize: number;
    spacing: number;
    margin: number;
    maxScale: number;
}

export function computeMetrics(input: MetricsInput): DockMetrics {
    const iconSize = Math.round(input.iconSize);
    const padCross = Math.max(4, Math.round(iconSize * 0.14));
    const padAxis = Math.max(6, Math.round(iconSize * 0.18));
    const thickness = iconSize + padCross * 2;
    const bounceHeight = Math.round(iconSize * 0.55);
    const magnified = iconSize * (Math.max(1, input.maxScale) - 1);
    const headroom = Math.ceil(Math.max(magnified, 0) + bounceHeight + 8);
    return {
        iconSize,
        spacing: Math.max(0, Math.round(input.spacing)),
        padAxis,
        padCross,
        thickness,
        margin: Math.max(0, Math.round(input.margin)),
        separatorSize: Math.max(8, Math.round(iconSize * 0.3)),
        headroom,
        bounceHeight,
    };
}

export type SlotKind = 'icon' | 'separator' | 'gap';

export interface SlotSpec {
    kind: SlotKind;
    /** 0..1 presence (appear/disappear animation); scales the rest size. */
    presence: number;
}

/**
 * Lay out rest slots along the axis, starting at 0. The spacing in front
 * of a slot is scaled by its presence (and suppressed while nothing is
 * visible before it) so a collapsing slot also collapses its spacing.
 */
export function restSlots(specs: readonly SlotSpec[], m: DockMetrics): {slots: RestSlot[]; length: number} {
    const slots: RestSlot[] = [];
    let cursor = 0;
    let before = 0; // accumulated presence of earlier slots
    for (const spec of specs) {
        const presence = clamp(spec.presence, 0, 1);
        const base = spec.kind === 'separator' ? m.separatorSize : m.iconSize;
        cursor += m.spacing * presence * Math.min(1, before);
        const size = base * presence;
        slots.push({start: cursor, size, scalable: spec.kind === 'icon'});
        cursor += size;
        before += presence;
    }
    return {slots, length: cursor};
}

export interface FitInput {
    requested: number;
    iconCount: number;
    separatorCount: number;
    /** Usable axis length on the monitor (px). */
    available: number;
    spacing: number;
    margin: number;
    maxScale: number;
    spread: number;
    minSize?: number;
}

/** Total axis length a dock needs, including magnification growth. */
export function requiredLength(size: number, input: FitInput): number {
    const m = computeMetrics({iconSize: size, spacing: input.spacing, margin: input.margin,
        maxScale: input.maxScale});
    const n = input.iconCount + input.separatorCount;
    const rest = input.iconCount * size + input.separatorCount * m.separatorSize +
        Math.max(0, n - 1) * m.spacing + 2 * m.padAxis;
    const growth = maxGrowth({iconSize: size, maxScale: input.maxScale, spread: input.spread,
        amount: 1});
    return rest + growth;
}

/** Largest icon size <= requested such that the dock fits on screen. */
export function fitIconSize(input: FitInput): number {
    const min = Math.max(8, Math.round(input.minSize ?? 16));
    const requested = Math.max(min, Math.round(input.requested));
    for (let size = requested; size > min; size--) {
        if (requiredLength(size, input) <= input.available)
            return size;
    }
    return min;
}

/**
 * Part of the monitor a dock may span. Side docks skip `topInset` (the top
 * bar on the primary monitor) so a long dock never slides under the panel;
 * a bottom dock spans the full width.
 */
export function dockStrip(position: DockPosition, monitor: Rect, topInset: number): Rect {
    const inset = Number.isFinite(topInset) ? Math.min(Math.max(0, Math.round(topInset)), monitor.height) : 0;
    if (isHorizontal(position) || inset === 0)
        return {...monitor};
    return {x: monitor.x, y: monitor.y + inset, width: monitor.width, height: monitor.height - inset};
}

/** Root strip: the full-length band along the edge holding the dock. */
export function rootRect(position: DockPosition, monitor: Rect, m: DockMetrics): Rect {
    const depth = m.margin + m.thickness + m.headroom;
    switch (position) {
    case 'left':
        return {x: monitor.x, y: monitor.y, width: depth, height: monitor.height};
    case 'right':
        return {x: monitor.x + monitor.width - depth, y: monitor.y, width: depth, height: monitor.height};
    default:
        return {x: monitor.x, y: monitor.y + monitor.height - depth, width: monitor.width, height: depth};
    }
}

/**
 * Convert an (axis, cross) box to a rect local to the root strip.
 * `cross` is measured from the screen edge.
 */
export function localRect(position: DockPosition, root: Rect, axisStart: number, axisSize: number,
    crossStart: number, crossSize: number): Rect {
    switch (position) {
    case 'left':
        return {x: crossStart, y: axisStart, width: crossSize, height: axisSize};
    case 'right':
        return {x: root.width - crossStart - crossSize, y: axisStart, width: crossSize, height: axisSize};
    default:
        return {x: axisStart, y: root.height - crossStart - crossSize, width: axisSize, height: crossSize};
    }
}

/** Rect (monitor coordinates) reserved as a strut when the dock never hides. */
export function strutRect(position: DockPosition, monitor: Rect, m: DockMetrics): Rect {
    const depth = m.margin + m.thickness;
    switch (position) {
    case 'left':
        return {x: monitor.x, y: monitor.y, width: depth, height: monitor.height};
    case 'right':
        return {x: monitor.x + monitor.width - depth, y: monitor.y, width: depth, height: monitor.height};
    default:
        return {x: monitor.x, y: monitor.y + monitor.height - depth, width: monitor.width, height: depth};
    }
}

/** Translation (along the outward normal) that moves the dock fully off-screen. */
export function hiddenOffset(position: DockPosition, m: DockMetrics): {x: number; y: number} {
    const d = m.margin + m.thickness + 4;
    switch (position) {
    case 'left':
        return {x: -d, y: 0};
    case 'right':
        return {x: d, y: 0};
    default:
        return {x: 0, y: d};
    }
}

export type BarrierDirection = 'positive-x' | 'negative-x' | 'negative-y';

export interface BarrierSpec {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    /** Direction in which the pointer may cross (Meta.BarrierDirection). */
    direction: BarrierDirection;
}

/** Pressure barrier along the screen edge, covering the axis span [start, end] (monitor-relative). */
export function barrierSpec(position: DockPosition, monitor: Rect, start: number, end: number): BarrierSpec {
    const a = Math.round(start);
    const b = Math.round(end);
    switch (position) {
    case 'left':
        return {x1: monitor.x, y1: monitor.y + a, x2: monitor.x, y2: monitor.y + b,
            direction: 'positive-x'};
    case 'right': {
        const x = monitor.x + monitor.width;
        return {x1: x, y1: monitor.y + a, x2: x, y2: monitor.y + b, direction: 'negative-x'};
    }
    default: {
        const y = monitor.y + monitor.height;
        return {x1: monitor.x + a, y1: y, x2: monitor.x + b, y2: y, direction: 'negative-y'};
    }
    }
}

// Logical px beyond the resting dock height so GNOME's WindowPreview app icon
// badge and hover caption (~60 px overhang below workspaceBox.y2 minus ~21 px
// built-in ControlsManagerLayout spacing) clear the dock plate.
const OVERVIEW_CHROME_CLEARANCE = 52;
// Logical px above the peak magnified icon height so hovered/magnified dock
// icons stay clear of WindowPreview badges and the bottom of AppDisplay.
const OVERVIEW_MAGNIFY_CLEARANCE = 16;

export interface OverviewReserveInput {
    position: DockPosition;
    /** Whether the dock is on the primary monitor (where GNOME's overview dash lives). */
    onPrimaryMonitor: boolean;
    metrics: DockMetrics;
    /** Effective peak magnification (>= 1; 1 in safe mode or when disabled). */
    maxScale: number;
    /** Stage UI scale factor (St.ThemeContext.scale_factor, >= 1). */
    scaleFactor: number;
}

/**
 * Height to reserve via GNOME's hidden overview dash so window previews and
 * the app grid stay clear of a bottom dock on the primary monitor.
 */
export function overviewReserve(input: OverviewReserveInput): number {
    if (input.position !== 'bottom' || !input.onPrimaryMonitor)
        return 0;
    const sf = Number.isFinite(input.scaleFactor) && input.scaleFactor > 0 ? input.scaleFactor : 1;
    const m = input.metrics;
    const restHeight = m.margin + m.thickness;
    const peakHeight = Math.max(restHeight, m.margin + m.padCross + Math.ceil(m.iconSize * Math.max(1, input.maxScale)));
    return Math.round(Math.max(
        restHeight + OVERVIEW_CHROME_CLEARANCE * sf,
        peakHeight + OVERVIEW_MAGNIFY_CLEARANCE * sf,
    ));
}
