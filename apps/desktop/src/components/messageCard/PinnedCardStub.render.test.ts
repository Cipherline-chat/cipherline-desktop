// @vitest-environment jsdom
/**
 * Screen 08, "show the welcome card once": the channel's pinned card is drawn in the strip, and its message in the timeline becomes one
 * quiet line. `usePinnedCard` finds which message is pinned from the same cached list the strip reads; `PinnedCardStub` is that line.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listInfoCards = vi.fn();
vi.mock('../../utils/infoCards', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../utils/infoCards')>()),
    listInfoCards: (...a: unknown[]) => listInfoCards(...a),
}));
const { PinnedCardStub, usePinnedCard } = await import('./PinnedCardStub');

let root: Root; let host: HTMLDivElement;
beforeEach(() => { listInfoCards.mockReset(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); }); };

const Probe: React.FC<{ s: string | null; c: string | null; t: string | null }> = ({ s, c, t }) => {
    const p = usePinnedCard(s, c, t);
    return React.createElement('span', { 'data-testid': 'p' }, p ? `${p.message_id}:${p.position}` : 'none');
};
const probe = () => host.querySelector('[data-testid=p]')!.textContent;

describe('usePinnedCard', () => {
    it('the pinned card of THIS channel, from the server\'s list', async () => {
        listInfoCards.mockResolvedValue({ pending_migration: false, cards: [{ channel_id: 'c1', message_id: 'm1', position: 'top' }, { channel_id: 'c2', message_id: 'm2', position: 'bottom' }] });
        await act(async () => { root.render(React.createElement(Probe, { s: 's1', c: 'c2', t: 'tok' })); });
        await settle();
        expect(listInfoCards).toHaveBeenCalledWith('s1', 'tok');
        expect(probe()).toBe('m2:bottom');
    });

    it('no card pinned here, a failed read, or not a server channel: nothing (the card is drawn in full, as before)', async () => {
        listInfoCards.mockResolvedValue({ pending_migration: false, cards: [{ channel_id: 'c1', message_id: 'm1', position: 'top' }] });
        await act(async () => { root.render(React.createElement(Probe, { s: 's1', c: 'c9', t: 'tok' })); });
        await settle();
        expect(probe()).toBe('none');

        listInfoCards.mockRejectedValue(new Error('offline'));
        await act(async () => { root.render(React.createElement(Probe, { s: 's1', c: 'c1', t: 'tok' })); });
        await settle();
        expect(probe()).toBe('none');

        listInfoCards.mockClear();
        await act(async () => { root.render(React.createElement(Probe, { s: null, c: null, t: 'tok' })); });
        await settle();
        expect(listInfoCards).not.toHaveBeenCalled();
        expect(probe()).toBe('none');
    });

    it('moving to another channel forgets the last one\'s pin at once', async () => {
        listInfoCards.mockResolvedValueOnce({ pending_migration: false, cards: [{ channel_id: 'c1', message_id: 'm1', position: 'top' }] });
        await act(async () => { root.render(React.createElement(Probe, { s: 's1', c: 'c1', t: 'tok' })); });
        await settle();
        expect(probe()).toBe('m1:top');
        listInfoCards.mockReturnValueOnce(new Promise(() => {}));
        await act(async () => { root.render(React.createElement(Probe, { s: 's1', c: 'c2', t: 'tok' })); });
        expect(probe()).toBe('none');
    });
});

describe('PinnedCardStub', () => {
    const content = { card: { title: 'Welcome to Game night', body: 'Hi' }, fallback_text: 'Welcome' };
    it('one line: the card\'s title and where it is pinned', async () => {
        await act(async () => { root.render(React.createElement(PinnedCardStub, { content, position: 'top' })); });
        const el = host.querySelector('[data-testid=pinned-card-stub]')!;
        expect(el.getAttribute('role')).toBe('note');
        expect(el.textContent).toBe('Welcome to Game night is pinned at the top of this channel');
        await act(async () => { root.render(React.createElement(PinnedCardStub, { content, position: 'bottom' })); });
        expect(host.textContent).toContain('is pinned below the messages');
    });
    it('a card that fails the check is never drawn: the stub says "Pinned card"', async () => {
        await act(async () => { root.render(React.createElement(PinnedCardStub, { content: { card: [] }, position: 'top' })); });
        expect(host.textContent).toContain('Pinned card');
    });
});
