/**
 * A bot editing its own post (PATCH → `channel:app_message_update`): one live status card, edited every ~30 s.
 * The apps store must replace the row in place, keep only the newest version, never let an older one win, never bring
 * back a deleted post, and not decrypt a burst of edits one by one. (Row ordering uses the server's `edited_at`.)
 */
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
import { feedAppRows } from './appRowMessages';

const api = appsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const APP = UUID(1);
const CH = UUID(2);
const MSG = UUID(50);
const DEV = { device_id: UUID(9), identity_pub_b64: 'i', prekey_pub_b64: 'p', prekey_sig_b64: 's', cert_b64: 'c', cert_created_at: 1 };
const REC = { notify_user_ids: [], notify_role_ids: [], mentions_everyone: false, render_card_style: false, suppress_notifications: false, mismatches: [] };

/** An app row as the server sends it; version `n` is edited n seconds after the post (0 = the original). */
const row = (n: number, over: Record<string, unknown> = {}) => ({
    kind: 'app', message_id: MSG, channel_id: CH, server_id: UUID(3), created_at: '2026-12-14T10:00:00.000Z',
    sealed_post: { epoch: 3, tag: `v${n}` }, declared: {},
    app: { id: APP, name: 'Uptime', avatar: null, verified: false, bot_user_id: UUID(4) },
    webhook_id: null, interaction_id: null, invoker_user_id: null,
    edited_at: n === 0 ? null : new Date(Date.parse('2026-12-14T10:00:00.000Z') + n * 1000).toISOString(),
    deleted: false, franking_commitment_b64: null, edit_of: n === 0 ? null : MSG, ...over,
});

type OpenReq = { envelope: { tag: string }; edit_of: string | null; previous_iat?: number };
let gates: Map<string, () => void>;
/** openPost whose answer for version `vN` waits until `release('vN')` when `hold` has it. */
function bridge(hold: Set<string> = new Set()) {
    const openPost = vi.fn(async (req: OpenReq) => {
        const tag = req.envelope.tag;
        if (hold.has(tag)) await new Promise<void>((res) => { gates.set(tag, res); });
        return { body: { content: `body ${tag}` }, franking: 'ok' as const, signer: { kind: 'app' as const, id: APP }, iat: 1000 + Number(tag.slice(1)), reconciled: REC };
    });
    const b = {
        setEnabled: vi.fn(async () => true), isEnabled: vi.fn(async () => true), openPost,
        pinRoot: vi.fn(async () => ({ status: 'same' as const, pinned_root_b64: 'r', fingerprint: 'f', offered_fingerprint: 'f' })),
        noteAppDevices: vi.fn(async () => undefined), makeInboxKey: vi.fn(), verifyInboxKey: vi.fn(),
    };
    return { b: b as unknown as AppsBridge, openPost };
}
const release = (tag: string) => { gates.get(tag)?.(); gates.delete(tag); };

async function start(b: AppsBridge) {
    (window as unknown as { electronAPI: unknown }).electronAPI = { apps: b };
    api.access.mockResolvedValue({ enabled: true, use: true, dm: true, install: true, develop: false, webhook: false });
    await client.startApps({ token: 't', userId: UUID(7), deviceId: UUID(8) });
}
const body = () => client.appRow(CH, MSG)?.body?.content;
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

beforeEach(() => {
    gates = new Map();
    client.__resetAppsForTests();
    for (const f of Object.values(api)) f.mockReset?.();
    api.ack.mockResolvedValue({});
    api.pending.mockResolvedValue({ items: [] });
    api.devices.mockResolvedValue({ root_pub_b64: 'ROOT', devices: [DEV] });
    api.epoch.mockResolvedValue({ epoch: 3, fingerprint_b64: 'FP', inbox_pub_b64: null });
    api.publishInbox.mockResolvedValue({ ok: true, fingerprint_b64: 'FP', inbox_pub_b64: 'PUB' });
});
afterEach(() => { vi.useRealTimers(); });

