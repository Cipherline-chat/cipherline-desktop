import { describe, expect, it } from 'vitest';
import { KeyGate, pressPoint, type KeyDown } from './member-input';

/** Keys as the member types them; the last one is the one asked about. `~` marks a key pressed outside the app. */
function last(keys: (string | KeyDown)[], o: { mouseBefore?: number } = {}): boolean {
    const g = new KeyGate();
    let out = false;
    keys.forEach((k, i) => {
        if (o.mouseBefore === i) g.mouse();
        if (typeof k !== 'string') { out = g.down(k, true); return; }
        const outside = k.startsWith('~');
        out = g.down({ key: outside ? k.slice(1) : k }, !outside);
    });
    return out;
}

describe('KeyGate (contract §4.6): when Enter or Space is the member’s press on an app', () => {
    it('counts Enter and Space after Tab, including the Tab that walked in from Cipherline', () => {
        expect(last(['Tab', 'Enter'])).toBe(true);
        expect(last(['Tab', ' '])).toBe(true);
        expect(last(['~Tab', 'Enter'])).toBe(true);
        expect(last(['Tab', ' ', ' '])).toBe(true); // the same button again
        expect(last(['Tab', 'ArrowDown', 'ArrowDown', 'Enter'])).toBe(true); // a menu
        expect(last(['Shift', 'Tab', 'Enter'])).toBe(true);
    });

    it('never counts while writing', () => {
        expect(last([' '])).toBe(false);
        expect(last(['Enter'])).toBe(false);
        expect(last(['Tab', 'h', 'i', ' '])).toBe(false);
        expect(last(['Tab', 'h', 'i', 'Enter'])).toBe(false);
        expect(last(['Tab', 'Backspace', 'Enter'])).toBe(false);
        expect(last(['Tab', 'Process', 'Enter'])).toBe(false); // an input method composing
        expect(last(['Tab', 'x', 'ArrowLeft', ' '])).toBe(false);
    });

    it('a mouse press ends the walk (it may have put the caret in a field)', () => {
        expect(last(['Tab', ' '], { mouseBefore: 1 })).toBe(false);
    });

    it('a held key is one press, and a shortcut is none', () => {
        expect(last(['Tab', { key: 'Enter', isAutoRepeat: true }])).toBe(false);
        expect(last(['Tab', { key: 'Enter', control: true }])).toBe(false);
        expect(last(['Tab', { key: 'v', control: true }, 'Enter'])).toBe(false);
        expect(last([{ key: 'Tab', control: true }, 'Enter'])).toBe(false);
    });

    it('Enter or Space used elsewhere in Cipherline neither counts nor carries over', () => {
        expect(last(['Tab', '~Enter'])).toBe(false);
        expect(last(['Tab', '~Enter', 'Enter'])).toBe(false);
        expect(last(['~a', '~ ', ' '])).toBe(false);
    });
});

describe('pressPoint: where a press landed, in the window', () => {
    it('a press inside a frame is worked out from the screen, since it reports the frame’s own coordinates', () => {
        expect(pressPoint({ x: 100, y: 40, globalX: 115, globalY: 176 }, { x: 5, y: 56 })).toEqual({ x: 110, y: 120 });
    });
    it('a synthetic event has no screen position and is already in window coordinates', () => {
        expect(pressPoint({ x: 7, y: 8, globalX: 0, globalY: 0 }, { x: 5, y: 56 })).toEqual({ x: 7, y: 8 });
        expect(pressPoint({ x: 7, y: 8 }, null)).toEqual({ x: 7, y: 8 });
        expect(pressPoint({}, null)).toBeNull();
    });
});
