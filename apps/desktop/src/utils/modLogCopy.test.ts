// @vitest-environment jsdom
/**
 * Moderator copy of removed messages (decision 21 option 2, D4). The rules a moderator's device follows, and INVARIANT M1: the copy leaves the
 * device as ciphertext only. Real functions, fakes only for the cipher and the network.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    COPY_BODY_KEYS, MAX_COPY_CONTENT_CHARS, MOD_COPY_CHIP_TEXT, NOT_COVERED, composeCopyText, copyRemovedMessage, copyRemovedMessageDetailed, describeCopyFailure, describeRemovedContent, fetchModCopyStatus,
    invalidateModCopyStatus, modCopyDetail, parseModCopyStatus, resetModCopyStatusCache, shouldCopyRemoval, writeModLogCopy,
    type CopyDeps, type ModCopyStatus, type RemovalFacts,
} from './modLogCopy';

const MODLOG = '22222222-2222-4222-8222-222222222222';
const covered: ModCopyStatus = { covered: true, retention_days: 30, copy_to_channel_id: MODLOG };
const facts = (over: Partial<RemovalFacts> = {}): RemovalFacts => ({ status: covered, isServerChannel: true, canManageMessages: true, isOwnMessage: false, isRealMessage: true, ...over });

/** A "cipher" that is not the identity: the base64 of the bytes reversed. The point is only that the plaintext is NOT in what comes out. */
function fakeDeps(over: Partial<CopyDeps> = {}) {
    const calls = { encrypt: [] as Array<{ json: string; channelId: string }>, post: [] as Array<{ channelId: string; body: Record<string, unknown> }> };
    const deps: CopyDeps = {
        deviceId: 'dev-1', newId: () => 'id-1',
        encrypt: async (json, channelId) => { calls.encrypt.push({ json, channelId }); return { epoch: 3, nonce_b64: 'bm9uY2U=', ciphertext_b64: Buffer.from(json).reverse().toString('base64'), signature_b64: 'c2ln' }; },
        post: async (channelId, body) => { calls.post.push({ channelId, body }); },
        ...over,
    };
    return { deps, calls };
}
const args = (over: Record<string, unknown> = {}) => ({
    facts: facts(), content: { type: 'text', text: 'the removed words' }, authorName: 'Alice', channelName: 'general', moderatorName: 'Modd', sentAtMs: Date.UTC(2026, 10, 27, 9, 5), now: () => Date.UTC(2026, 10, 28, 10, 0),
    ...over,
});

describe('shouldCopyRemoval: who and where', () => {
    it('copies a moderator removing someone else\'s message in a covered server channel', () => { expect(shouldCopyRemoval(facts())).toBe(true); });
    it('OFF by default: a channel that is not covered (no setting, or not named) is never copied', () => {
        expect(shouldCopyRemoval(facts({ status: NOT_COVERED }))).toBe(false);
        expect(shouldCopyRemoval(facts({ status: { covered: false, retention_days: 30, copy_to_channel_id: MODLOG } }))).toBe(false);
    });
    it('a member\'s OWN delete is never copied, even when they also hold MANAGE_MESSAGES', () => {
        expect(shouldCopyRemoval(facts({ isOwnMessage: true }))).toBe(false);
        expect(shouldCopyRemoval(facts({ isOwnMessage: true, canManageMessages: true }))).toBe(false);
    });
    it('direct messages and groups are never copied (not a server channel), whatever the status says', () => {
        expect(shouldCopyRemoval(facts({ isServerChannel: false }))).toBe(false);
    });
    it('needs MANAGE_MESSAGES on this device and a place to write; a plain member never copies anything', () => {
        expect(shouldCopyRemoval(facts({ canManageMessages: false }))).toBe(false);
        expect(shouldCopyRemoval(facts({ status: { covered: true, retention_days: 30, copy_to_channel_id: null } }))).toBe(false);
    });
    it('a client-only join/leave line is not a message and is never copied', () => { expect(shouldCopyRemoval(facts({ isRealMessage: false }))).toBe(false); });
});

