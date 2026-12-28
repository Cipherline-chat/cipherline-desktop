// @vitest-environment jsdom
/**
 * Bot reactions on a bot's post (contract 9.5.b): the post shows the reaction chips the chat hands it, a React button,
 * and "Reactions here are shared with <bot>"; a bot's own reaction marker row is never drawn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.hoisted(() => {
    if (typeof window !== 'undefined' && !window.matchMedia) {
        (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined });
    }
});
const views = new Map<string, unknown>();
vi.mock('../../utils/apps/appsClient', () => ({
    appRow: (_c: string, id: string) => views.get(id) ?? null,
    listPending: () => [],
    listEphemerals: () => [],
    dismissEphemeral: vi.fn(),
    dismissPending: vi.fn(),
    appsUsable: () => true,
    appsAccess: () => null, // bot DMs off here (appDmsUsable), so a name click opens the profile card
    appsVersion: () => 1,
    subscribeApps: () => () => undefined,
}));
vi.mock('./appActions', () => ({ chooseOptions: vi.fn(), pressButton: vi.fn(), failureText: () => '' }));
// Webhook avatars (role-icon design) need the session; this test is about reactions, so draw a plain tile.
vi.mock('../server/webhooks/WebhookAvatar', () => ({ WebhookAvatar: () => null }));

import { AppMessageRow } from './AppMessageRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const raw = (id: number, app = true) => ({
    message_id: UUID(id), channel_id: UUID(2), server_id: UUID(3), created_at: '2026-12-11T10:00:00.000Z', sealed_post: {}, declared: {},
    app: app ? { id: UUID(1), name: 'Pollster', avatar: null, verified: false, bot_user_id: UUID(4) } : null,
    webhook_id: app ? null : UUID(30), webhook: app ? null : { id: UUID(30), name: 'Feed', avatar: null, cl_kind: 'sealed' },
    interaction_id: null, invoker_user_id: null, edited_at: null, deleted: false, franking_commitment_b64: null, edit_of: null,
});
const body = { content: 'Pizza on Friday?', embeds: [], components: [], images: [], files: [], cardStyle: null, authorName: null, dropped: 0 };

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    views.clear();
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const draw = (id: number, props: Partial<React.ComponentProps<typeof AppMessageRow>> = {}) => act(() => {
    root.render(React.createElement(AppMessageRow, { channelId: UUID(2), rowId: UUID(id), serverId: UUID(3), cardCtx: {} as never, timeLabel: () => 'now', ...props }));
});

describe('AppMessageRow reactions', () => {
    it('draws the chips under a bot post, the shared-with note, and a React button that opens the picker', () => {
        views.set(UUID(50), { raw: raw(50), state: 'ok', body, error: null, frankingMismatch: false, iat: 1 });
        const onReact = vi.fn();
        draw(50, { reactions: React.createElement('span', { 'data-chip': '' }, '👍 2'), onReact });
        expect(host.querySelector('[data-app-reactions] [data-chip]')?.textContent).toBe('👍 2');
        expect(host.textContent).toContain('Reactions here are shared with Pollster.');
        expect(host.textContent).not.toMatch(/\bapp\b/i);
        const btn = host.querySelector('button[aria-label="Add reaction"]') as HTMLButtonElement;
        expect(btn.title).toBe('Add reaction (shared with Pollster)');
        act(() => btn.click());
        expect(onReact).toHaveBeenCalledWith(btn);
    });

    it('a webhook post takes reactions but has no "shared with" note (nothing is handed to a webhook)', () => {
        views.set(UUID(51), { raw: raw(51, false), state: 'ok', body, error: null, frankingMismatch: false, iat: 1 });
        draw(51, { reactions: React.createElement('span', { 'data-chip': '' }, '👍 1'), onReact: vi.fn() });
        expect(host.querySelector('[data-chip]')).not.toBeNull();
        expect(host.textContent).not.toContain('shared with');
    });

    it('no reactions: no chips row and no note; no React button when the member may not react', () => {
        views.set(UUID(52), { raw: raw(52), state: 'ok', body, error: null, frankingMismatch: false, iat: 1 });
        draw(52, { reactions: null });
        expect(host.querySelector('[data-app-reactions]')).toBeNull();
        expect(host.textContent).not.toContain('shared with');
        expect(host.querySelector('button[aria-label="Add reaction"]')).toBeNull();
    });

    it('a bot\'s reaction marker row draws nothing at all', () => {
        views.set(UUID(53), { raw: raw(53), state: 'ok', body: null, error: null, frankingMismatch: false, iat: 1, reaction: true });
        draw(53, { reactions: React.createElement('span', null, 'x'), onReact: vi.fn() });
        expect(host.innerHTML).toBe('');
    });
});

describe('AppMessageRow and server word rules', () => {
    it('hides a post a rule catches behind "Show", judging the words the post carries', () => {
        views.set(UUID(60), { raw: raw(60), state: 'ok', body, error: null, frankingMismatch: false, iat: 1 });
        const hiddenByRule = vi.fn(() => ({ reasonText: null }));
        const onShowHidden = vi.fn();
        draw(60, { hiddenByRule, onShowHidden });
        expect(hiddenByRule).toHaveBeenCalledWith(expect.objectContaining({ botUserId: UUID(4), text: 'Pizza on Friday?' }));
        expect(host.textContent).not.toContain('Pizza on Friday?');
        act(() => { [...host.querySelectorAll('button')].find((b) => /show/i.test(b.textContent ?? ''))!.click(); });
        expect(onShowHidden).toHaveBeenCalled();
    });
});
