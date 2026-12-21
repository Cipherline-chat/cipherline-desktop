import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./appsApi', () => {
    class AppsApiError extends Error {
        code: string;
        status: number | null;
        constructor(code: string, status: number | null) { super(code); this.code = code; this.status = status; }
    }
    return {
        AppsApiError,
        appsApi: {
            access: vi.fn(), devices: vi.fn(), epoch: vi.fn(), publishInbox: vi.fn(), invoke: vi.fn(), autocomplete: vi.fn(),
            ack: vi.fn(), pending: vi.fn(), palette: vi.fn(), webhookKey: vi.fn(),
        },
    };
});

import { appsApi } from './appsApi';
import * as client from './appsClient';

/**
 * A bot edits its own message (an uptime card): the server sends `channel:app_message_update` with the new sealed post.
 * The row must re-open in place, live, with the anti-rollback guard (`previous_iat`), and a bad edit must not blank the
 * card a member is looking at.
 */
const api = appsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const APP = UUID(1);
const CH = UUID(2);
const MSG = UUID(50);
const DEV = { device_id: UUID(9), identity_pub_b64: 'i', prekey_pub_b64: 'p', prekey_sig_b64: 's', cert_b64: 'c', cert_created_at: 1 };
const opened = (content: string, iat: number) => ({
    body: { content }, franking: 'ok' as const, signer: { kind: 'app' as const, id: APP }, iat,
    reconciled: { notify_user_ids: [], notify_role_ids: [], mentions_everyone: false, render_card_style: false, suppress_notifications: false, mismatches: [] },
});
const row = (over: Record<string, unknown> = {}) => ({
    kind: 'app', message_id: MSG, channel_id: CH, server_id: UUID(3), created_at: '2026-12-14T10:00:00.000Z', sealed_post: { epoch: 3 }, declared: {},
    app: { id: APP, name: 'Uptime', avatar: null, verified: false, bot_user_id: UUID(2) }, webhook_id: null, interaction_id: null, invoker_user_id: null,
    edited_at: null, deleted: false, franking_commitment_b64: null, edit_of: null, ...over,
});

function bridge(openPost: ReturnType<typeof vi.fn>): AppsBridge {
    return {
        setEnabled: vi.fn(async () => true), isEnabled: vi.fn(async () => true),
        pinRoot: vi.fn(async () => ({ status: 'same' as const, pinned_root_b64: 'r', fingerprint: 'f', offered_fingerprint: 'f' })),
        certifiedDeviceKeys: vi.fn(), noteAppDevices: vi.fn(async () => undefined), discardPending: vi.fn(async () => undefined),
        verifyInboxKey: vi.fn(async () => true), openPost, stripKeyFragments: vi.fn(),
    } as unknown as AppsBridge;
}

async function start(b: AppsBridge) {
    (window as unknown as { electronAPI: unknown }).electronAPI = { apps: b };
    api.access.mockResolvedValue({ enabled: true, use: true, dm: true, install: true, develop: false, webhook: false });
    await client.startApps({ token: 't', userId: UUID(7), deviceId: UUID(8) });
}

beforeEach(() => {
    client.__resetAppsForTests();
    for (const f of Object.values(api)) f.mockReset?.();
    api.devices.mockResolvedValue({ devices: [DEV], root_pub_b64: 'r', root_key_changed_at: null });
});
afterEach(() => { delete (window as unknown as { electronAPI?: unknown }).electronAPI; });