describe('compareEditedAt', () => {
    it('orders versions; never-edited is the oldest; unparseable is never dropped', () => {
        expect(client.compareEditedAt(null, null)).toBe(0);
        expect(client.compareEditedAt(null, '2026-12-14T10:00:01.000Z')).toBe(-1);
        expect(client.compareEditedAt('2026-12-14T10:00:01.000Z', null)).toBe(1);
        expect(client.compareEditedAt('2026-12-14T10:00:01.000Z', '2026-12-14T10:00:02.000Z')).toBe(-1);
        expect(client.compareEditedAt('2026-12-14T10:00:02.000Z', '2026-12-14T10:00:02.000Z')).toBe(0);
        expect(client.compareEditedAt('garbage', '2026-12-14T10:00:02.000Z')).toBe(1);
    });
});

describe('an edit replaces the post in place', () => {
    it('keeps one row at the same id, swaps the body, passes edit_of and the previous iat, shows the edit time', async () => {
        const { b, openPost } = bridge();
        await start(b);
        client.handleAppRowEvent('channel:app_message', row(0));
        await vi.waitFor(() => expect(body()).toBe('body v0'));
        client.handleAppRowEvent('channel:app_message_update', row(1));
        await vi.waitFor(() => expect(body()).toBe('body v1'));
        expect(client.appRowsFor(CH)).toHaveLength(1);
        expect(client.appRow(CH, MSG)?.raw.edited_at).toBe(row(1).edited_at);
        expect(openPost.mock.calls[1][0]).toMatchObject({ message_id: MSG, edit_of: MSG, previous_iat: 1000 });
    });

    it('keeps the drawn version on screen (state ok, never "opening") while the edit is being checked', async () => {
        const { b } = bridge(new Set(['v1']));
        await start(b);
        client.handleAppRowEvent('channel:app_message', row(0));
        await vi.waitFor(() => expect(body()).toBe('body v0'));
        client.handleAppRowEvent('channel:app_message_update', row(1));
        await flush();
        expect(client.appRow(CH, MSG)).toMatchObject({ state: 'ok' });
        expect(body()).toBe('body v0');
        release('v1');
        await vi.waitFor(() => expect(body()).toBe('body v1'));
    });

    it('does not call the live-row listeners again for an update (the list already has the row)', async () => {
        const { b } = bridge();
        await start(b);
        const seen = vi.fn();
        client.onLiveAppRow(seen);
        client.handleAppRowEvent('channel:app_message', row(0));
        await vi.waitFor(() => expect(body()).toBe('body v0'));
        client.handleAppRowEvent('channel:app_message_update', row(1));
        await vi.waitFor(() => expect(body()).toBe('body v1'));
        expect(seen).toHaveBeenCalledTimes(1);
    });
});

describe('rapid edits', () => {
    it('30 edits in a burst: one check in flight plus the newest, the newest wins, one row', async () => {
        const { b, openPost } = bridge(new Set(['v1']));
        await start(b);
        client.handleAppRowEvent('channel:app_message', row(0));
        await vi.waitFor(() => expect(body()).toBe('body v0'));
        openPost.mockClear();
        for (let i = 1; i <= 30; i++) client.handleAppRowEvent('channel:app_message_update', row(i));
        await flush();
        expect(openPost).toHaveBeenCalledTimes(1); // v1 in flight; v2..v30 collapsed to v30
        release('v1');
        await vi.waitFor(() => expect(body()).toBe('body v30'));
        expect(openPost).toHaveBeenCalledTimes(2);
        expect(openPost.mock.calls[1][0].envelope.tag).toBe('v30');
        expect(client.appRowsFor(CH)).toHaveLength(1);
        expect(client.appRow(CH, MSG)?.raw.edited_at).toBe(row(30).edited_at);
    });

    it('never grows: after a burst nothing is left in flight and a later edit opens at once', async () => {
        const { b, openPost } = bridge();
        await start(b);
        client.handleAppRowEvent('channel:app_message', row(0));
        for (let i = 1; i <= 30; i++) client.handleAppRowEvent('channel:app_message_update', row(i));
        await vi.waitFor(() => expect(body()).toBe('body v30'));
        openPost.mockClear();
        client.handleAppRowEvent('channel:app_message_update', row(31));
        await vi.waitFor(() => expect(body()).toBe('body v31'));
        expect(openPost).toHaveBeenCalledTimes(1);
    });
});

