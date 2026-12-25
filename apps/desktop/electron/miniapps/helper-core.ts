/**
 * The member side of the helper connection (contract §37.1) in the main process: a Node-crypto port of
 * `packages/bot-protocol/src/helper.ts` for what a member device does, checked against its vectors (helper-core.test.ts).
 *
 * The renderer never sees a channel key, this device's identity key, a helper's `hk` or the reply key of a call. It hands
 * over envelopes and gets back plain values or envelopes to send.
 */
import crypto from 'node:crypto';
import {
    b64decode, b64encode, b64urlEncode, canonicalJson, hkdf32, lp, parseJsonStrict, utf8Encode, x25519Public, x25519Shared,
} from '../app-crypto';
import { MiniappHostError } from './errors';
import { HELPER_WORDS } from './helper-words';

const LABEL = 'cipherline/helper/v1/';
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_RE = /^([0-9A-HJKMNP-TV-Z]{8})([0-9A-HJKMNP-TV-Z]{8})([0-9A-HJKMNP-TV-Z]{16})$/;

export interface HelperCoreDeps {
    getChannelKey: (channelId: string, epoch: number) => Buffer | null;
    /** Ed25519 over the bytes with this device's identity key. */
    sign: (bytes: Buffer) => Buffer | null;
    identityPub: () => string | null;
    /** Where the helpers' pinned keys are remembered (secure store). */
    store: { get(k: string): string | undefined | null; set(k: string, v: string): void };
    now?: () => number;
}

const bad = (what: string): never => { throw new MiniappHostError('MINIAPP_BAD_INPUT', what); };
const L = (x: string): Buffer => lp(LABEL + x);
const join = (label: string, fields: (string | Uint8Array)[]): Buffer => Buffer.concat([L(label), ...fields.map((f) => lp(f))]);
const sha256 = (b: Uint8Array): Buffer => crypto.createHash('sha256').update(b).digest();
const hmac = (k: Uint8Array, m: Uint8Array): Buffer => crypto.createHmac('sha256', k).update(m).digest();
const signedBytes = (aad: Buffer, nonce: Buffer, ct: Buffer): Buffer => Buffer.concat([L('sig'), aad, lp(nonce), lp(ct)]);
const macBytes = (label: string, aad: Buffer, nonce: Buffer, ct: Buffer): Buffer => Buffer.concat([L(`mac/${label}`), aad, lp(nonce), lp(ct)]);
const SPKI_ED = Buffer.from('302a300506032b6570032100', 'hex');
const verify = (pubB64: string, msg: Buffer, sig: Buffer): boolean => {
    const pub = b64decode(pubB64, 32);
    return sig.length === 64 && crypto.verify(null, msg, crypto.createPublicKey({ key: Buffer.concat([SPKI_ED, pub]), format: 'der', type: 'spki' }), sig);
};
function gcmSeal(key: Buffer, nonce: Buffer, aad: Buffer, pt: Uint8Array): Buffer {
    const c = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
    c.setAAD(aad);
    return Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]);
}
function gcmOpen(key: Buffer, nonce: Buffer, aad: Buffer, sealed: Buffer): Buffer {
    if (nonce.length !== 12 || sealed.length < 16) return bad('sealed');
    const d = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
    d.setAAD(aad);
    d.setAuthTag(sealed.subarray(sealed.length - 16));
    try { return Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]); } catch { return bad('does not open'); }
}

// ── shapes (as in bot-protocol/src/helper.ts) ───────────────────────────────

export interface PairCode { pairing: string; pass: string; secret: string }
export interface Envelope { v: 1; epk: string; nonce: string; ct: string; sig: string }
export interface InboxRef { epoch: number; pub: string }
export interface CallRoute { install_id: string; helper_id: string; member: string; device_id: string; name: string; idem: string }
export interface PostRoute { install_id: string; helper_id: string; channel_id: string; epoch: number; kind: 'event' | 'state' | 'notice'; name: string }
export interface ChannelCtx { channel_id: string; install_id: string; helper_id: string; epoch: number; user_id: string; device_id: string }
export interface SealedChannel { epoch: number; nonce: string; ct: string; sig: string }
export interface HelperRecord { name: string; sign_pub: string; box_pub: string; hk: string; inbox_epoch: number }

