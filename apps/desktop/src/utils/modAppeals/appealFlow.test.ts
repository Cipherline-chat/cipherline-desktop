import { describe, expect, it, vi } from 'vitest';

vi.mock('axios', () => ({ default: {} })); // the parsers under test are pure; the node test environment has no browser globals for the real axios
import { b64, deriveDropBox, openAppeal, sealReply } from './dropBox';
import { readReply, replyKeyName, sendAppeal, type KeyStore } from './appealFlow';
import { ensureDropBoxReady, deriveForEpoch, type KeyIo } from './modInboxKeys';
import { parseAppealContext, parseAppealRow, type AppealContext } from './appealApi';

const SID = '11111111-1111-4111-8111-111111111111';
const CH = '22222222-2222-4222-8222-222222222222';
const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const K = new Uint8Array(32).fill(5);

const memStore = (): KeyStore & { map: Map<string, string> } => {
    const map = new Map<string, string>();
    return { map, get: (n) => map.get(n) ?? null, set: (n, v) => { map.set(n, v); }, remove: (n) => { map.delete(n); } };
};

async function ctxFor(over: Partial<AppealContext> = {}): Promise<AppealContext> {
    const box = await deriveDropBox(K, CH, 1);
    return {
        caseNumber: 7, action: 'ban', appealsEnabled: true, eligible: true, appealable: true, state: 'none', nextAt: null,
        inbox: { channelId: CH, epoch: 1, inboxPubB64: b64(box.inboxPub) }, inboxProblem: null, appeal: null, ...over,
    };
}

describe('sendAppeal', () => {
    it('seals to the drop box, submits the envelope, keeps the reply key on the device and never sends plaintext', async () => {
        const keys = memStore();
        const sent: unknown[] = [];
        const r = await sendAppeal({ ctx: await ctxFor(), serverId: SID, userId: ME, text: 'I was banned by mistake', keys, submit: async (epoch, env) => { sent.push({ epoch, env }); return { ok: true }; } });
        expect(r).toEqual({ ok: true });
        expect(JSON.stringify(sent)).not.toContain('by mistake');
        const stored = keys.get(replyKeyName(ME, SID, 7));
        expect(stored).toBeTruthy();
        // A moderator with the epoch key opens it and finds the very same reply key.
        const box = await deriveDropBox(K, CH, 1);
        const { env } = sent[0] as { env: Parameters<typeof openAppeal>[1] };
        const opened = await openAppeal(box.inboxSk, env, { serverId: SID, caseNumber: 7, epoch: 1, targetUserId: ME });
        expect(opened.text).toBe('I was banned by mistake');
        expect(opened.reply_key_b64).toBe(stored);
    });
    it('maps the API refusals to calm reasons and keeps an earlier reply key when the send is refused', async () => {
        const keys = memStore();
        keys.set(replyKeyName(ME, SID, 7), 'EARLIER');
        const cases: Array<[string, string]> = [['APPEAL_COOLDOWN', 'cooldown'], ['APPEAL_PENDING', 'pending'], ['NOT_APPEALABLE', 'closed'], ['APPEALS_OFF', 'off'], ['EPOCH_STALE', 'stale'], ['INBOX_STALE', 'not_ready'], ['RATE_LIMITED', 'limited'], ['WHATEVER', 'failed']];
        for (const [code, reason] of cases) {
            const r = await sendAppeal({ ctx: await ctxFor(), serverId: SID, userId: ME, text: 'hello', keys, submit: async () => ({ ok: false, code, status: 409, nextAt: 123, epoch: null }) });
            expect(r).toMatchObject({ ok: false, reason });
            expect(keys.get(replyKeyName(ME, SID, 7))).toBe('EARLIER');
        }
    });
    it('refuses an empty or over-long text before any request, and a missing drop box', async () => {
        const submit = vi.fn(async () => ({ ok: true as const }));
        const keys = memStore();
        expect(await sendAppeal({ ctx: await ctxFor(), serverId: SID, userId: ME, text: '  ', keys, submit })).toMatchObject({ ok: false, reason: 'empty' });
        expect(await sendAppeal({ ctx: await ctxFor(), serverId: SID, userId: ME, text: 'x'.repeat(2001), keys, submit })).toMatchObject({ ok: false, reason: 'too_long' });
        expect(await sendAppeal({ ctx: await ctxFor({ inbox: null, inboxProblem: 'INBOX_NOT_READY' }), serverId: SID, userId: ME, text: 'hi', keys, submit })).toMatchObject({ ok: false, reason: 'not_ready' });
        expect(submit).not.toHaveBeenCalled();
        expect(keys.map.size).toBe(0);
    });
});

