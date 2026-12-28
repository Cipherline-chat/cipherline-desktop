// @vitest-environment jsdom
/** The bottom of the chat: "is thinking" is always under everything, even private replies that arrived after it. */
import { describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.hoisted(() => {
    if (typeof window !== 'undefined' && !window.matchMedia) {
        (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined });
    }
});
const reply = (id: string, at: number) => ({ id, at, appId: 'a', appName: 'Bench', channelId: 'c', guildId: null, body: null, state: 'failed', expired: false });
const wait = (id: string, status: string, startedAt: number) => ({ id, status, startedAt, appId: 'a', appName: 'Bench', channelId: 'c', error: null });
vi.mock('../../utils/apps/appsClient', () => ({
    appRow: () => null,
    listPending: () => [wait('thinking', 'thinking', 1), wait('failed', 'no_response', 25)],
    listEphemerals: () => [reply('later', 30), reply('earlier', 20)],
    dismissEphemeral: vi.fn(),
    dismissPending: vi.fn(),
    appsUsable: () => true,
    appsAccess: () => null,
    appsVersion: () => 1,
    subscribeApps: () => () => undefined,
}));
vi.mock('./appActions', () => ({ chooseOptions: vi.fn(), pressButton: vi.fn(), failureText: () => 'did not respond' }));
vi.mock('../server/webhooks/WebhookAvatar', () => ({ WebhookAvatar: () => null }));

import { AppChannelTail } from './AppMessageRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('AppChannelTail order', () => {
    it('keeps replies and failures in time order and puts "is thinking" last', () => {
        const host = document.createElement('div');
        const root = createRoot(host);
        act(() => root.render(React.createElement(AppChannelTail, { channelId: 'c' })));
        const rows = [...host.querySelectorAll('[data-eph-id], .app-pending')].map((el) => el.getAttribute('data-eph-id') ?? el.className);
        expect(rows).toEqual(['earlier', 'app-pending app-pending--no_response', 'later', 'app-pending app-pending--thinking']);
        act(() => root.unmount());
    });
});
