/**
 * Opening a chat full of bot posts: the chat must not move once per post as each one opens (owner, 2026-12-27).
 * The posts of one history read are shown together, and one bot's device keys are fetched once.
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

describe('a history page of bot posts', () => {
    const page = () => [51, 52, 53, 54].map((n) => row(0, { message_id: UUID(n), sealed_post: { epoch: 3, tag: `v${n}` } }));
    const drawn = () => client.appRowsFor(CH).filter((v) => v.body).length;

    it('tells the chat once when they have all opened, not once per post', async () => {
        const { b } = bridge(new Set(['v51', 'v52', 'v53', 'v54']));
        await start(b);
        feedAppRows(CH, page());
        await vi.waitFor(() => expect(gates.size).toBe(4));
        const seen: number[] = [];
        const off = client.subscribeApps(() => seen.push(drawn()));
        for (const t of ['v51', 'v52', 'v53', 'v54']) { release(t); await flush(); }
        await vi.waitFor(() => expect(drawn()).toBe(4));
        off();
        expect(seen).toEqual([4]);
        expect(api.devices).toHaveBeenCalledTimes(1);
    });

    it('does not wait for a slow post longer than the hold', async () => {
        const { b } = bridge(new Set(['v51', 'v52']));
        await start(b);
        vi.useFakeTimers();
        feedAppRows(CH, page().slice(0, 2));
        await vi.waitFor(() => expect(gates.size).toBe(2));
        const seen: number[] = [];
        const off = client.subscribeApps(() => seen.push(drawn()));
        release('v51');
        await flush();
        expect(seen).toEqual([]);
        await vi.advanceTimersByTimeAsync(400);
        off();
        expect(seen).toEqual([1]);
        release('v52');
    });
});