describe('ordering', () => {
    it('an older edit arriving after a newer one is applied does not overwrite it', async () => {
        const { b, openPost } = bridge();
        await start(b);
        client.handleAppRowEvent('channel:app_message', row(0));
        client.handleAppRowEvent('channel:app_message_update', row(3));
        await vi.waitFor(() => expect(body()).toBe('body v3'));
        openPost.mockClear();
        client.handleAppRowEvent('channel:app_message_update', row(2));
        client.handleAppRowEvent('channel:app_message', row(0)); // the original, replayed late
        await flush();
        expect(openPost).not.toHaveBeenCalled();
        expect(body()).toBe('body v3');
    });

    it('an older edit arriving while a newer one is still being checked is dropped, even if it would finish last', async () => {
        const { b } = bridge(new Set(['v3']));
        await start(b);
        client.handleAppRowEvent('channel:app_message', row(0));
        await vi.waitFor(() => expect(body()).toBe('body v0'));
        client.handleAppRowEvent('channel:app_message_update', row(3));
        client.handleAppRowEvent('channel:app_message_update', row(2));
        await vi.waitFor(() => expect(gates.has('v3')).toBe(true));
        release('v3');
        await vi.waitFor(() => expect(body()).toBe('body v3'));
        await flush();
        expect(body()).toBe('body v3');
    });

    it('a history read taken before the edit (older copy) cannot undo it', async () => {
        const { b } = bridge();
        await start(b);
        client.handleAppRowEvent('channel:app_message', row(0));
        client.handleAppRowEvent('channel:app_message_update', row(2));
        await vi.waitFor(() => expect(body()).toBe('body v2'));
        client.ingestAppRows(CH, [row(0)]);
        client.ingestAppRows(CH, [row(1)]);
        await flush();
        expect(body()).toBe('body v2');
    });

    it('a duplicate of the version already shown is not opened again', async () => {
        const { b, openPost } = bridge();
        await start(b);
        client.handleAppRowEvent('channel:app_message_update', row(0)); // unknown: held
        client.handleAppRowEvent('channel:app_message', row(1));
        await vi.waitFor(() => expect(body()).toBe('body v1'));
        openPost.mockClear();
        client.handleAppRowEvent('channel:app_message_update', row(1));
        client.ingestAppRows(CH, [row(1)]);
        await flush();
        expect(openPost).not.toHaveBeenCalled();
    });
});

describe('deleted posts', () => {
    it('a delete while an edit is still being checked leaves the post gone', async () => {
        const { b } = bridge(new Set(['v1']));
        await start(b);
        client.handleAppRowEvent('channel:app_message', row(0));
        await vi.waitFor(() => expect(body()).toBe('body v0'));
        client.handleAppRowEvent('channel:app_message_update', row(1));
        client.handleAppRowEvent('channel:app_message_delete', { channel_id: CH, server_id: UUID(3), message_id: MSG });
        expect(client.appRow(CH, MSG)).toBeNull();
        release('v1');
        await flush();
        await flush();
        expect(client.appRow(CH, MSG)).toBeNull();
    });

    it('an edit that arrives after the delete is ignored, and so is a history copy of the live post', async () => {
        const { b, openPost } = bridge();
        await start(b);
        client.handleAppRowEvent('channel:app_message', row(0));
        await vi.waitFor(() => expect(body()).toBe('body v0'));
        client.handleAppRowEvent('channel:app_message_delete', { channel_id: CH, server_id: UUID(3), message_id: MSG });
        openPost.mockClear();
        client.handleAppRowEvent('channel:app_message_update', row(2));
        client.ingestAppRows(CH, [row(1)]);
        await flush();
        expect(openPost).not.toHaveBeenCalled();
        expect(client.appRow(CH, MSG)).toBeNull();
    });

    it('a live delete tells the list to drop the row; a history tombstone drops the store row quietly', async () => {
        const { b } = bridge();
        await start(b);
        const removed = vi.fn();
        client.onAppRowRemoved(removed);
        client.handleAppRowEvent('channel:app_message', row(0));
        await vi.waitFor(() => expect(body()).toBe('body v0'));
        client.handleAppRowEvent('channel:app_message_delete', { channel_id: CH, server_id: UUID(3), message_id: MSG });
        expect(removed).toHaveBeenCalledWith(CH, MSG);
        client.__resetAppsForTests();
        await start(b);
        client.handleAppRowEvent('channel:app_message', row(0));
        await vi.waitFor(() => expect(body()).toBe('body v0'));
        removed.mockClear();
        client.ingestAppRows(CH, [row(1, { deleted: true })]);
        expect(client.appRow(CH, MSG)).toBeNull();
        expect(removed).not.toHaveBeenCalled();
    });
});

