import { createDecipheriv } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
    BRIDGE_METHODS, InboxChainError, buildFileAad, buildInboxAad, buildReasonAad, buildShareAad, certHash, eventAllowed, forbiddenFieldsInBridge, fromHex,
    inboxSigningDigest, keyCode, openTopicBody, padded, paramByteLimit, parseRequest, resultByteLimit, signingDigest, topicFlags, topicSealedBody, toHex,
    validateManifest, verifyChain, type ReasonContext, type ShareContext, type SubmissionContext,
} from '../index';
import { edVerify, gcmOpen } from '../vectors/reference.mjs';
import v from '../vectors/inbox-v1.json';

const b64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
const verify = (ik: string, digest: Uint8Array, sig: string) => edVerify(b64(ik), digest, b64(sig));
const ctx = { c: v.channel_id, i: v.install_id };

describe('inbox certificate chain (contract §16.4)', () => {
    it.each(v.chain_cases)('$name -> $expect', (c) => {
        const run = () => verifyChain(c.chain, ctx, verify, b64, (c as { pin?: { n: number; hash: string } }).pin);
        if (c.expect === 'ok') {
            const out = run();
            expect(out.hash).toBe(certHash(c.chain[c.chain.length - 1].cert));
            expect(out.resets).toEqual((c as { resets?: number[] }).resets ?? []);
        } else {
            let reason = '';
            try { run(); } catch (e) { reason = (e as InboxChainError).reason; }
            expect(reason).toBe(c.expect);
        }
    });
    it('keeps the public key hash of every generation and spells the key code in digits', () => {
        const out = verifyChain(v.good_chain, ctx, verify, b64);
        expect(v.form_keys.map((k) => out.pubs.get(k.generation))).toEqual(v.form_keys.map((k) => k.pub_hash));
        expect(keyCode(out.hash)).toMatch(/^\d{4}( \d{4}){4}$/);
    });
});

describe('inbox records reproduce the reference byte for byte', () => {
    const s = v.submission;
    it('submission: AAD, padded plaintext, signing digest', () => {
        expect(toHex(buildInboxAad(s.ctx as SubmissionContext))).toBe(s.aad_hex);
        const p = padded({ body: s.body, files: s.files, h: s.h }, 4096);
        expect(p.length % 4096).toBe(0);
        expect(toHex(p)).toBe(s.plaintext_hex);
        expect(toHex(inboxSigningDigest(fromHex(s.aad_hex), fromHex(s.nonce_hex), fromHex(s.ct_hex), fromHex(s.w_hex)))).toBe(s.digest_hex);
    });
    it('a short and a longer answer seal to the same size', () => {
        expect(padded({ body: { a: 'no' }, files: [] }, 4096).length).toBe(padded({ body: { a: 'yes, very much so' }, files: [] }, 4096).length);
    });
    it('share, file and reason AADs', () => {
        expect(toHex(buildShareAad(v.share.ctx as ShareContext))).toBe(v.share.aad_hex);
        const sc = s.ctx;
        expect(toHex(buildFileAad({ install_id: sc.install_id, box: sc.box, file_id: v.file.file_id, author_user_id: sc.author_user_id, author_device_id: sc.author_device_id }))).toBe(v.file.aad_hex);
        expect(toHex(buildReasonAad(v.reason.ctx as ReasonContext))).toBe(v.reason.aad_hex);
        expect(toHex(padded({ reason: v.reason.text }, 1024))).toBe(v.reason.plaintext_hex);
        expect(signingDigest(fromHex(v.reason.aad_hex), fromHex(v.reason.nonce_hex), fromHex(v.reason.ct_hex))).toHaveLength(32);
    });
    it.each(v.open_fail)('a submission does not open under $name', (c) => {
        expect(gcmOpen(fromHex(s.key_hex), fromHex(s.nonce_hex), fromHex(s.ct_hex), buildInboxAad(c.ctx as SubmissionContext))).toBeNull();
    });
    it('opens under its own context', () => {
        const d = createDecipheriv('aes-256-gcm', fromHex(s.key_hex), fromHex(s.nonce_hex));
        const ct = fromHex(s.ct_hex);
        d.setAAD(buildInboxAad(s.ctx as SubmissionContext));
        d.setAuthTag(ct.subarray(ct.length - 16));
        expect(JSON.parse(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString()).body).toEqual(s.body);
    });
});

