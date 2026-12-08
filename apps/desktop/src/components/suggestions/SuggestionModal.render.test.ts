// @vitest-environment jsdom
/**
 * "Make a suggestion" rendered for real: validation before sending, the body
 * that is sent (typed fields + version + platform only), the contact-me copy,
 * the thank-you screen, error copy, and the draft surviving a close.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SuggestionBody, SuggestionResult } from '../../utils/suggestions';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const { SuggestionModal } = await import('./SuggestionModal');
const { resetSuggestionDraft } = await import('./suggestionDraft');
const { APP_VERSION } = await import('../../constants');
const h = React.createElement as (...a: any[]) => React.ReactElement;
let host: HTMLDivElement; let root: Root;

beforeEach(() => { resetSuggestionDraft(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const q = <T extends Element>(sel: string) => document.body.querySelector<T>(sel);
const byText = (text: string) => Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.includes(text));
function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

function mount(send: (b: SuggestionBody, t: string) => Promise<SuggestionResult>, token: string | null = 'tok', onClose = vi.fn()) {
    act(() => root.render(h(SuggestionModal, { token, username: 'dawson', onClose, send })));
    return onClose;
}

describe('SuggestionModal', () => {
    it('asks for a kind and a title before sending anything', async () => {
        const send = vi.fn(async () => ({ ok: true as const, id: 'x' }));
        mount(send);
        await act(async () => { byText('Send suggestion')!.click(); });
        expect(send).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('Pick the kind of idea.');
        expect(document.body.textContent).toContain('at least 3 characters');
    });

    it('sends only the typed fields plus version and platform, then thanks the user', async () => {
        const send = vi.fn(async (_b: SuggestionBody, _t: string) => ({ ok: true as const, id: 'x' }));
        mount(send);
        act(() => byText('Improvement')!.click());
        act(() => type(q<HTMLInputElement>('#sg-title')!, '  Per-channel volume  '));
        act(() => type(q<HTMLTextAreaElement>('#sg-details')!, 'Remember it per channel.'));
        expect(document.body.textContent).toContain('without your name or username');
        act(() => (q<HTMLButtonElement>('.sg-contact button[role="checkbox"]')!).click());
        expect(document.body.textContent).toContain('@dawson');
        expect(document.body.textContent).toContain(`Cipherline ${APP_VERSION} on Web`);
        await act(async () => { byText('Send suggestion')!.click(); });
        await flush();
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0]).toEqual([{
            category: 'improvement', title: 'Per-channel volume', details: 'Remember it per channel.',
            contact_ok: true, app_version: APP_VERSION, platform: 'web',
        }, 'tok']);
        expect(document.body.textContent).toContain('Thanks, we got it');
        expect(document.body.textContent).toContain('we may get in touch');
    });

    it('shows the failure copy and keeps the text', async () => {
        const send = vi.fn(async () => ({ ok: false as const, reason: 'rate_limited' as const, message: 'Too many today.' }));
        mount(send);
        act(() => byText('New feature')!.click());
        act(() => type(q<HTMLInputElement>('#sg-title')!, 'Polls'));
        await act(async () => { byText('Send suggestion')!.click(); });
        await flush();
        expect(q('[role="alert"]')!.textContent).toContain('Too many today.');
        expect(q<HTMLInputElement>('#sg-title')!.value).toBe('Polls');
    });

    it('keeps the draft in memory when closed and reopened', async () => {
        mount(vi.fn());
        act(() => byText('Look and feel')!.click());
        act(() => type(q<HTMLInputElement>('#sg-title')!, 'Compact members'));
        act(() => root.unmount());
        root = createRoot(host);
        mount(vi.fn());
        expect(q<HTMLInputElement>('#sg-title')!.value).toBe('Compact members');
        expect(byText('Look and feel')!.getAttribute('aria-checked')).toBe('true');
    });

    it('arrow keys move the idea selection', () => {
        mount(vi.fn());
        const first = byText('New feature')!;
        act(() => first.focus());
        act(() => { first.parentElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
        expect(byText('Improvement')!.getAttribute('aria-checked')).toBe('true');
    });
});
