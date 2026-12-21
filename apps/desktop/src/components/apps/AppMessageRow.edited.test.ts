// @vitest-environment jsdom
/**
 * A bot edits its own post: the row is the same DOM row with the new text, carries the same "(edited)" marker a member's
 * edit uses (plus the edit time on hover), keeps its reaction chips, and says so when the newest edit could not be checked.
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
    appsAccess: () => null,
    appsVersion: () => 1,
    subscribeApps: () => () => undefined,
}));
vi.mock('./appActions', () => ({ chooseOptions: vi.fn(), pressButton: vi.fn(), failureText: () => '' }));
vi.mock('../server/webhooks/WebhookAvatar', () => ({ WebhookAvatar: () => null }));
import { AppMessageRow } from './AppMessageRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const raw = (editedAt: string | null) => ({
    message_id: UUID(50), channel_id: UUID(2), server_id: UUID(3), created_at: '2026-12-14T10:00:00.000Z', sealed_post: {}, declared: {},
    app: { id: UUID(1), name: 'Uptime', avatar: null, verified: false, bot_user_id: UUID(4) },
    webhook_id: null, webhook: null, interaction_id: null, invoker_user_id: null, edited_at: editedAt, deleted: false, franking_commitment_b64: null, edit_of: editedAt ? UUID(50) : null,
});
const body = (content: string) => ({ content, embeds: [], components: [], images: [], files: [], cardStyle: null, authorName: null, dropped: 0 });

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    views.clear();
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const draw = (props: Partial<React.ComponentProps<typeof AppMessageRow>> = {}) => act(() => {
    root.render(React.createElement(AppMessageRow, { channelId: UUID(2), rowId: UUID(50), serverId: UUID(3), cardCtx: {} as never, timeLabel: (ms) => `T${new Date(ms).getUTCSeconds()}`, ...props }));
});

describe('AppMessageRow after a bot edit', () => {
    it('is the same DOM row, new text, with the member-style (edited) marker and the edit time on hover', () => {
        views.set(UUID(50), { raw: raw(null), state: 'ok', body: body('Up 99.1%'), error: null, frankingMismatch: false, iat: 1 });
        draw();
        const before = host.querySelector('[data-app-row]');
        expect(host.querySelector('.cl-chrome-text')).toBeNull();
        views.set(UUID(50), { raw: raw('2026-12-14T10:00:30.000Z'), state: 'ok', body: body('Up 99.2%'), error: null, frankingMismatch: false, iat: 2 });
        draw();
        expect(host.querySelector('[data-app-row]')).toBe(before); // updated in place, not remounted
        expect(host.textContent).toContain('Up 99.2%');
        expect(host.textContent).not.toContain('Up 99.1%');
        const mark = host.querySelector('.cl-chrome-text') as HTMLElement; // the very element a member's edit uses
        expect(mark.getAttribute('data-chrome-text')).toBe('(edited)');
        expect(mark.getAttribute('aria-label')).toBe('edited');
        expect((mark.parentElement as HTMLElement).title).toBe('Edited T30');
        expect(host.querySelectorAll('[data-app-row]')).toHaveLength(1);
    });

    it('keeps the reaction chips on the edited post', () => {
        views.set(UUID(50), { raw: raw('2026-12-14T10:00:30.000Z'), state: 'ok', body: body('x'), error: null, frankingMismatch: false, iat: 2 });
        draw({ reactions: React.createElement('span', { 'data-chip': '' }, '👍 2') });
        expect(host.querySelector('[data-app-reactions] [data-chip]')?.textContent).toBe('👍 2');
    });

    it('says so when the newest edit could not be checked and the earlier version is still shown', () => {
        views.set(UUID(50), { raw: raw(null), state: 'ok', body: body('Up 99.1%'), error: 'BAD_SIGNATURE', frankingMismatch: false, iat: 1 });
        draw();
        expect(host.textContent).toContain('Up 99.1%');
        expect(host.textContent).toContain('The newest edit could not be checked');
    });
});