describe('copyRemovedMessage: the whole step', () => {
    it('writes one encrypted entry to the mod-log channel and reports "saved"', async () => {
        const { deps, calls } = fakeDeps();
        expect(await copyRemovedMessage(args(), deps)).toBe('saved');
        expect(calls.encrypt).toHaveLength(1);
        expect(calls.encrypt[0].channelId).toBe(MODLOG);
        expect(calls.post).toHaveLength(1);
        expect(calls.post[0].channelId).toBe(MODLOG);
    });
    it.each([
        ['not covered', { facts: facts({ status: NOT_COVERED }) }],
        ['a member\'s own delete', { facts: facts({ isOwnMessage: true }) }],
        ['a DM', { facts: facts({ isServerChannel: false }) }],
        ['no permission', { facts: facts({ canManageMessages: false }) }],
        ['nothing worth keeping (a reaction marker)', { content: { type: 'reaction', target_id: 'x' } }],
    ])('"skipped" and NOTHING encrypted or sent for %s', async (_n, over) => {
        const { deps, calls } = fakeDeps();
        expect(await copyRemovedMessage(args(over), deps)).toBe('skipped');
        expect(calls.encrypt).toHaveLength(0);
        expect(calls.post).toHaveLength(0);
    });
    it('a failed write reports "failed" and never throws (the delete already stands)', async () => {
        const { deps } = fakeDeps({ post: async () => { throw new Error('503'); } });
        await expect(copyRemovedMessage(args(), deps)).resolves.toBe('failed');
        const enc = fakeDeps({ encrypt: async () => { throw new Error('No channel key'); } });
        await expect(copyRemovedMessage(args(), enc.deps)).resolves.toBe('failed');
    });
});

describe('INVARIANT M1: the server-bound request carries ciphertext only', () => {
    it('the body has exactly the ciphertext fields plus the flag, and none of the removed message, names or channel appear in it', async () => {
        const secret = 'CORRECT-HORSE-the-removed-words-BATTERY';
        const { deps, calls } = fakeDeps();
        await copyRemovedMessage(args({ content: { type: 'text', text: secret }, authorName: 'AuthorNameXYZ', channelName: 'chan-name-xyz', moderatorName: 'ModNameXYZ' }), deps);
        const body = calls.post[0].body;
        expect(Object.keys(body).sort()).toEqual([...COPY_BODY_KEYS].sort());
        expect(body.mod_log_copy).toBe(true);
        const wire = JSON.stringify(body);
        for (const plain of [secret, 'AuthorNameXYZ', 'chan-name-xyz', 'ModNameXYZ', 'Removed message', 'Author:', 'Channel:']) expect(wire).not.toContain(plain);
        // The plaintext went to the cipher, and only to the cipher.
        expect(calls.encrypt[0].json).toContain(secret);
        expect(wire).not.toContain(Buffer.from(calls.encrypt[0].json).toString('base64'));
    });
    it('POSITIVE CONTROL: a (broken) sender that put the text in the body would be caught by the same check', async () => {
        const secret = 'leaky-plaintext-marker';
        const leaky = fakeDeps({ post: async (channelId, body) => { calls2.push({ channelId, body: { ...body, text: secret } }); } });
        const calls2: Array<{ channelId: string; body: Record<string, unknown> }> = [];
        await writeModLogCopy({ modLogChannelId: MODLOG, text: secret }, leaky.deps);
        expect(Object.keys(calls2[0].body).sort()).not.toEqual([...COPY_BODY_KEYS].sort());
        expect(JSON.stringify(calls2[0].body)).toContain(secret);
    });
    it('the body keys are pinned: no field that could hold text is allowed', () => {
        expect([...COPY_BODY_KEYS].sort()).toEqual(['ciphertext_b64', 'epoch', 'mod_log_copy', 'nonce_b64', 'sender_device_id', 'signature_b64']);
    });
    it('the plaintext is only ever handed to `encrypt`: it is not in the post call after encryption even for unicode and long content', async () => {
        const { deps, calls } = fakeDeps();
        await writeModLogCopy({ modLogChannelId: MODLOG, text: 'héllo 😀 ' + 'z'.repeat(5000) }, deps);
        expect(JSON.stringify(calls.post[0].body)).not.toContain('héllo');
        expect(JSON.stringify(calls.post[0].body)).not.toContain('zzzzzzzzzz');
    });
});

