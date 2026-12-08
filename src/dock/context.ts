import type St from 'gi://St';

import type {DockPosition} from '../lib/layout.ts';
import type {Config} from '../lib/settingsSpec.ts';
import type {Scope} from '../core/scope.ts';

/**
 * What a dock item may ask of its dock. Items never reach into Dock
 * internals; this keeps items testable and the dependency one-way.
 */
export interface DockContext {
    readonly scope: Scope;
    readonly extensionPath: string;
    readonly config: Config;
    readonly safeMode: boolean;
    readonly position: DockPosition;
    /** Arrow side for popup menus attached to items. */
    readonly menuSide: St.Side;
    /** Resting icon size (logical px). */
    readonly iconSize: number;
    /** Texture size used so magnified icons stay sharp. */
    readonly renderSize: number;
    readonly animationsEnabled: boolean;

    /** Open the extension's preferences window (leaves the overview). */
    openPreferences(): void;
    /** Collapse magnification before a menu computes its position. */
    prepareMenu(): void;
    menuStateChanged(open: boolean): void;
    itemDragBegin(key: string): void;
    itemDragEnd(key: string): void;
    /** Drag was dropped outside any target. Returns true if the item was unpinned. */
    itemDragCancelled(key: string): boolean;
}