export function parsePairCode(text: string): PairCode | null {
    const m = CODE_RE.exec(text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1'));
    return m ? { pairing: m[1]!, pass: m[2]!, secret: m[3]! } : null;
}
export const formatPairCode = (c: PairCode): string => `${c.pairing}-${c.pass}-${c.secret.slice(0, 8)}-${c.secret.slice(8)}`;
export const passHash = (pairing: string, pass: string): string => b64encode(sha256(join('pass', [pairing, pass])));
const pairMac = (secret: string, pairing: string, signPub: Buffer, boxPub: Buffer, plugins: readonly string[]): Buffer =>
    hmac(utf8Encode(secret), join('mac/pair', [pairing, signPub, boxPub, plugins.join(',')]));

export function checkWords(code: PairCode, signPub: string, boxPub: string): string[] {
    const h = sha256(join('words', [code.pairing, code.pass, code.secret, b64decode(signPub, 32), b64decode(boxPub, 32)]));
    return [0, 1, 2, 3, 4].map((i) => HELPER_WORDS[h[i]!]!);
}

// ── sealing to a public key (ECIES-1 with the helper labels) ────────────────

function sealTo(purpose: string, recipientPub: Buffer, aadOf: (epk: Buffer) => Buffer, plaintext: Buffer) {
    const e = crypto.randomBytes(32);
    const epk = x25519Public(e);
    const key = hkdf32(x25519Shared(e, recipientPub), Buffer.alloc(0), join(`key/${purpose}`, [epk, recipientPub]));
    const nonce = crypto.randomBytes(12);
    const aad = aadOf(epk);
    const ct = gcmSeal(key, nonce, aad, plaintext);
    e.fill(0); key.fill(0);
    return { epk, nonce, ct, aad };
}
const plain = (payload: Record<string, unknown>, binding: Record<string, unknown>): Buffer =>
    utf8Encode(JSON.stringify({ ...(JSON.parse(JSON.stringify(payload)) as object), _bp: binding }));
function unplain(bytes: Buffer): { payload: Record<string, unknown>; iat: number } {
    const parsed = parseJsonStrict(bytes) as Record<string, unknown> & { _bp?: { iat?: unknown } };
    const { _bp, ...payload } = parsed;
    if (!_bp || !Number.isSafeInteger(_bp.iat)) return bad('binding');
    return { payload, iat: _bp.iat as number };
}

export class HelperCore {
    /** Helper id → what its record says. Only records that verified get here. */
    private readonly records = new Map<string, HelperRecord & { install_id: string }>();
    /** jti → the reply key of a call this device made. */
    private readonly replies = new Map<string, { key: string; helper_id: string; install_id: string }>();

    constructor(private readonly d: HelperCoreDeps) {}

    private now(): number { return this.d.now?.() ?? Date.now(); }
    private identity(): string { return this.d.identityPub() ?? bad('no device identity'); }
    private sign(bytes: Buffer): Buffer { return this.d.sign(bytes) ?? bad('no device identity'); }
    private envelope(s: { epk: Buffer; nonce: Buffer; ct: Buffer; aad: Buffer }): Envelope {
        return { v: 1, epk: b64encode(s.epk), nonce: b64encode(s.nonce), ct: b64encode(s.ct), sig: b64encode(this.sign(signedBytes(s.aad, s.nonce, s.ct))) };
    }
    private binding(withSender: boolean): Record<string, unknown> {
        return { iat: this.now(), jti: b64encode(crypto.randomBytes(16)), ...(withSender ? { sp: this.identity() } : {}) };
    }
    private channelKey(channelId: string, epoch: number): Buffer {
        const k = this.d.getChannelKey(channelId, epoch);
        if (!k) throw new MiniappHostError('MINIAPP_NO_KEY', 'no key for that channel');
        return k;
    }
    private record(helperId: string) { return this.records.get(helperId) ?? bad('this helper is not checked yet'); }

    // ── pairing ──

    newCode(): { code: string; pairing: string; pass_hash: string } {
        const r = crypto.randomBytes(32);
        const s = Array.from(r, (b) => CODE_ALPHABET[b & 31]).join('');
        const c = { pairing: s.slice(0, 8), pass: s.slice(8, 16), secret: s.slice(16) };
        return { code: formatPairCode(c), pairing: c.pairing, pass_hash: passHash(c.pairing, c.pass) };
    }

    /** The helper's keys as the server passed them on: `ok` only when the code's secret made their mac. */
    checkPairing(a: { code: string; sign_pub: string; box_pub: string; plugins: string[]; mac: string }): { ok: boolean; words: string[] } {
        const c = parsePairCode(a.code) ?? bad('code');
        const want = pairMac(c.secret, c.pairing, b64decode(a.sign_pub, 32), b64decode(a.box_pub, 32), a.plugins);
        const got = b64decode(a.mac, 32);
        if (!crypto.timingSafeEqual(want, got)) return { ok: false, words: [] };
        return { ok: true, words: checkWords(c, a.sign_pub, a.box_pub) };
    }

    /** The record every member's device reads, and the welcome only the helper opens. */
    confirm(a: {
        code: string; sign_pub: string; box_pub: string; plugins: string[]; mac: string;
        ctx: ChannelCtx; name: string; tier: string;
    }): { record: SealedChannel; welcome: Envelope & { mac: string } } {
        if (!this.checkPairing(a).ok) return bad('these keys did not come from the helper');
        const c = parsePairCode(a.code)!;
        const { ctx } = a;
        const K = this.channelKey(ctx.channel_id, ctx.epoch);
        const secret = hkdf32(K, utf8Encode(ctx.channel_id), utf8Encode(`cipherline/channel-inbox/v1/channel/${ctx.epoch}`));
        const inbox = { epoch: ctx.epoch, pub: b64encode(x25519Public(secret)) };
        secret.fill(0);
        const hk = crypto.randomBytes(32);
        const rec: HelperRecord = { name: a.name, sign_pub: a.sign_pub, box_pub: a.box_pub, hk: b64encode(hk), inbox_epoch: ctx.epoch };
        const record = this.sealForChannel('record', rec, ctx);
        const welcome = { helper_id: ctx.helper_id, install_id: ctx.install_id, channel_id: ctx.channel_id, name: a.name, tier: a.tier, hk: b64encode(hk), inbox };
        const s = sealTo('welcome', b64decode(a.box_pub, 32), (epk) => join('aad/welcome', [c.pairing, epk]), plain(welcome, this.binding(true)));
        const mac = hmac(utf8Encode(c.secret), macBytes('welcome', s.aad, s.nonce, s.ct));
        this.records.set(ctx.helper_id, { ...rec, install_id: ctx.install_id });
        this.pin(ctx.helper_id, rec);
        return { record, welcome: { ...this.envelope(s), mac: b64encode(mac) } };
    }

    // ── the record ──

    private pin(helperId: string, r: HelperRecord): void {
        const key = `helper_pin_${helperId}`;
        const keys = `${r.sign_pub}|${r.box_pub}`;
        const seen = this.d.store.get(key);
        if (seen && seen !== keys) throw new MiniappHostError('MINIAPP_BAD_RECORD', 'this helper’s keys changed');
        if (!seen) this.d.store.set(key, keys);
    }

    openRecord(a: { ctx: ChannelCtx; record: SealedChannel; author_pub: string }): { name: string; sign_pub: string; inbox_epoch: number } {
        const r = this.openFromChannel('record', a.record, a.ctx, a.author_pub) as HelperRecord;
        if (typeof r?.name !== 'string' || typeof r.sign_pub !== 'string' || typeof r.box_pub !== 'string' || typeof r.hk !== 'string') return bad('record');
        this.pin(a.ctx.helper_id, r);
        this.records.set(a.ctx.helper_id, { ...r, install_id: a.ctx.install_id });
        return { name: r.name.slice(0, 64), sign_pub: r.sign_pub, inbox_epoch: a.record.epoch };
    }

    /** A manager's device after a key change, or to rename: the same keys under the current channel key, and the new box for the helper. */
    reseal(a: { ctx: ChannelCtx; name?: string }): { record: SealedChannel; rekey: Envelope & { mac: string; epoch: number } } {
        const r = this.record(a.ctx.helper_id);
        if (r.install_id !== a.ctx.install_id) return bad('install');
        const { install_id: _, ...rest } = r;
        const next: HelperRecord = { ...rest, name: a.name ?? r.name, inbox_epoch: a.ctx.epoch };
        const record = this.sealForChannel('record', next, a.ctx);
        const K = this.channelKey(a.ctx.channel_id, a.ctx.epoch);
        const secret = hkdf32(K, utf8Encode(a.ctx.channel_id), utf8Encode(`cipherline/channel-inbox/v1/channel/${a.ctx.epoch}`));
        const inbox = { epoch: a.ctx.epoch, pub: b64encode(x25519Public(secret)) };
        secret.fill(0);
        const s = sealTo('rekey', b64decode(r.box_pub, 32), (epk) => join('aad/rekey', [a.ctx.install_id, a.ctx.helper_id, String(a.ctx.epoch), epk]), plain({ inbox }, this.binding(true)));
        const mac = hmac(b64decode(r.hk, 32), macBytes('rekey', s.aad, s.nonce, s.ct));
        this.records.set(a.ctx.helper_id, { ...next, install_id: a.ctx.install_id });
        return { record, rekey: { ...this.envelope(s), mac: b64encode(mac), epoch: a.ctx.epoch } };
    }

    // ── calls ──

    sealCall(a: { route: CallRoute; args: unknown }): { sealed: Envelope & { mac: string; device_id: string }; jti: string } {
        const r = this.record(a.route.helper_id);
        if (r.install_id !== a.route.install_id) return bad('install');
        const reply_key = b64encode(crypto.randomBytes(32));
        const binding = this.binding(true);
        const x = a.route;
        const s = sealTo('call', b64decode(r.box_pub, 32), (epk) => join('aad/call', [x.install_id, x.helper_id, x.member, x.device_id, x.name, x.idem, epk]),
            plain({ args: a.args ?? null, reply_key }, binding));
        const mac = hmac(b64decode(r.hk, 32), macBytes('call', s.aad, s.nonce, s.ct));
        const jti = binding.jti as string;
        this.replies.set(jti, { key: reply_key, helper_id: x.helper_id, install_id: x.install_id });
        if (this.replies.size > 500) this.replies.delete(this.replies.keys().next().value!);
        return { sealed: { ...this.envelope(s), mac: b64encode(mac), device_id: x.device_id }, jti };
    }

    openReply(a: { jti: string; reply: { v: 1; nonce: string; ct: string; sig: string }; use?: 'reply' | 'job' }): Record<string, unknown> {
        const call = this.replies.get(a.jti) ?? bad('not a call of this device');
        const r = this.record(call.helper_id);
        const use = a.use === 'job' ? 'job' : 'reply';
        const nonce = b64decode(a.reply.nonce, 12);
        const ct = b64decode(a.reply.ct);
        const aad = join(`aad/${use}`, [call.install_id, call.helper_id, a.jti]);
        if (a.reply.v !== 1 || !verify(r.sign_pub, signedBytes(aad, nonce, ct), b64decode(a.reply.sig, 64))) return bad('not signed by this helper');
        const key = hkdf32(b64decode(call.key, 32), Buffer.alloc(0), join(`key/${use}`, [a.jti]));
        return unplain(gcmOpen(key, nonce, aad, ct)).payload;
    }

    // ── what the helper says to everybody with the app open ──

    openPost(a: { route: PostRoute; post: Envelope }): { value: unknown; n: number; at: number } {
        const r = this.record(a.route.helper_id);
        if (r.install_id !== a.route.install_id) return bad('install');
        const x = a.route;
        const epk = b64decode(a.post.epk, 32);
        const nonce = b64decode(a.post.nonce, 12);
        const ct = b64decode(a.post.ct);
        const aad = join('aad/post', [x.install_id, x.helper_id, x.channel_id, String(x.epoch), x.kind, x.name, epk]);
        if (a.post.v !== 1 || !verify(r.sign_pub, signedBytes(aad, nonce, ct), b64decode(a.post.sig, 64))) return bad('not signed by this helper');
        const K = this.channelKey(x.channel_id, x.epoch);
        const secret = hkdf32(K, utf8Encode(x.channel_id), utf8Encode(`cipherline/channel-inbox/v1/channel/${x.epoch}`));
        const pub = x25519Public(secret);
        const key = hkdf32(x25519Shared(secret, epk), Buffer.alloc(0), join('key/post', [epk, pub]));
        secret.fill(0);
        const { payload, iat } = unplain(gcmOpen(key, nonce, aad, ct));
        if (!Number.isSafeInteger(payload.n)) return bad('n');
        return { value: payload.v, n: payload.n as number, at: iat };
    }

    // ── members to members (the record, the list of what was done) ──

    private channelParts(kind: 'record' | 'note', ctx: ChannelCtx) {
        const K = this.channelKey(ctx.channel_id, ctx.epoch);
        return {
            key: hkdf32(K, utf8Encode(ctx.channel_id), utf8Encode(`${LABEL}${kind}|${ctx.install_id}`)),
            aad: join(`aad/${kind}`, [ctx.channel_id, ctx.install_id, ctx.helper_id, String(ctx.epoch), ctx.user_id, ctx.device_id]),
        };
    }
    sealForChannel(kind: 'record' | 'note', value: unknown, ctx: ChannelCtx): SealedChannel {
        const { key, aad } = this.channelParts(kind, ctx);
        const nonce = crypto.randomBytes(12);
        const ct = gcmSeal(key, nonce, aad, utf8Encode(canonicalJson(value)));
        key.fill(0);
        return { epoch: ctx.epoch, nonce: b64encode(nonce), ct: b64encode(ct), sig: b64encode(this.sign(signedBytes(aad, nonce, ct))) };
    }
    openFromChannel(kind: 'record' | 'note', e: SealedChannel, ctx: ChannelCtx, authorPub: string): unknown {
        const { key, aad } = this.channelParts(kind, { ...ctx, epoch: e.epoch });
        const nonce = b64decode(e.nonce, 12);
        const ct = b64decode(e.ct);
        if (!verify(authorPub, signedBytes(aad, nonce, ct), b64decode(e.sig, 64))) return bad('signature');
        return parseJsonStrict(gcmOpen(key, nonce, aad, ct));
    }

    /** A key for a file this device is about to upload: the renderer encrypts, the key travels inside the sealed call. */
    static fileRefText(file_id: string, key: Uint8Array, size: number): string { return `h1.${file_id}.${b64urlEncode(key)}.${size}`; }

    /** One door for the IPC: the operation by name, its arguments as they came from the renderer. */
    run(op: string, args: unknown): unknown {
        const a = (args && typeof args === 'object' ? args : {}) as never;
        switch (op) {
            case 'newCode': return this.newCode();
            case 'checkPairing': return this.checkPairing(a);
            case 'confirm': return this.confirm(a);
            case 'openRecord': return this.openRecord(a);
            case 'reseal': return this.reseal(a);
            case 'sealCall': return this.sealCall(a);
            case 'openReply': return this.openReply(a);
            case 'openPost': return this.openPost(a);
            case 'sealNote': { const x = a as { value: unknown; ctx: ChannelCtx }; return this.sealForChannel('note', x.value, x.ctx); }
            case 'openNote': { const x = a as { note: SealedChannel; ctx: ChannelCtx; author_pub: string }; return this.openFromChannel('note', x.note, x.ctx, x.author_pub); }
            default: return bad('op');
        }
    }
}