describe('the words of the copy', () => {
    it('names author, channel, sent time, moderator and the content, with no mention syntax (a log line pings nobody)', () => {
        const t = composeCopyText({ authorName: 'Alice', channelName: 'general', moderatorName: 'Modd', content: 'hello', sentAtMs: Date.UTC(2026, 10, 27, 9, 5), removedAtMs: Date.UTC(2026, 10, 28, 10, 0) });
        expect(t).toContain('Author: Alice');
        expect(t).toContain('Channel: #general');
        expect(t).toContain('Sent: 2026-11-27 09:05 UTC');
        expect(t).toContain('Removed by: Modd at 2026-11-28 10:00 UTC');
        expect(t.endsWith('hello')).toBe(true);
        expect(t).not.toMatch(/<@|@everyone|@here/);
    });
    it('shortens a huge message and says so', () => {
        const t = composeCopyText({ authorName: 'a', channelName: 'c', moderatorName: 'm', content: 'x'.repeat(MAX_COPY_CONTENT_CHARS + 50), sentAtMs: null, removedAtMs: 0 });
        expect(t).toContain('[shortened]');
        expect(t).toContain('Sent: unknown time');
        expect(t.length).toBeLessThan(MAX_COPY_CONTENT_CHARS + 200);
    });
    it('describes files and special messages, and keeps nothing for markers', () => {
        expect(describeRemovedContent({ type: 'text', text: 'hi' })).toBe('hi');
        expect(describeRemovedContent({ type: 'text', text: '   ' })).toBeNull();
        expect(describeRemovedContent({ type: 'attachment', filename: 'a.png' })).toBe('[File: a.png]');
        // A voice note is named by what it is and how long, never its filename.
        const voice = { duration_ms: 12_480, waveform_b64: btoa(String.fromCharCode(...new Array(64).fill(128))) };
        expect(describeRemovedContent({ type: 'attachment', mime: 'audio/webm', filename: 'voice-message-2026-12-06-153012.webm', voice })).toBe('[Voice message (0:12)]');
        expect(describeRemovedContent({ type: 'card', text: '' })).toBe('[A card message]');
        for (const t of ['edit', 'delete', 'reaction', 'system']) expect(describeRemovedContent({ type: t })).toBeNull();
        expect(describeRemovedContent(null)).toBeNull();
        expect(describeRemovedContent('text')).toBeNull();
    });
});

describe('retention and the member-facing words', () => {
    it('parses only 7, 30 or 90 days (anything else falls back to 30), and an unrecognised answer is "not covered"', () => {
        for (const d of [7, 30, 90]) expect(parseModCopyStatus({ covered: true, retention_days: d, copy_to_channel_id: null }).retention_days).toBe(d);
        expect(parseModCopyStatus({ covered: true, retention_days: 14 }).retention_days).toBe(30);
        expect(parseModCopyStatus({ covered: 'yes' })).toEqual(NOT_COVERED);
        expect(parseModCopyStatus(null)).toEqual(NOT_COVERED);
        expect(parseModCopyStatus({ covered: true, retention_days: 7, copy_to_channel_id: 5 }).copy_to_channel_id).toBeNull();
    });
    it('the chip says exactly what the decision says, and the detail states the retention and that own deletes are not copied', () => {
        expect(MOD_COPY_CHIP_TEXT).toBe('Moderators keep a copy of messages they remove');
        expect(modCopyDetail(90)).toMatch(/90 days/);
        expect(modCopyDetail(7)).toMatch(/7 days/);
        expect(modCopyDetail(30)).toMatch(/delete yourself and edits you make are never copied/);
        expect(modCopyDetail(null)).not.toMatch(/null/);
    });
});

describe('fetchModCopyStatus', () => {
    beforeEach(() => resetModCopyStatusCache());
    it('asks the API once per channel inside the cache window, and again after it', async () => {
        const get = vi.fn(async (_url: string, _token: string) => ({ covered: true, retention_days: 7, copy_to_channel_id: MODLOG }));
        let t = 1_000;
        expect((await fetchModCopyStatus('ch-1', 'tok', get, () => t)).retention_days).toBe(7);
        await fetchModCopyStatus('ch-1', 'tok', get, () => t + 1000);
        expect(get).toHaveBeenCalledTimes(1);
        t += 6 * 60_000;
        await fetchModCopyStatus('ch-1', 'tok', get, () => t);
        expect(get).toHaveBeenCalledTimes(2);
        expect(String(get.mock.calls[0][0])).toContain('/channels/ch-1/mod-copy');
    });
    it('a failure (offline, old API, 403) is NOT covered and is not cached, so a later try can succeed', async () => {
        const get = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ covered: true, retention_days: 30, copy_to_channel_id: null });
        expect(await fetchModCopyStatus('ch-2', 'tok', get)).toEqual(NOT_COVERED);
        expect((await fetchModCopyStatus('ch-2', 'tok', get)).covered).toBe(true);
    });
    it('invalidating after the owner changes the setting makes the next read go to the server', async () => {
        const get = vi.fn(async () => ({ covered: false }));
        await fetchModCopyStatus('ch-3', 'tok', get);
        invalidateModCopyStatus('ch-3');
        await fetchModCopyStatus('ch-3', 'tok', get);
        expect(get).toHaveBeenCalledTimes(2);
    });
});