describe('topic bodies (contract §16.2)', () => {
    const flags = { as: 'posts.create', card: true };
    it('round-trips and ignores false and absent alike', () => {
        const sealed = topicSealedBody({ sv: 1, t: 'x' }, { ...flags, reply: false });
        expect(sealed.f).toEqual(flags);
        expect(openTopicBody('post', sealed, { ...flags, reply: false })).toEqual({ body: { sv: 1, t: 'x' }, flags });
    });
    it('drops an event whose server flags differ from the sealed ones, and host-only types', () => {
        const sealed = topicSealedBody({ sv: 1 }, flags);
        expect(openTopicBody('post', sealed, { as: 'posts.moderate', card: true })).toBeNull();
        expect(openTopicBody('post', sealed, { ...flags, reply: true })).toBeNull();
        expect(openTopicBody('post', sealed, { ...flags, replaces: 3 })).toBeNull();
        expect(openTopicBody('cl.redacted', sealed, flags)).toBeNull();
        expect(openTopicBody('post', { sv: 1 }, {})).toBeNull();
        expect(topicFlags({ replaces: 0, as: '' })).toEqual({});
    });
});

const manifest = (over: Record<string, unknown>) => ({
    manifest_version: 1, id: 'cl.forms', name: 'Forms', version: '1.0.0', description: 'Forms', icon: 'icon.png', age_rating: '13+',
    kind: 'on_device', bridge: 1, entry: 'index.html', platforms: ['desktop'], sessions: { shared: true }, layouts: ['center'],
    capabilities: ['inbox', 'topics'],
    actions: [{ id: 'forms.read', label: 'Read answers', default: 'managers' }, { id: 'forms.manage', label: 'Manage forms', default: 'managers' }],
    topics: { moderate_action: 'forms.manage' }, inbox: { read_action: 'forms.read', manage_action: 'forms.manage', max_files: 2 },
    ...over,
});

describe('manifest (contract §16.1)', () => {
    const errors = (m: unknown) => { const r = validateManifest(m); return r.ok ? '' : r.errors.join(' | '); };
    it('accepts both blocks', () => expect(errors(manifest({}))).toBe(''));
    it.each([
        ['capability without block', { inbox: undefined }, /requires a inbox declaration/],
        ['block without capability', { capabilities: ['topics'] }, /requires the "inbox" capability/],
        ['undeclared action', { topics: { moderate_action: 'nope.x' } }, /topics\.moderate_action/],
        ['unknown field', { inbox: { read_action: 'forms.read', manage_action: 'forms.manage', anonymous: true } }, /unknown field/],
        ['too many files', { inbox: { read_action: 'forms.read', manage_action: 'forms.manage', max_files: 6 } }, /max_files/],
        ['connected app', { kind: 'connected', domains: ['example.com'] }, /only for apps of kind "on_device"/],
        ['no shared session', { sessions: { shared: false, private: { min: 2, max: 2, spectators: false } } }, /needs a shared session/],
    ])('refuses: %s', (_n, over, re) => expect(errors(manifest(over))).toMatch(re));
});

describe('bridge (contract §16.6, §16.9)', () => {
    it('has every method behind its capability and no key-like field in any result', () => {
        for (const [m, spec] of Object.entries(BRIDGE_METHODS)) {
            if (m.startsWith('topic.')) expect(spec.needs).toBe('topics');
            if (m.startsWith('inbox.')) expect(spec.needs).toBe('inbox');
        }
        expect(forbiddenFieldsInBridge()).toEqual([]);
        expect(eventAllowed('topic.changed', ['inbox'])).toBe(false);
        expect(eventAllowed('inbox.changed', ['inbox'])).toBe(true);
    });
    it('lets a snapshot through at its own size and still caps everything else', () => {
        const big = (m: string, n: number) => parseRequest({ v: 1, id: 1, m, p: { upto_seq: 1, state: { sv: 1, x: 'a'.repeat(n) } } });
        expect(big('state.snapshot', 700 * 1024).ok).toBe(true);
        expect(big('state.snapshot', 1200 * 1024)).toMatchObject({ ok: false, code: 'MINIAPP_TOO_LARGE' });
        expect(big('prefs.set', 300 * 1024)).toMatchObject({ ok: false, code: 'MINIAPP_TOO_LARGE' });
        expect(paramByteLimit('topic.append')).toBe(256 * 1024);
        expect(resultByteLimit('state.load')).toBe(32 * 1024 * 1024);
        expect(resultByteLimit('inbox.list')).toBe(4 * 1024 * 1024);
    });
});
