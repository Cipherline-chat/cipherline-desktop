// A game invite sent into a DM or group chat (owner 2026-12-20): the card names its server. A member of that server
// gets Join; anyone else gets the sender's invite when there is one, or is told they are not part of the server,
// with nothing to press.
// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { MiniappCardView } from '../cards/MiniappCardView';
import { miniappCardProblem, parseMiniappCard } from '../cards/cardModel';
import { registerMentionsLinks } from '../mentions/host';

vi.hoisted(() => {
    // the theme code reads matchMedia as it loads
    window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});

const CARD = {
    type: 'miniapp_card', install_id: 'inst1', app_id: 'cl.boardnight', session_id: 'sess1',
    title: 'Join my game in Table Flip', body: '', button: { label: 'Join', payload: '{}' }, server_id: 'srv1',
};
const links = (member: boolean) => ({
    channels: () => [], openChannel: () => true, openProfile: () => undefined,
    findApp: (id: string) => (member && id === 'inst1' ? { serverId: 'srv1', serverName: 'Test Club', channelId: 'app', appId: 'cl.boardnight', name: 'Table Flip' } : null),
});

describe('app card fields for DMs', () => {
    it('keeps a server id and an invite code, and refuses ones that are not ids', () => {
        expect(parseMiniappCard({ ...CARD, invite: 'abc123' })).toMatchObject({ server_id: 'srv1', invite: 'abc123' });
        expect(miniappCardProblem({ ...CARD, server_id: 'a b' })).toMatch(/server_id/);
        expect(miniappCardProblem({ ...CARD, invite: 'https://x' })).toMatch(/invite/);
    });
});

describe('a card in a DM', () => {
    let el: HTMLElement; let root: Root;
    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
    });
    afterEach(() => { act(() => root.unmount()); el.remove(); registerMentionsLinks(null); });

    it('lets a member of the server join, and names the server', () => {
        registerMentionsLinks(links(true));
        act(() => root.render(h(MiniappCardView, { content: CARD, serverId: null })));
        const btn = el.querySelector<HTMLButtonElement>('.inv-btn button')!;
        expect(btn.disabled).toBe(false);
        expect(el.textContent).toContain('Test Club');
    });
    it('shows someone outside the server the invite when the sender could make one', () => {
        registerMentionsLinks(links(false));
        act(() => root.render(h(MiniappCardView, { content: { ...CARD, invite: 'abc123' }, serverId: null, renderInvite: (c: string) => h('i', { 'data-invite': c }) })));
        expect(el.querySelector('.inv-btn button')).toBeNull();
        expect(el.querySelector('[data-invite="abc123"]')).not.toBeNull();
    });
    it('tells someone outside the server they are not part of it, with nothing to press, when there is no invite', () => {
        registerMentionsLinks(links(false));
        act(() => root.render(h(MiniappCardView, { content: CARD, serverId: null, renderInvite: (c: string) => h('i', { 'data-invite': c }) })));
        expect(el.querySelector('button')).toBeNull();
        expect(el.textContent).toContain('not part of the server');
    });
    it("goes by the app the server's channel is for, not by the one the card says it is", () => {
        registerMentionsLinks(links(true));
        act(() => root.render(h(MiniappCardView, { content: { ...CARD, app_id: 'cl.verification' }, serverId: 'srv1' })));
        expect(el.querySelector('.mapp-card')!.getAttribute('data-app')).toBe('cl.boardnight');
        expect(el.textContent).toContain('via Table Flip');
    });
    it('in a server channel works as before', () => {
        registerMentionsLinks(links(false));
        const { server_id: _s, ...plain } = CARD; void _s;
        act(() => root.render(h(MiniappCardView, { content: plain, serverId: 'srv1' })));
        expect(el.querySelector<HTMLButtonElement>('.inv-btn button')!.disabled).toBe(false);
    });
});