describe('readReply', () => {
    it('opens the answer with the device-held key; no key on this device reads as nothing, not an error', async () => {
        const keys = memStore();
        const sent: Array<{ env: { eph_pub_b64: string } }> = [];
        await sendAppeal({ ctx: await ctxFor(), serverId: SID, userId: ME, text: 'please', keys, submit: async (_e, env) => { sent.push({ env }); return { ok: true }; } });
        const rk = keys.get(replyKeyName(ME, SID, 7))!;
        const reply = await sealReply(rk, SID, 7, sent[0].env.eph_pub_b64, 'We reviewed it.');
        const ctx = await ctxFor({ state: 'rejected', appeal: { id: SID, status: 'rejected', createdAt: 1, decidedAt: 2, ephPubB64: sent[0].env.eph_pub_b64, reply } });
        expect(await readReply({ ctx, serverId: SID, userId: ME, keys })).toBe('We reviewed it.');
        expect(await readReply({ ctx, serverId: SID, userId: ME, keys: memStore() })).toBeNull();
        expect(await readReply({ ctx, serverId: SID, userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', keys })).toBeNull();
    });
});

describe('ensureDropBoxReady (a moderator device)', () => {
    const io = (o: Partial<KeyIo> & { published?: Array<{ epoch: number; pubB64: string }> } = {}): KeyIo & { calls: string[] } => {
        const calls: string[] = [];
        const published = o.published ?? [];
        return {
            calls,
            ensureChannel: o.ensureChannel ?? (async () => ({ ok: true, channelId: CH })),
            ensureKey: o.ensureKey ?? (async () => undefined),
            latestEpoch: o.latestEpoch ?? (async () => 1),
            keyB64: o.keyB64 ?? (async () => b64(K)),
            listKeys: o.listKeys ?? (async () => ({ ok: true, keys: published })),
            publish: o.publish ?? (async (epoch, pubB64) => { calls.push(`publish:${epoch}`); published.push({ epoch, pubB64 }); return { ok: true, matches: true }; }),
        };
    };
    it('publishes the public key when nobody has, and derives the same key a member will seal to', async () => {
        const x = io();
        const r = await ensureDropBoxReady(x);
        expect(r).toMatchObject({ ok: true, epoch: 1, published: true });
        expect(x.calls).toEqual(['publish:1']);
    });
    it('does not republish when the stored key equals our derivation', async () => {
        const box = await deriveDropBox(K, CH, 1);
        const x = io({ published: [{ epoch: 1, pubB64: b64(box.inboxPub) }] });
        expect(await ensureDropBoxReady(x)).toMatchObject({ ok: true, published: false });
        expect(x.calls).toEqual([]);
    });
    it('a published key that is NOT our derivation is a mismatch (never silently trusted)', async () => {
        const other = await deriveDropBox(new Uint8Array(32).fill(9), CH, 1);
        expect(await ensureDropBoxReady(io({ published: [{ epoch: 1, pubB64: b64(other.inboxPub) }] }))).toEqual({ ok: false, reason: 'mismatch' });
        // And a publish race lost to a different key is a mismatch too.
        expect(await ensureDropBoxReady(io({ publish: async () => ({ ok: true, matches: false }) }))).toEqual({ ok: false, reason: 'mismatch' });
    });
    it('says what is wrong instead of throwing: not allowed, keys still syncing, offline', async () => {
        expect(await ensureDropBoxReady(io({ ensureChannel: async () => ({ ok: false, code: 'FORBIDDEN' }) }))).toEqual({ ok: false, reason: 'not_allowed' });
        expect(await ensureDropBoxReady(io({ ensureChannel: async () => ({ ok: false, code: 'ERROR' }) }))).toEqual({ ok: false, reason: 'offline' });
        expect(await ensureDropBoxReady(io({ ensureKey: async () => { throw new Error('syncing'); } }))).toEqual({ ok: false, reason: 'syncing' });
        expect(await ensureDropBoxReady(io({ latestEpoch: async () => null }))).toEqual({ ok: false, reason: 'syncing' });
        expect(await ensureDropBoxReady(io({ keyB64: async () => null }))).toEqual({ ok: false, reason: 'syncing' });
        expect(await ensureDropBoxReady(io({ listKeys: async () => ({ ok: false, code: 'ERROR' }) }))).toEqual({ ok: false, reason: 'offline' });
    });
    it('deriveForEpoch is null for an epoch this device does not hold (a new moderator cannot open older appeals)', async () => {
        expect(await deriveForEpoch({ keyB64: async () => null }, CH, 1)).toBeNull();
    });
});

describe('wire parsers never trust the server', () => {
    it('a context with a bad drop-box key shape has no inbox; unknown states read as none', () => {
        const c = parseAppealContext({ case: { case_number: 3, action: 'ban' }, state: 'weird', appeals_enabled: true, inbox: { channel_id: CH, epoch: 1, inbox_pub_b64: 'short' } });
        expect(c?.inbox).toBeNull();
        expect(c?.state).toBe('none');
        expect(parseAppealContext({ nope: 1 })).toBeNull();
        expect(parseAppealContext(null)).toBeNull();
    });
    it('rows missing an envelope or with a bad id are dropped', () => {
        expect(parseAppealRow({ id: 'x' })).toBeNull();
        const ok = { id: SID, case_number: 1, target_user_id: ME, epoch: 1, status: 'pending', created_at: '2026-11-27T10:00:00Z', eph_pub_b64: 'a', nonce_b64: 'b', ciphertext_b64: 'c' };
        expect(parseAppealRow(ok)).not.toBeNull();
        expect(parseAppealRow({ ...ok, ciphertext_b64: undefined })).toBeNull();
        expect(parseAppealRow({ ...ok, status: 'maybe' })).toBeNull();
    });
});