describe('an edit for a post this client has not loaded', () => {
    it('is not decrypted (no cost for other channels), and the newest copy is used when the post loads', async () => {
        const { b, openPost } = bridge();
        await start(b);
        client.handleAppRowEvent('channel:app_message_update', row(1));
        client.handleAppRowEvent('channel:app_message_update', row(2));
        await flush();
        expect(openPost).not.toHaveBeenCalled();
        expect(client.appRow(CH, MSG)).toBeNull();
        // The history page was read before the last edit: it brings v0, the held v2 wins.
        client.ingestAppRows(CH, [row(0)]);
        await vi.waitFor(() => expect(body()).toBe('body v2'));
        expect(openPost).toHaveBeenCalledTimes(1);
    });

    it('holds a bounded number of them', async () => {
        const { b, openPost } = bridge();
        await start(b);
        for (let i = 0; i < 300; i++) client.handleAppRowEvent('channel:app_message_update', row(1, { message_id: UUID(1000 + i) }));
        await flush();
        expect(openPost).not.toHaveBeenCalled();
        client.ingestAppRows(CH, [row(0, { message_id: UUID(1000) })]); // evicted: only the history copy is opened
        await vi.waitFor(() => expect(client.appRow(CH, UUID(1000))?.body?.content).toBe('body v0'));
        client.ingestAppRows(CH, [row(0, { message_id: UUID(1299) })]); // newest kept: its held edit wins
        await vi.waitFor(() => expect(client.appRow(CH, UUID(1299))?.body?.content).toBe('body v1'));
    });
});

describe('a re-read of history after a reconnect', () => {
    it('brings an edit the live events missed, for a post the list already holds (feedAppRows)', async () => {
        const { b } = bridge();
        await start(b);
        client.handleAppRowEvent('channel:app_message', row(0));
        await vi.waitFor(() => expect(body()).toBe('body v0'));
        feedAppRows(CH, [row(5), { kind: undefined }, { id: 'x' }]);
        await vi.waitFor(() => expect(body()).toBe('body v5'));
        expect(client.appRowsFor(CH)).toHaveLength(1);
    });
});

describe('an edit that cannot be checked', () => {
    it('keeps showing the earlier version with the failure noted, and tries the edit again on the next read', async () => {
        const { b, openPost } = bridge();
        await start(b);
        client.handleAppRowEvent('channel:app_message', row(0));
        await vi.waitFor(() => expect(body()).toBe('body v0'));
        openPost.mockRejectedValueOnce(new Error('[BOTP:BAD_SIGNATURE] no'));
        client.handleAppRowEvent('channel:app_message_update', row(1));
        await vi.waitFor(() => expect(client.appRow(CH, MSG)?.error).toBe('BAD_SIGNATURE'));
        expect(body()).toBe('body v0');
        expect(client.appRow(CH, MSG)?.state).toBe('ok');
        // The same version again (a history read): it is retried, not mistaken for "already have it".
        client.ingestAppRows(CH, [row(1)]);
        await vi.waitFor(() => expect(body()).toBe('body v1'));
        expect(client.appRow(CH, MSG)?.error).toBeNull();
    });
});
