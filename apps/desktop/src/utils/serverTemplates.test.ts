import { describe, expect, it, vi } from 'vitest';
import {
    DEFAULT_TEMPLATE_TEXT, TEMPLATE_MAX_CHARS, TemplateCache, loadTemplate, pickVariant, previewTemplate, renderTemplate, saveTemplate, templateProblem, type TemplateIo,
} from './serverTemplates';
import type { PolicyRow } from './rules/policyLists';

const SERVER = '11111111-1111-4111-8111-111111111111';
const CHANNEL = '22222222-2222-4222-8222-222222222222';

/** A fake policy channel: "encryption" is base64 so the test can prove the server-side row never holds the plain words. */
function fake(over: Partial<TemplateIo> = {}) {
    const rows = new Map<string, PolicyRow>();
    let n = 0;
    const io: TemplateIo = {
        crypto: {
            async encrypt(json) { return { epoch: 1, nonce_b64: 'n', ciphertext_b64: Buffer.from(json).toString('base64'), signature_b64: 's' }; },
            async decrypt(row) { return Buffer.from(row.ciphertext_b64, 'base64').toString('utf8'); },
        },
        ensurePolicyChannel: async () => ({ channel_id: CHANNEL }),
        ensurePolicyKey: async () => undefined,
        async postPolicyMessage(_c, enc) { const id = `m${++n}`; rows.set(id, { id, ...enc }); return { id }; },
        async fetchRow(_c, id) { return rows.get(id) ?? null; },
        ...over,
    };
    return { io, rows };
}

describe('renderTemplate', () => {
    it('fills the closed list of variables', () => {
        expect(renderTemplate('Hi {user}, welcome to {server}. Try {channel} as {role}.', { user: 'Wren', server: 'Game night', channel: '#general', role: 'Regular' }))
            .toBe('Hi Wren, welcome to Game night. Try #general as Regular.');
    });
    it('uses a neutral word for a missing value, never "undefined"', () => {
        expect(renderTemplate('Hi {user}!', {})).toBe('Hi a new member!');
        expect(renderTemplate('Hi {user}!', { user: '   ' })).toBe('Hi a new member!');
    });
    it('leaves unknown braces exactly as typed so a typo is visible', () => {
        expect(renderTemplate('Hi {usr} {user}', { user: 'A' })).toBe('Hi {usr} A');
    });
    it('does not execute or expand a value that itself contains braces', () => {
        expect(renderTemplate('{user}', { user: '{server}', server: 'X' })).toBe('{server}');
    });
    it('every starter wording previews without a leftover variable', () => {
        for (const t of Object.values(DEFAULT_TEMPLATE_TEXT).filter(Boolean)) expect(previewTemplate(t)).not.toMatch(/[{}]/);
    });
});

describe('templateProblem', () => {
    it('refuses empty, blank, non-string and over-long text', () => {
        expect(templateProblem('')).toBeTruthy();
        expect(templateProblem('   ')).toBeTruthy();
        expect(templateProblem(5)).toBeTruthy();
        expect(templateProblem('x'.repeat(TEMPLATE_MAX_CHARS + 1))).toBeTruthy();
        expect(templateProblem('x'.repeat(TEMPLATE_MAX_CHARS))).toBeNull();
    });
});

describe('pickVariant', () => {
    it('is stable per member, spreads across wordings and handles none', () => {
        const ids = ['a', 'b', 'c'];
        expect(pickVariant(ids, 'user-1')).toBe(pickVariant(ids, 'user-1'));
        const seen = new Set(Array.from({ length: 60 }, (_, i) => pickVariant(ids, `user-${i}`)));
        expect(seen.size).toBe(3);
        expect(pickVariant([], 'x')).toBeNull();
    });
});

describe('saveTemplate / loadTemplate round trip', () => {
    it('stores ciphertext only and reads the same words back', async () => {
        const { io, rows } = fake();
        const saved = await saveTemplate(io, SERVER, 'welcome', '  Welcome, {user}!  ');
        expect(saved).toEqual({ ok: true, id: 'm1' });
        expect(rows.get('m1')!.ciphertext_b64).not.toContain('Welcome');
        expect(JSON.stringify(rows.get('m1'))).not.toContain('Welcome, {user}');
        expect(await loadTemplate(io, SERVER, CHANNEL, 'm1', 'welcome')).toEqual({ kind: 'ok', text: 'Welcome, {user}!' });
    });

    it('refuses an invalid text without touching the network', async () => {
        const { io } = fake();
        const post = vi.spyOn(io, 'postPolicyMessage');
        const r = await saveTemplate(io, SERVER, 'welcome', ' ');
        expect(r).toMatchObject({ ok: false, code: 'invalid' });
        expect(post).not.toHaveBeenCalled();
    });

    it('reports keys-still-syncing when the policy key cannot be had, and a generic error when the post fails', async () => {
        expect(await saveTemplate(fake({ ensurePolicyKey: async () => { throw new Error('no key'); } }).io, SERVER, 'welcome', 'hi')).toMatchObject({ ok: false, code: 'keys' });
        expect(await saveTemplate(fake({ postPolicyMessage: async () => { throw new Error('500'); } }).io, SERVER, 'welcome', 'hi')).toMatchObject({ ok: false, code: 'error' });
    });

    it('refuses a post answer that is not a short id', async () => {
        expect(await saveTemplate(fake({ postPolicyMessage: async () => ({ id: 'a b' }) }).io, SERVER, 'welcome', 'hi')).toMatchObject({ ok: false, code: 'error' });
    });
});

