// @vitest-environment jsdom
/**
 * Leaderboard profile pictures (2026-12-07). Everyone on a server's board is a co-member, so their picture shows the same way it does in
 * the member list, friend or not; with no picture (or while it loads) the row shows their initials.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FriendshipContext } from '../../../contexts/FriendshipContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const get = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: vi.fn(), put: vi.fn(), delete: vi.fn(), isCancel: () => false } }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push: vi.fn() }) }));
/** An id starting "img-" has decrypted; "slow-" is still loading. */
vi.mock('../../../hooks/useEncryptedAvatar', () => ({
    useEncryptedAvatar: (id: string | null | undefined) => (id?.startsWith('img-') ? `data:image/png;base64,${btoa(id)}` : null),
    avatarUrlMime: () => 'image/png',
    evictAvatar: () => {},
}));

const { MemberActivityCard } = await import('./MemberActivityCard');
const { ActivityPanel } = await import('./ActivityPanel');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const MEMBERS = [
    { user_id: 'me', username: 'Dawson', nickname: null, avatar_url: 'img-me' },
    { user_id: 'u1', username: 'mira stone', nickname: null, avatar_url: 'img-mira' },
    { user_id: 'u2', username: 'jun', nickname: 'Jun Kay', avatar_url: 'img-jun' },
    { user_id: 'u3', username: 'sana', nickname: null, avatar_url: 'img-sana' },
    { user_id: 'u4', username: 'quiet fox', nickname: null, avatar_url: null },
    { user_id: 'u5', username: 'pixel', nickname: null, avatar_url: 'slow-pixel' },
];
const entries = MEMBERS.map((m, i) => ({ user_id: m.user_id, counted_messages: 600 - i * 50, voice_seconds: 3600 * (i + 1), active_days: 10 }));

let membersFail = 0;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    membersFail = 0;
    get.mockReset();
    get.mockImplementation(async (url: string) => {
        if (/\/activity\/me$/.test(url)) return { data: { counted_messages: 600, voice_seconds: 3600, active_days: 10, opted_out: false, counting: true, pending_migration: false } };
        if (/\/activity\/levels$/.test(url)) return { data: { counting: true, levels: [] } };
        if (/\/leaderboard$/.test(url)) return { data: { entries } };
        if (/\/members$/.test(url)) { if (membersFail > 0) { membersFail--; throw new Error('429'); } return { data: MEMBERS }; }
        if (/\/automations$/.test(url)) return { data: { pending_migration: false, automations: [], limits: { automations: 50, schedules: 20 }, used: { total: 0, schedules: 0 } } };
        if (/\/automation-settings$/.test(url)) return { data: { pending_migration: false, activity: { enabled: true, leaderboard: true, excluded_channel_ids: [], tz: 'UTC', tz_chosen: true } } };
        return { data: [] };
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const settle = async (n = 20) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
/** Only myself: nobody else on the board is a friend. */
const noFriends = (el: React.ReactElement) => React.createElement(FriendshipContext.Provider, { value: (id) => id === 'me' }, el);
async function mountCard() {
    await act(async () => { root.render(noFriends(React.createElement(MemberActivityCard, { server: { server_id: SID, name: 'G' }, token: 'tok', userId: 'me' }))); });
    await settle();
}
const rowFor = (name: string) => qa('[data-testid=mca-b-row]').find(r => r.textContent?.includes(name))!;
const pic = (name: string) => rowFor(name).querySelector('.lbp-av img');
const letters = (name: string) => rowFor(name).querySelector('.lbp-av')?.textContent;
const pick = async (by: string) => { await act(async () => { document.querySelector<HTMLElement>(`[data-testid=mca-by-${by}]`)!.click(); }); await settle(); };

describe('leaderboard profile pictures', () => {
    it.each(['messages', 'voice', 'days'])('%s: co-members who are not friends show their picture, podium and rows', async (by) => {
        await mountCard();
        if (by !== 'messages') await pick(by);
        for (const name of ['mira stone', 'Jun Kay', 'sana', 'Dawson']) expect(pic(name), name).not.toBeNull();
    });

    it('shows initials for a member with no picture and while one is still loading', async () => {
        await mountCard();
        expect(pic('quiet fox')).toBeNull();
        expect(letters('quiet fox')).toBe('QF');
        expect(pic('pixel')).toBeNull();
        expect(letters('pixel')).toBe('PI');
    });

    it('reads the member list again if it failed the first time', async () => {
        membersFail = 1;
        await mountCard();
        expect(qa('[data-testid=mca-b-row] .lbp-av img')).toHaveLength(0);
        await pick('voice');
        expect(pic('mira stone')).not.toBeNull();
    });

    it('the owner preview in settings shows them too', async () => {
        await act(async () => { root.render(noFriends(React.createElement(ActivityPanel, { server: { server_id: SID, name: 'G' }, token: 'tok', roles: [], channels: [], view: { enabled: true, leaderboard: true, excluded_channel_ids: [], tz: 'UTC', tz_chosen: true }, canEdit: true, onChanged: () => {} } as never))); });
        await settle();
        const preview = document.querySelector('[data-testid=mca-board-preview]')!;
        expect(preview.querySelectorAll('li img')).toHaveLength(3);
    });
});