describe('a bot edits its own message: the live update event', () => {
    it('re-opens the row in place and every subscriber is told (no reload)', async () => {
        const openPost = vi.fn().mockResolvedValueOnce(opened('2 of 3 online', 100)).mockResolvedValueOnce(opened('1 of 3 online', 200));
        await start(bridge(openPost));
        const seen: Array<string | undefined> = [];
        const off = client.subscribeApps(() => seen.push(client.appRow(CH, MSG)?.body?.content as string | undefined));

        client.handleAppRowEvent('channel:app_message', row());
        await vi.waitFor(() => expect(client.appRow(CH, MSG)?.body?.content).toBe('2 of 3 online'));

        client.handleAppRowEvent('channel:app_message_update', row({ edited_at: '2026-12-14T10:05:00.000Z', edit_of: MSG, sealed_post: { epoch: 3, n: 2 } }));
        await vi.waitFor(() => expect(client.appRow(CH, MSG)?.body?.content).toBe('1 of 3 online'));
        off();

        expect(seen).toContain('1 of 3 online');
        expect(client.appRow(CH, MSG)?.raw.edited_at).toBe('2026-12-14T10:05:00.000Z');
        // The edit is opened as an edit of THIS row, and must be newer than what is shown (anti-rollback).
        expect(openPost.mock.calls[1][0]).toMatchObject({ message_id: MSG, edit_of: MSG, previous_iat: 100 });
    });

    it('keeps showing the old card while the edit opens, and if the edit fails verification (a replayed older edit, a bad signature)', async () => {
        const openPost = vi.fn()
            .mockResolvedValueOnce(opened('first', 100))
            .mockRejectedValueOnce(new Error('[BOTP:STALE] edit is not newer than the version it replaces'));
        await start(bridge(openPost));
        client.handleAppRowEvent('channel:app_message', row());
        await vi.waitFor(() => expect(client.appRow(CH, MSG)?.body?.content).toBe('first'));
        client.handleAppRowEvent('channel:app_message_update', row({ edited_at: '2026-12-14T10:05:00.000Z', edit_of: MSG }));
        await vi.waitFor(() => expect(client.appRow(CH, MSG)?.error).toBe('STALE'));
        expect(client.appRow(CH, MSG)?.body?.content).toBe('first'); // never blanked
        expect(client.appRow(CH, MSG)?.state).toBe('ok');
    });

    it('an edit that turns a post into a reaction marker is refused (it would dodge the reaction checks); the old card stays', async () => {
        const marker = { ...opened('x', 200), body: { cl_reaction: { message_id: UUID(60), emoji: '👍', action: 'add' } } };
        const openPost = vi.fn().mockResolvedValueOnce(opened('card', 100)).mockResolvedValueOnce(marker);
        await start(bridge(openPost));
        client.handleAppRowEvent('channel:app_message', row());
        await vi.waitFor(() => expect(client.appRow(CH, MSG)?.body?.content).toBe('card'));
        client.handleAppRowEvent('channel:app_message_update', row({ edited_at: '2026-12-14T10:05:00.000Z', edit_of: MSG }));
        await vi.waitFor(() => expect(client.appRow(CH, MSG)?.error).toBe('MALFORMED'));
        expect(client.appRow(CH, MSG)?.body?.content).toBe('card');
        expect(client.appRow(CH, MSG)?.reaction).toBeFalsy();
    });

    it('an update does not appear as a NEW list row (only a new post does); malformed updates are ignored', async () => {
        const openPost = vi.fn().mockResolvedValue(opened('x', 1));
        await start(bridge(openPost));
        const live = vi.fn();
        const off = client.onLiveAppRow(live);
        client.handleAppRowEvent('channel:app_message', row());
        await vi.waitFor(() => expect(client.appRow(CH, MSG)).toBeTruthy());
        client.handleAppRowEvent('channel:app_message_update', row({ edited_at: '2026-12-14T10:05:00.000Z', edit_of: MSG }));
        client.handleAppRowEvent('channel:app_message_update', { nonsense: true });
        client.handleAppRowEvent('channel:app_message_update', null);
        await vi.waitFor(() => expect(openPost).toHaveBeenCalledTimes(2));
        off();
        expect(live).toHaveBeenCalledTimes(1);
    });

    it('does nothing at all while bots are off for this account', async () => {
        const openPost = vi.fn();
        (window as unknown as { electronAPI: unknown }).electronAPI = { apps: bridge(openPost) };
        client.handleAppRowEvent('channel:app_message_update', row({ edited_at: '2026-12-14T10:05:00.000Z', edit_of: MSG }));
        expect(openPost).not.toHaveBeenCalled();
        expect(client.appRow(CH, MSG)).toBeNull();
    });
});
