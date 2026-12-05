// @vitest-environment jsdom
/**
 * Live-e2e regression (2026-11-28): choosing "Only these" / "Everywhere except" did nothing. The parent rows store a NORMALISED scope
 * (an empty channel list reads back as Everywhere), so the mode snapped back before any channel could be ticked and the checkbox list
 * never appeared. These tests drive the picker through the same toScopeValue/fromScopeValue round trip the rule rows use.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { RuleScope } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const { ScopePicker } = await import('./ModKit');
const { fromScopeValue, toScopeValue } = await import('../rules/filterMeta');

const CHANNELS = [{ id: 'c1', name: '#general' }, { id: 'c2', name: '#announcements' }];
let root: Root; let host: HTMLDivElement; let scope: RuleScope | undefined;

function Harness() {
    const [s, setS] = React.useState<RuleScope | undefined>(scope);
    return React.createElement(ScopePicker, {
        value: toScopeValue(s), options: CHANNELS, noun: { one: 'channel', many: 'channels' },
        onChange: v => { const n = fromScopeValue(v); scope = n; setS(n); },
    });
}
beforeEach(() => { scope = undefined; host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const open = async () => { await act(async () => { (host.querySelector('button.mk-pill') as HTMLButtonElement).click(); }); };
const option = (label: string) => [...document.querySelectorAll('[role=option]')].find(e => e.textContent?.trim() === label) as HTMLElement;
const boxes = () => [...document.querySelectorAll('[role=menuitemcheckbox]')] as HTMLElement[];

describe('ScopePicker mode selection with an empty channel list', () => {
    it('"Only these" sticks and reveals the channel checkboxes', async () => {
        act(() => root.render(React.createElement(Harness)));
        await open();
        expect(boxes()).toHaveLength(0);
        await act(async () => { option('Only these').click(); });
        expect(option('Only these').getAttribute('aria-selected')).toBe('true');
        expect(boxes().map(b => b.textContent)).toEqual(['#general', '#announcements']);
        expect(scope).toBeUndefined(); // nothing ticked yet: the stored rule is still Everywhere, never "applies to nothing"
    });
    it('ticking a channel under "Only these" stores include + that channel', async () => {
        act(() => root.render(React.createElement(Harness)));
        await open();
        await act(async () => { option('Only these').click(); });
        await act(async () => { boxes()[0].click(); });
        expect(scope).toEqual({ channels: 'include', channel_ids: ['c1'] });
        expect(option('Only these').getAttribute('aria-selected')).toBe('true');
    });
    it('"Everywhere except" works the same way', async () => {
        act(() => root.render(React.createElement(Harness)));
        await open();
        await act(async () => { option('Everywhere except').click(); });
        await act(async () => { boxes()[1].click(); });
        expect(scope).toEqual({ channels: 'exclude', channel_ids: ['c2'] });
    });
    it('switching back to Everywhere clears the scope', async () => {
        act(() => root.render(React.createElement(Harness)));
        await open();
        await act(async () => { option('Only these').click(); });
        await act(async () => { boxes()[0].click(); });
        await act(async () => { option('Everywhere').click(); });
        expect(scope).toEqual({ channels: 'all', channel_ids: [] });
        expect(boxes()).toHaveLength(0);
    });
});