describe('the first copy in a mod log that has no key yet (nobody ever posted there)', () => {
    /** A device whose key store is empty until `ensureKey` installs one, like the real channel-key path. */
    function keylessDevice(ensure: 'installs' | 'rejects') {
        let held = false;
        const order: string[] = [];
        const { deps, calls } = fakeDeps({
            encrypt: async (json, channelId) => {
                order.push('encrypt');
                if (!held) throw new Error('No key for channel');
                calls.encrypt.push({ json, channelId });
                return { epoch: 1, nonce_b64: 'bm9uY2U=', ciphertext_b64: Buffer.from(json).reverse().toString('base64'), signature_b64: 'c2ln' };
            },
            ensureKey: async () => { order.push('ensureKey'); if (ensure === 'rejects') throw new Error('not ready'); held = true; },
        });
        return { deps, calls, order };
    }
    it('mints/requests the key FIRST and then writes the copy (it used to fail on the missing key)', async () => {
        const d = keylessDevice('installs');
        const r = await copyRemovedMessageDetailed(args(), d.deps);
        expect(r).toEqual({ outcome: 'saved' });
        expect(d.order).toEqual(['ensureKey', 'encrypt']);
        expect(d.calls.post).toHaveLength(1);
        expect(d.calls.post[0].channelId).toBe(MODLOG);
        expect(d.calls.post[0].body.mod_log_copy).toBe(true);
    });
    it('when the key cannot be had it fails with a reason and writes NOTHING (no encrypt, no post, no plaintext)', async () => {
        const d = keylessDevice('rejects');
        const r = await copyRemovedMessageDetailed(args(), d.deps);
        expect(r).toEqual({ outcome: 'failed', reason: 'no_key' });
        expect(d.order).toEqual(['ensureKey']);
        expect(d.calls.encrypt).toHaveLength(0);
        expect(d.calls.post).toHaveLength(0);
        expect(await copyRemovedMessage(args(), keylessDevice('rejects').deps)).toBe('failed');
    });
    it('a rule that says skip never touches the key machinery', async () => {
        const ensureKey = vi.fn(async () => undefined);
        const { deps } = fakeDeps({ ensureKey });
        expect(await copyRemovedMessageDetailed(args({ facts: facts({ isOwnMessage: true }) }), deps)).toEqual({ outcome: 'skipped' });
        expect(await copyRemovedMessageDetailed(args({ content: { type: 'reaction' } }), deps)).toEqual({ outcome: 'skipped' });
        expect(ensureKey).not.toHaveBeenCalled();
    });
    it('classifies a failed write: 403 refused, other statuses and network errors unreachable, anything else unknown', async () => {
        const mk = (e: unknown) => fakeDeps({ post: async () => { throw e; } }).deps;
        expect(await copyRemovedMessageDetailed(args(), mk({ response: { status: 403 } }))).toEqual({ outcome: 'failed', reason: 'rejected' });
        expect(await copyRemovedMessageDetailed(args(), mk({ response: { status: 502 } }))).toEqual({ outcome: 'failed', reason: 'unreachable' });
        expect(await copyRemovedMessageDetailed(args(), mk({ code: 'ERR_NETWORK' }))).toEqual({ outcome: 'failed', reason: 'unreachable' });
        expect(await copyRemovedMessageDetailed(args(), mk(new Error('x')))).toEqual({ outcome: 'failed', reason: 'unknown' });
    });
    it('the notice reads "The removed message couldn’t be copied to the mod log: <reason>" and never contains message text', () => {
        for (const r of ['no_key', 'rejected', 'unreachable', 'unknown'] as const) {
            const t = describeCopyFailure(r);
            expect(t.startsWith('The removed message couldn’t be copied to the mod log: ')).toBe(true);
            expect(t.length).toBeGreaterThan(70);
        }
    });
    it('INVARIANT M1 holds with the key step: the server-bound body is still ciphertext only', async () => {
        const d = keylessDevice('installs');
        await copyRemovedMessageDetailed(args({ content: { type: 'text', text: 'SECRET-WORDS-123' } }), d.deps);
        expect(JSON.stringify(d.calls.post[0].body)).not.toContain('SECRET-WORDS-123');
    });
});
