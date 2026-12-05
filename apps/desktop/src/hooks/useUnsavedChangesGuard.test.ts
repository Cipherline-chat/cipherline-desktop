// @vitest-environment jsdom
/**
 * The shared unsaved-changes guard (owner 2026-11-28: "if you have any unsaved work clicking out of settings or pressing the X will prompt
 * before closing"). A shell wired exactly like Settings / Server Settings (the X button, the veil click, Escape through useEscape, tab
 * switches) over panes that report through the context. Pins: dirty -> every way out is intercepted; clean -> closes at once; Discard
 * closes; Keep editing stays with the edits intact; Save is offered only for one saveable source and a failed save keeps you editing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act, useCallback, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const { UnsavedChangesContext, useUnsavedChangesGuard, useUnsavedReport } = await import('./useUnsavedChangesGuard');
const { useEscape } = await import('./useEscape');

let root: Root; let host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });
const wait = async (ms = 60) => { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); };
const btn = (re: RegExp) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => re.test(b.textContent?.trim() ?? ''));
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await wait(30); };
const prompt = () => [...document.querySelectorAll('[role="dialog"]')].find(d => /You have unsaved changes/.test(d.textContent ?? '')) ?? null;

/** A pane with a text draft, reporting through the context like the real panes do. */
const Pane: React.FC<{ id: string; save?: () => Promise<boolean> }> = ({ id, save }) => {
    const [text, setText] = useState('');
    useUnsavedReport(text !== '', { label: `Pane ${id}`, save });
    return React.createElement('input', { 'aria-label': `field ${id}`, value: text, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setText(e.target.value) });
};

/** The real shells' wiring, minus their chrome. */
const Shell: React.FC<{ onClose: () => void; save?: () => Promise<boolean>; two?: boolean }> = ({ onClose, save, two }) => {
    const unsaved = useUnsavedChangesGuard('Your server changes');
    const [tab, setTab] = useState<'a' | 'b'>('a');
    const requestClose = useCallback(() => unsaved.guard(onClose), [unsaved, onClose]);
    useEscape(requestClose);
    return React.createElement('div', { 'data-testid': 'veil', onClick: (e: React.MouseEvent) => { if (e.target === e.currentTarget) requestClose(); } },
        React.createElement(UnsavedChangesContext.Provider, { value: unsaved.context },
            React.createElement('div', { 'data-testid': 'card' },
                React.createElement('button', { type: 'button', onClick: requestClose }, 'X'),
                React.createElement('button', { type: 'button', onClick: () => unsaved.guard(() => setTab(tab === 'a' ? 'b' : 'a')) }, 'Other tab'),
                tab === 'a' ? React.createElement(Pane, { id: 'a', save }) : React.createElement('p', null, 'tab b'),
                two && tab === 'a' ? React.createElement(Pane, { id: 'a2', save }) : null,
            )),
        unsaved.dialog);
};

const type = async (label: string, value: string) => {
    const el = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
    await wait(10);
};
const mount = async (props: { save?: () => Promise<boolean>; two?: boolean } = {}) => {
    const onClose = vi.fn();
    await act(async () => { root.render(React.createElement(Shell, { onClose, ...props })); });
    return onClose;
};
const ways: Array<[string, () => Promise<void>]> = [
    ['the X', async () => click(btn(/^X$/))],
    ['Escape', async () => { await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); await wait(30); }],
    ['a click on the veil', async () => click(document.querySelector('[data-testid="veil"]'))],
];

describe('clean: every way out closes at once, no prompt', () => {
    it.each(ways)('%s', async (_n, leave) => {
        const onClose = await mount();
        await leave();
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(prompt()).toBeNull();
    });
});

describe('dirty: every way out is intercepted', () => {
    it.each(ways)('%s asks first; Keep editing stays with the edits intact', async (_n, leave) => {
        const onClose = await mount();
        await type('field a', 'half a rule');
        await leave();
        await wait(150);
        expect(onClose).not.toHaveBeenCalled();
        expect(prompt()).toBeTruthy();
        expect(prompt()!.textContent).toContain('Pane a');
        expect(document.activeElement).toBe(btn(/^Keep editing$/));
        await click(btn(/^Keep editing$/));
        await wait(300);
        expect(prompt()).toBeNull();
        expect(onClose).not.toHaveBeenCalled();
        expect((document.querySelector('input[aria-label="field a"]') as HTMLInputElement).value).toBe('half a rule');
    });

    it('Discard closes', async () => {
        const onClose = await mount();
        await type('field a', 'x');
        await click(btn(/^X$/));
        await wait(150);
        await click(btn(/^Discard$/));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('switching tabs is guarded the same way, and Discard switches', async () => {
        await mount();
        await type('field a', 'x');
        await click(btn(/^Other tab$/));
        await wait(150);
        expect(document.body.textContent).not.toContain('tab b');
        await click(btn(/^Discard$/));
        expect(document.body.textContent).toContain('tab b');
    });

    it('once the edit is undone (clean again) the X closes without asking', async () => {
        const onClose = await mount();
        await type('field a', 'x');
        await type('field a', '');
        await click(btn(/^X$/));
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

describe('Save from the prompt', () => {
    it('is offered for one saveable source; it saves, then closes', async () => {
        const save = vi.fn(async () => true);
        const onClose = await mount({ save });
        await type('field a', 'x');
        await click(btn(/^X$/));
        await wait(150);
        await click(btn(/^Save$/));
        await wait(30);
        expect(save).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('a failed save keeps the person editing and says so', async () => {
        const onClose = await mount({ save: async () => false });
        await type('field a', 'x');
        await click(btn(/^X$/));
        await wait(150);
        await click(btn(/^Save$/));
        await wait(30);
        expect(onClose).not.toHaveBeenCalled();
        expect(prompt()!.textContent).toMatch(/did not save/);
    });

    it('is NOT offered when two sources are dirty (no single save action)', async () => {
        await mount({ save: async () => true, two: true });
        await type('field a', 'x');
        await type('field a2', 'y');
        await click(btn(/^X$/));
        await wait(150);
        expect(btn(/^Save$/)).toBeFalsy();
        expect(btn(/^Discard$/)).toBeTruthy();
    });
});