describe('loadTemplate refuses what it was not meant to show', () => {
    const put = async (body: unknown) => {
        const f = fake();
        f.rows.set('x', { id: 'x', epoch: 1, nonce_b64: 'n', signature_b64: 's', ciphertext_b64: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)).toString('base64') });
        return f.io;
    };
    const good = { schema: 'cipherline.template/v1', server_id: SERVER, kind: 'welcome', text: 'hi' };

    it('another server, another schema, another kind, bad json, bad text', async () => {
        expect((await loadTemplate(await put({ ...good, server_id: '33333333-3333-4333-8333-333333333333' }), SERVER, CHANNEL, 'x')).kind).toBe('mismatch');
        expect((await loadTemplate(await put({ ...good, schema: 'cipherline.ruleset.lists/v1' }), SERVER, CHANNEL, 'x')).kind).toBe('mismatch');
        expect((await loadTemplate(await put(good), SERVER, CHANNEL, 'x', 'level_up')).kind).toBe('mismatch');
        expect((await loadTemplate(await put('not json'), SERVER, CHANNEL, 'x')).kind).toBe('mismatch');
        expect((await loadTemplate(await put({ ...good, text: 5 }), SERVER, CHANNEL, 'x')).kind).toBe('mismatch');
        expect((await loadTemplate(await put({ ...good, kind: 'evil' }), SERVER, CHANNEL, 'x')).kind).toBe('mismatch');
    });
    it('a missing row, a deleted row and a decrypt failure are "unavailable" (try later), not a refusal', async () => {
        const f = fake();
        expect((await loadTemplate(f.io, SERVER, CHANNEL, 'nope')).kind).toBe('unavailable');
        f.rows.set('d', { id: 'd', epoch: 1, nonce_b64: 'n', signature_b64: 's', ciphertext_b64: 'x', deleted: true });
        expect((await loadTemplate(f.io, SERVER, CHANNEL, 'd')).kind).toBe('unavailable');
        f.rows.set('k', { id: 'k', epoch: 1, nonce_b64: 'n', signature_b64: 's', ciphertext_b64: 'x' });
        const bad = fake({ fetchRow: async () => f.rows.get('k') ?? null, crypto: { encrypt: f.io.crypto.encrypt, decrypt: async () => { throw new Error('key'); } } });
        expect((await loadTemplate(bad.io, SERVER, CHANNEL, 'k')).kind).toBe('unavailable');
        expect((await loadTemplate(fake({ fetchRow: async () => { throw new Error('net'); } }).io, SERVER, CHANNEL, 'k')).kind).toBe('unavailable');
    });
});

describe('TemplateCache', () => {
    it('reads each id once, shares an in-flight read, and does not cache a failure', async () => {
        const { io } = fake();
        const saved = await saveTemplate(io, SERVER, 'welcome', 'hello');
        if (!saved.ok) throw new Error('setup');
        const spy = vi.spyOn(io, 'fetchRow');
        const c = new TemplateCache();
        const [a, b] = await Promise.all([c.load(io, SERVER, CHANNEL, saved.id), c.load(io, SERVER, CHANNEL, saved.id)]);
        expect(a).toEqual(b);
        await c.load(io, SERVER, CHANNEL, saved.id);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(c.get(SERVER, saved.id)).toBe('hello');
        await c.load(io, SERVER, CHANNEL, 'missing');
        await c.load(io, SERVER, CHANNEL, 'missing');
        expect(spy).toHaveBeenCalledTimes(3);
    });
    it('keeps at most `max` entries', async () => {
        const { io } = fake();
        const c = new TemplateCache(2);
        const ids: string[] = [];
        for (let i = 0; i < 3; i++) { const s = await saveTemplate(io, SERVER, 'welcome', `t${i}`); if (s.ok) { ids.push(s.id); await c.load(io, SERVER, CHANNEL, s.id); } }
        expect(c.get(SERVER, ids[0])).toBeUndefined();
        expect(c.get(SERVER, ids[2])).toBe('t2');
    });
});
