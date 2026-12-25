import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { borrowKeyboard, comeBack, handOver, HANDOVER_WITHIN_MS, keepKeyboard, noteWayIn, onKeyboardBack, _resetWayInForTests } from '../bridge/keyboardHandover';
import { watchActivation } from '../bridge/activationWatch';

const YES = { userActivation: { isActive: true } }, NO = { userActivation: { isActive: false } };
/** Just enough of a document: who has the focus, and whether a dialog is open. */
function page(o: { active?: object | null; dialog?: boolean; focused?: boolean } = {}) {
    const doc = { activeElement: (o.active ?? null) as unknown, hasFocus: () => o.focused !== false, querySelector: () => (o.dialog ? {} : null) };
    const frame = { focus: () => { doc.activeElement = frame; } };
    return { doc: doc as unknown as Document, frame: frame as unknown as HTMLElement, has: () => doc.activeElement === frame };
}

describe('the keyboard goes along to an app the member opened', () => {
    beforeEach(_resetWayInForTests);

    it('hands it over once per press', () => {
        const p = page();
        noteWayIn('a', 1000, YES);
        expect(handOver('a', p.frame, 3000, p.doc)).toBe(true);
        expect(p.has()).toBe(true);
        const q = page();
        expect(handOver('a', q.frame, 3100, q.doc)).toBe(false);
    });
    it('comes back to the app when a window of Cipherline over it is gone, and not when the member moved it', async () => {
        const wait = () => new Promise(r => setTimeout(r, 5));
        const p = page(); const d = p.doc as unknown as { activeElement: unknown; body: unknown };
        d.body = {};
        const inApp = { dataset: { mappFrame: 'a' } };
        const off = onKeyboardBack('a', () => { handOver('a', p.frame, Date.now(), p.doc); });
        d.activeElement = inApp;
        const back = borrowKeyboard(p.doc);
        d.activeElement = d.body; // the window took it and is gone
        back(); await wait();
        expect(p.has()).toBe(true);
        d.activeElement = inApp;
        const again = borrowKeyboard(p.doc);
        d.activeElement = { tagName: 'BUTTON' }; // the member is somewhere else now
        again(); await wait();
        expect(p.has()).toBe(false);
        d.activeElement = d.body; // opened from Cipherline's own page: nothing to give back
        borrowKeyboard(p.doc)(); await wait();
        expect(p.has()).toBe(false);
        off();
    });
    it('never without a press: a view that comes back by itself, another app, a press long ago', () => {
        const p = page();
        noteWayIn('a', 1000, NO);
        expect(handOver('a', p.frame, 1100, p.doc)).toBe(false);
        noteWayIn('b', 1000, YES);
        expect(handOver('a', p.frame, 1100, p.doc)).toBe(false);
        expect(handOver('b', p.frame, 1000 + HANDOVER_WITHIN_MS + 1, p.doc)).toBe(false);
        expect(p.has()).toBe(false);
    });
    it.each([
        ['a message is being written', { active: { tagName: 'TEXTAREA' } }],
        ['a search field is in use', { active: { tagName: 'INPUT', type: 'text' } }],
        ['a dialog is open', { dialog: true }],
        ['the window is in the background', { focused: false }],
    ])('not when %s', (_name, o) => {
        const p = page(o);
        noteWayIn('a', 1000, YES);
        expect(handOver('a', p.frame, 1100, p.doc)).toBe(false);
        expect(p.has()).toBe(false);
    });
});

describe('the keyboard stays with an app that goes on in a fresh frame', () => {
    beforeEach(_resetWayInForTests);
    const appFrame = (id: string) => ({ tagName: 'IFRAME', dataset: { mappFrame: id } });
    it('from its list into a table, when the app had it', () => {
        const p = page({ active: appFrame('a') });
        keepKeyboard('a', 1000, p.doc);
        expect(handOver('a', p.frame, 1500, p.doc)).toBe(true);
    });
    it('not when another app or Cipherline had it', () => {
        for (const active of [appFrame('b'), { tagName: 'BUTTON', dataset: {} }, null]) {
            const p = page({ active });
            keepKeyboard('a', 1000, p.doc);
            expect(handOver('a', p.frame, 1500, p.doc)).toBe(false);
        }
    });
    it('and comes back with the pointer, unless something else took it meanwhile', () => {
        const spot = { tagName: 'DIV' } as unknown as Element;
        expect(comeBack(page().frame, spot, page().doc)).toBe(false);
        const p = page({ active: spot });
        expect(comeBack(p.frame, spot, p.doc)).toBe(true);
        expect(p.has()).toBe(true);
        for (const o of [{ active: { tagName: 'TEXTAREA' } }, { active: spot, dialog: true }, { active: spot, focused: false }]) {
            const q = page(o);
            expect(comeBack(q.frame, spot, q.doc)).toBe(false);
        }
    });
});

describe('a handed-over keyboard is not a click', () => {
    const blur: Array<() => void> = [];
    const w = globalThis as { window?: unknown }; const before = w.window;
    beforeEach(() => { blur.length = 0; w.window = { addEventListener: (_t: string, fn: () => void) => { blur.push(fn); }, removeEventListener: () => undefined }; });
    afterEach(() => { w.window = before; });
    it('unlocks nothing, while a real move into the frame still counts', () => {
        let now = 10_000, handed = -Infinity; const notes: number[] = [];
        const frame = { addEventListener: () => undefined, removeEventListener: () => undefined } as unknown as HTMLElement;
        const stop = watchActivation({ frame, doc: { activeElement: frame as unknown as Element }, note: (t) => notes.push(t), now: () => now, handedOverAt: () => handed });
        handed = now; for (const f of blur) f();
        expect(notes).toEqual([]);
        now += 600; for (const f of blur) f();
        expect(notes).toEqual([10_600]);
        stop();
    });
    it('the press that moved the app to a fresh frame does not count for the new page', async () => {
        // The member pressed Join on the old page: the browser still reports user activation for some seconds, the pointer
        // is over the new frame, and Cipherline gives it the keyboard. None of that is a press on the new page.
        let now = 10_000, handed = -Infinity; const notes: number[] = []; const on: Record<string, () => void> = {};
        const frame = { addEventListener: (t: string, fn: () => void) => { on[t] = fn; }, removeEventListener: () => undefined } as unknown as HTMLElement;
        const doc = { activeElement: null as Element | null };
        const stop = watchActivation({ frame, doc, nav: YES, pollMs: 5, note: (t) => notes.push(t), now: () => now, handedOverAt: () => handed });
        on.mouseenter!();
        handed = now; doc.activeElement = frame as unknown as Element;
        for (const f of blur) f();
        await new Promise((r) => setTimeout(r, 30));
        now += 2_000; await new Promise((r) => setTimeout(r, 30));
        expect(notes).toEqual([]);
        stop();
    });
});
