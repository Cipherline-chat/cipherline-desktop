/**
 * What the main process saw the member do (contract §4.6). Pure: register.ts feeds it Chromium's input events, and the
 * Next shell has the same rule in apps/desktop-host/src/miniapps/keys.rs.
 */

/** Chromium switch (`enable-blink-features`) that lets a frame be refused `focus()`; the frame asks for the refusal. */
export const APP_BLINK_FEATURE = 'BlockingFocusWithoutUserActivation';

export interface KeyDown { key: string; isAutoRepeat?: boolean; control?: boolean; alt?: boolean; meta?: boolean }

/** Keys that move about without writing anything: they neither start nor end a walk with Tab. */
const MOVES = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Escape']);
/** Keys that are only ever held for another key. */
const HELD = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'NumLock']);

/**
 * When Enter or Space is the member's press on an app. The host cannot see whether an app's focused thing is a field or a
 * button, so it goes by how the member got there: after Tab, with nothing typed since. Space while writing never counts.
 */
export class KeyGate {
    private tabbed = false;

    /** Any mouse button: a press is its own signal, and it may have put the caret in a field. */
    mouse(): void { this.tabbed = false; }

    /** A key went down; `inApp`: an app's frame has the keyboard. True: it is the member's press there. */
    down(k: KeyDown, inApp: boolean): boolean {
        if (HELD.has(k.key)) return false;
        if (k.control || k.alt || k.meta) { this.tabbed = false; return false; }
        if (k.key === 'Tab') { this.tabbed = true; return false; }
        if (MOVES.has(k.key)) return false;
        if ((k.key === 'Enter' || k.key === ' ') && inApp) return this.tabbed && !k.isAutoRepeat;
        this.tabbed = false; // writing, or Enter/Space used somewhere else in Cipherline
        return false;
    }
}

/**
 * Where a press landed, in window DIPs. A press inside a frame reports the frame's own coordinates, so they are worked out
 * from the screen ones; a synthetic event has none and is already in window coordinates.
 */
export function pressPoint(m: { x?: number; y?: number; globalX?: number; globalY?: number }, content: { x: number; y: number } | null): { x: number; y: number } | null {
    if (content && typeof m.globalX === 'number' && typeof m.globalY === 'number' && (m.globalX !== 0 || m.globalY !== 0)) {
        return { x: m.globalX - content.x, y: m.globalY - content.y };
    }
    return typeof m.x === 'number' && typeof m.y === 'number' ? { x: m.x, y: m.y } : null;
}
