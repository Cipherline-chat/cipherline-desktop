/**
 * The private inbox on this device (contract §16.4, §16.5). Everything secret lives here, in the main process: the
 * form private keys, the key of each answer this device sent, file keys. The renderer (host UI) passes in what the
 * server answered and what the member confirmed on a host sheet, and gets back certificates, shares, sealed bytes and
 * opened answers, never a key. Nothing here talks to the network.
 *
 * Stored in the encrypted secure store, per account and install, and never backed up (backupRegistry.ts):
 *   miniapp_inbox_pin:<user>:<install>             newest reader certificate this device verified {n, hash}
 *   miniapp_inbox_seen:<user>:<install>            what this member last confirmed on a send sheet
 *   miniapp_inbox_key:<user>:<install>:<pubhash>   one form private key {g, k}
 *   miniapp_inbox_own:<user>:<install>:<answer>    the key of an answer sent from this device {k, p}
 */
import crypto from 'node:crypto';
import { canonicalJson } from './canonical';
import {
    INBOX_PAD, INBOX_REASON_PAD, INBOX_SHARE_INFO, INBOX_WRAP_INFO,
    buildFileAad, buildInboxAad, buildReasonAad, buildShareAad, certDigest, certText, deviceOf, gcmOpen, gcmSeal, inboxSigningDigest, keyCode, padded, parseCert, sha256,
    sha256Hex, sortReaders, unwrapSecret, verifyChain, wrapRandom, wrapSecret, x25519PublicOf,
    type InboxCert, type InboxCertKind, type InboxReader, type SignedCert, type SubmissionContext, type VerifiedChain, type WrapRandom,
} from './inbox-core';
import { MiniappHostError } from './errors';
import { importReleasePubkey } from './release';

export interface InboxStore {
    get(key: string): string | null | undefined;
    set(key: string, value: string): void;
    delete(key: string): void;
    keysWithPrefix(prefix: string): string[];
}

export interface InboxDeps {
    store: InboxStore;
    /** This device's Ed25519 identity public key (base64), and its signature over a digest. */
    identityPub: () => string | null;
    sign: (digest: Buffer) => Buffer | null;
    /** Resolves once what was set is on disk. */
    durable?: () => Promise<void>;
    /** Every retained signed-prekey private key (raw 32 bytes). */
    signedPrekeys: () => Buffer[];
    /** Test seams. */
    now?: () => number;
    random?: (bytes: number) => Buffer;
    wrap?: WrapRandom;
}

const BODY_BYTES = 64 * 1024;
const FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 5;
const MAX_CERTS = 2000;
const MAX_ITEMS = 100;
const MAX_SHARES = 1000;
const KEPT_FILE_KEYS = 2000;
const KEPT_PENDING = 100;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const APP_USER_ID_RE = /^[a-z2-7]{26}$/;

const bad = (what: string): never => { throw new MiniappHostError('MINIAPP_BAD_INPUT', what); };
const obj = (v: unknown, w: string): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : bad(w));
const list = (v: unknown, w: string, max: number): unknown[] => (Array.isArray(v) && v.length <= max ? v : bad(w));
const id = (v: unknown, w: string): string => (typeof v === 'string' && ID_RE.test(v) ? v : bad(w));
const text = (v: unknown, w: string, max: number): string => (typeof v === 'string' && v.length <= max ? v : bad(w));
const int = (v: unknown, w: string): number => (Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : bad(w));
const fromB64 = (v: unknown, w: string, maxChars = 200_000): Buffer => {
    const s = text(v, w, maxChars);
    const b = Buffer.from(s, 'base64');
    return b.toString('base64') === s ? b : bad(w);
};
const bytes = (v: unknown, w: string, max: number): Buffer => (v instanceof Uint8Array && v.byteLength <= max ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : bad(w));

interface Who { user: string; install: string; channel: string; device: string }
const who = (a: Record<string, unknown>): Who => {
    const me = obj(a.me, 'me');
    return { user: id(me.user_id, 'me.user_id'), device: id(me.device_id, 'me.device_id'), install: id(a.install_id, 'install_id'), channel: id(a.channel_id, 'channel_id') };
};

const verifyEd = (pubB64: string, data: Buffer, sigB64: string): boolean => {
    try {
        const sig = Buffer.from(sigB64, 'base64');
        return sig.length === 64 && crypto.verify(null, data, importReleasePubkey(pubB64), sig);
    } catch { return false; }
};

const certsOf = (v: unknown): SignedCert[] => list(v, 'certs', MAX_CERTS).map((c) => {
    const o = obj(c, 'cert');
    return { cert: text(o.cert, 'cert', 64 * 1024), sig: text(o.sig, 'sig', 100) };
});

export interface InboxItemIn {
    id: string; box: string; author_user_id: string; author_device_id: string; g: number; cert_hash: string; t: number;
    nonce: string; ct: string; wrapped: string; sig: string;
}
const itemOf = (v: unknown): InboxItemIn => {
    const o = obj(v, 'item');
    return {
        id: id(o.id, 'id'), box: id(o.box, 'box'), author_user_id: id(o.author_user_id, 'author'), author_device_id: id(o.author_device_id, 'author device'),
        g: int(o.g, 'g'), cert_hash: text(o.cert_hash, 'cert_hash', 64), t: int(o.t, 't'),
        nonce: text(o.nonce, 'nonce', 32), ct: text(o.ct, 'ct', 100_000), wrapped: text(o.wrapped, 'wrapped', 160), sig: text(o.sig, 'sig', 100),
    };
};
const contextOf = (w: Who, it: InboxItemIn, pubHash: string): SubmissionContext => ({
    channel_id: w.channel, install_id: w.install, box: it.box, submission_id: it.id, author_user_id: it.author_user_id, author_device_id: it.author_device_id,
    generation: it.g, pub_hash: pubHash, cert_hash: it.cert_hash, sent_at: it.t,
});

interface FileKey { box: string; name: string; mime: string; size: number; key: Buffer; nonce: Buffer; sha256: string; author: string; device: string }
export interface OpenedFile { id: string; name: string; mime: string; size: number }
export interface OpenedItem {
    id: string;
    /** null: this device holds nothing that opens it. */
    body: unknown;
    files: OpenedFile[];
    /** The author's own AppUserId as they sealed it. */
    a: string | null;
    /** The signature over the whole answer verifies against the given identity key of the author's device. */
    signed: boolean;
}

/** Oldest first out, so a long-running app can not grow these without end. */
function remember<V>(map: Map<string, V>, key: string, value: V, max: number): void {
    map.delete(key);
    map.set(key, value);
    while (map.size > max) map.delete(map.keys().next().value as string);
}

export function createInbox(d: InboxDeps) {
    const now = d.now ?? (() => Date.now());
    const random = d.random ?? ((n: number) => crypto.randomBytes(n));
    const pending = new Map<string, FileKey>();
    const opened = new Map<string, FileKey>();

    const scope = (w: Pick<Who, 'user' | 'install'>): string => `${w.user}:${w.install}`;
    const readJson = <T>(key: string): T | null => {
        try { const s = d.store.get(key); return s ? JSON.parse(s) as T : null; } catch { return null; }
    };
    const pinOf = (w: Who) => readJson<{ n: number; hash: string }>(`miniapp_inbox_pin:${scope(w)}`);

    const myKey = (): string => d.identityPub() ?? bad('no device identity');
    const sign = (data: Buffer): string => {
        const s = d.sign(data);
        if (!s) throw new MiniappHostError('MINIAPP_NO_KEY', 'no device identity to sign with');
        return s.toString('base64');
    };

    /** Every form key this device holds for the install. */
    const formKeys = (w: Who): Array<{ g: number; priv: Buffer; hash: string }> => d.store.keysWithPrefix(`miniapp_inbox_key:${scope(w)}:`).flatMap((k) => {
        const v = readJson<{ g: number; k: string }>(k);
        if (!v || !Number.isInteger(v.g) || typeof v.k !== 'string') return [];
        const priv = Buffer.from(v.k, 'hex');
        return priv.length === 32 ? [{ g: v.g, priv, hash: sha256Hex(x25519PublicOf(priv)) }] : [];
    });
    const keepFormKey = (w: Who, g: number, priv: Buffer): void =>
        d.store.set(`miniapp_inbox_key:${scope(w)}:${sha256Hex(x25519PublicOf(priv))}`, JSON.stringify({ g, k: priv.toString('hex') }));

    /** Verify the whole chain from its genesis against what this device remembered, and remember the newest. */
    function chainOf(w: Who, certs: SignedCert[]): VerifiedChain | null {
        const pin = pinOf(w);
        if (!certs.length && !pin) return null;
        const chain = verifyChain(certs, { c: w.channel, i: w.install }, (ik, digest, sig) => verifyEd(ik, digest, sig), pin);
        if (!pin || chain.latest.n > pin.n) d.store.set(`miniapp_inbox_pin:${scope(w)}`, JSON.stringify({ n: chain.latest.n, hash: chain.hash }));
        return chain;
    }

    function verify(a: Record<string, unknown>) {
        const w = who(a);
        const chain = chainOf(w, certsOf(a.certs));
        if (!chain) return { n: 0 as const };
        const latest = chain.latest;
        const held = formKeys(w);
        const seen = readJson<{ n: number; hash: string; readers: Array<{ u: string; d: string[] }> }>(`miniapp_inbox_seen:${scope(w)}`);
        return {
            n: latest.n, hash: chain.hash, g: latest.g, code: keyCode(chain.hash), kind: latest.kind, t: latest.t, by: { u: latest.by, dv: latest.dv },
            readers: latest.readers,
            listed: deviceOf(latest, w.user, w.device)?.ik === d.identityPub(),
            has_key: held.some((k) => k.hash === chain.pubs.get(latest.g)),
            have: [...new Set(held.filter((k) => chain.pubs.get(k.g) === k.hash).map((k) => k.g))].sort((x, y) => x - y),
            resets: chain.resets,
            confirmed: seen,
        };
    }

    function readersIn(v: unknown): Array<{ u: string; d: Array<{ id: string; ik: string; spk: { public: string; signature: string } | null }> }> {
        return list(v, 'readers', 50).map((r) => {
            const o = obj(r, 'reader');
            return {
                u: id(o.u, 'u'),
                d: list(o.d, 'devices', 200).map((x) => {
                    const dev = obj(x, 'device');
                    const spk = dev.spk ? obj(dev.spk, 'spk') : null;
                    return { id: id(dev.id, 'device id'), ik: text(dev.ik, 'ik', 64), spk: spk ? { public: text(spk.public, 'spk', 64), signature: text(spk.signature, 'spk sig', 100) } : null };
                }),
            };
        });
    }

    /**
     * Build and sign the next reader certificate, and wrap the form key for its devices (contract §16.4). `mode:
     * 'removal'` is the one change made without a click: it may only take devices away, and always makes a new key.
     */
    function makeCert(a: Record<string, unknown>) {
        const w = who(a);
        const chain = chainOf(w, certsOf(a.certs));
        const kind = a.kind as InboxCertKind;
        if (!['genesis', 'change', 'reset'].includes(kind)) bad('kind');
        if ((kind === 'genesis') !== !chain) throw new MiniappHostError('MINIAPP_INBOX_KEY_CHANGED', 'the reader list is not what this device expected');
        const removal = a.mode === 'removal';
        const input = readersIn(a.readers);
        const readers: InboxReader[] = sortReaders(input.map((r) => ({ u: r.u, d: r.d.map((x) => ({ id: x.id, ik: x.ik })) })));
        const mine = myKey();
        const listedIn = (rs: InboxReader[], user: string, device: string) => rs.find((r) => r.u === user)?.d.find((x) => x.id === device);
        if (kind === 'change' && deviceOf(chain!.latest, w.user, w.device)?.ik !== mine) bad('this device is not on the reader list');
        if (kind !== 'change' && listedIn(readers, w.user, w.device)?.ik !== mine) bad('the signer must be on the list');
        if (removal) {
            const before = chain!.latest.readers;
            const subset = readers.every((r) => r.d.every((x) => listedIn(before, r.u, x.id)?.ik === x.ik));
            const count = (rs: InboxReader[]) => rs.reduce((n, r) => n + r.d.length, 0);
            if (kind !== 'change' || !subset || count(readers) >= count(before)) bad('a removal only takes devices away');
        }
        const newKey = kind !== 'change' || removal || a.new_key === true;
        const g = chain ? chain.latest.g + (newKey ? 1 : 0) : 1;
        const held = formKeys(w).filter((k) => !chain || chain.pubs.get(k.g) === k.hash);
        const priv = newKey ? random(32) : held.find((k) => k.g === g)?.priv;
        if (!priv) throw new MiniappHostError('MINIAPP_INBOX_NOT_READY', 'this device does not hold the form key');
        const pub = x25519PublicOf(priv);
        const cert: InboxCert = {
            d: 'miniapp-inbox-keys/v1', c: w.channel, i: w.install, kind, n: chain ? chain.latest.n + 1 : 1, g, prev: chain?.hash ?? null,
            pub: pub.toString('base64'), readers, by: w.user, dv: w.device, t: now(),
        };
        const signed = certText(cert);
        parseCert(signed);
        const sig = sign(certDigest(signed));

        const shares: Array<{ g: number; to_user_id: string; to_device_id: string; wrapped: string }> = [];
        const unshared: string[] = [];
        const history = a.history === true && !removal;
        const newest = { g, priv };
        const older = history ? held.filter((k) => k.g < g).sort((x, y) => y.g - x.g) : [];
        for (const r of input) {
            for (const dev of r.d) {
                if (r.u === w.user && dev.id === w.device) continue;
                const spk = dev.spk ? Buffer.from(dev.spk.public, 'base64') : null;
                // The prekey must be signed by the identity key the CERTIFICATE lists, whatever the server now says.
                if (!spk || spk.length !== 32 || !verifyEd(dev.ik, spk, dev.spk!.signature)) { unshared.push(dev.id); continue; }
                const isNew = !chain || !listedIn(chain.latest.readers, r.u, dev.id);
                for (const key of [newest, ...(isNew ? older : [])]) {
                    if (shares.length >= MAX_SHARES) break;
                    const aad = buildShareAad({
                        install_id: w.install, generation: key.g, pub_hash: sha256Hex(x25519PublicOf(key.priv)),
                        to_user_id: r.u, to_device_id: dev.id, by_user_id: w.user, by_device_id: w.device,
                    });
                    const wrapped = wrapSecret(spk, INBOX_SHARE_INFO, aad, key.priv, d.wrap ?? wrapRandom);
                    if (!wrapped) { unshared.push(dev.id); break; }
                    shares.push({ g: key.g, to_user_id: r.u, to_device_id: dev.id, wrapped: wrapped.toString('base64') });
                }
            }
        }
        // Kept before the server has accepted it: a refused certificate leaves an unused key, a lost one would lose answers.
        keepFormKey(w, g, priv);
        return { cert: signed, sig, n: cert.n, g, shares, unshared };
    }

    /** Keep the form keys other readers sent to this device: only ones whose public half a verified certificate names. */
    function takeShares(a: Record<string, unknown>) {
        const w = who(a);
        const chain = chainOf(w, certsOf(a.certs));
        if (!chain) return { have: [] as number[] };
        const prekeys = d.signedPrekeys();
        const have = new Set(formKeys(w).filter((k) => chain.pubs.get(k.g) === k.hash).map((k) => k.g));
        for (const s of list(a.shares, 'shares', MAX_SHARES)) {
            const o = obj(s, 'share');
            const g = int(o.g, 'g');
            const pubHash = chain.pubs.get(g);
            if (!pubHash || have.has(g)) continue;
            const aad = buildShareAad({
                install_id: w.install, generation: g, pub_hash: pubHash, to_user_id: w.user, to_device_id: w.device,
                by_user_id: id(o.by_user_id, 'by'), by_device_id: id(o.by_device_id, 'by device'),
            });
            const wrapped = fromB64(o.wrapped, 'wrapped', 160);
            for (const prekey of prekeys) {
                const key = unwrapSecret(prekey, INBOX_SHARE_INFO, aad, wrapped);
                if (key && key.length === 32 && sha256Hex(x25519PublicOf(key)) === pubHash) {
                    keepFormKey(w, g, key);
                    have.add(g);
                    break;
                }
            }
        }
        for (const p of prekeys) p.fill(0);
        return { have: [...have].sort((x, y) => x - y) };
    }

    function seal(a: Record<string, unknown>) {
        const w = who(a);
        const chain = chainOf(w, certsOf(a.certs));
        if (!chain) throw new MiniappHostError('MINIAPP_INBOX_NOT_READY', 'nobody has set the form up yet');
        // Exactly the certificate the member was shown on the sheet, or nothing.
        if (chain.hash !== a.cert_hash) throw new MiniappHostError('MINIAPP_INBOX_KEY_CHANGED', 'the reader list changed since it was shown');
        const box = id(a.box, 'box');
        const submissionId = id(a.submission_id, 'submission_id');
        const appUser = typeof a.a === 'string' && APP_USER_ID_RE.test(a.a) ? a.a : bad('a');
        const fileIds = list(a.file_ids ?? [], 'file_ids', MAX_FILES).map((f) => id(f, 'file id'));
        const files = fileIds.map((fid) => {
            const f = pending.get(`${scope(w)}:${fid}`);
            if (!f || f.box !== box || f.device !== w.device) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'unknown attachment');
            return { id: fid, name: f.name, mime: f.mime, size: f.size, key: f.key.toString('base64'), nonce: f.nonce.toString('base64'), sha256: f.sha256 };
        });
        const body = a.body;
        if (body === undefined || Buffer.byteLength(canonicalJson(body), 'utf8') > BODY_BYTES) throw new MiniappHostError('MINIAPP_TOO_LARGE', 'answer');
        const plain = padded({ body, files, h: { a: appUser } }, INBOX_PAD);
        const pub = Buffer.from(chain.latest.pub, 'base64');
        const t = now();
        const pubHash = sha256Hex(pub);
        const aad = buildInboxAad({
            channel_id: w.channel, install_id: w.install, box, submission_id: submissionId, author_user_id: w.user, author_device_id: w.device,
            generation: chain.latest.g, pub_hash: pubHash, cert_hash: chain.hash, sent_at: t,
        });
        const key = random(32);
        const nonce = random(12);
        const ct = gcmSeal(key, nonce, plain, aad);
        const wrapped = wrapSecret(pub, INBOX_WRAP_INFO, aad, key, d.wrap ?? wrapRandom);
        if (!wrapped) throw new MiniappHostError('MINIAPP_INBOX_CHAIN', 'shape: unusable form key');
        const sig = sign(inboxSigningDigest(aad, nonce, ct, wrapped));
        d.store.set(`miniapp_inbox_own:${scope(w)}:${submissionId}`, JSON.stringify({ k: key.toString('hex'), p: pubHash }));
        d.store.set(`miniapp_inbox_seen:${scope(w)}`, JSON.stringify({ n: chain.latest.n, hash: chain.hash, readers: chain.latest.readers.map((r) => ({ u: r.u, d: r.d.map((x) => x.id) })) }));
        key.fill(0);
        return { g: chain.latest.g, cert_hash: chain.hash, t, nonce: nonce.toString('base64'), ct: ct.toString('base64'), wrapped: wrapped.toString('base64'), sig };
    }

    /** The key of one answer and what it was sealed to, if this device sent it or holds the form key. */
    function answerKey(w: Who, it: InboxItemIn): { key: Buffer; aad: Buffer } | null {
        const own = it.author_device_id === w.device && it.author_user_id === w.user ? readJson<{ k: string; p: string }>(`miniapp_inbox_own:${scope(w)}:${it.id}`) : null;
        if (own && typeof own.k === 'string' && typeof own.p === 'string') return { key: Buffer.from(own.k, 'hex'), aad: buildInboxAad(contextOf(w, it, own.p)) };
        for (const k of formKeys(w)) {
            if (k.g !== it.g) continue;
            const aad = buildInboxAad(contextOf(w, it, k.hash));
            const key = unwrapSecret(k.priv, INBOX_WRAP_INFO, aad, Buffer.from(it.wrapped, 'base64'));
            if (key) return { key, aad };
        }
        return null;
    }

    function openOne(w: Who, it: InboxItemIn, authorIk: string | null): OpenedItem {
        const closed: OpenedItem = { id: it.id, body: null, files: [], a: null, signed: false };
        const k = answerKey(w, it);
        if (!k) return closed;
        const nonce = Buffer.from(it.nonce, 'base64');
        const ct = Buffer.from(it.ct, 'base64');
        const plain = gcmOpen(k.key, nonce, ct, k.aad);
        k.key.fill(0);
        if (!plain) return closed;
        let parsed: { body?: unknown; files?: unknown; h?: { a?: unknown } };
        try { parsed = JSON.parse(plain.toString('utf8')); } catch { return closed; }
        const files: OpenedFile[] = [];
        for (const f of Array.isArray(parsed.files) ? parsed.files.slice(0, MAX_FILES) : []) {
            const x = f as Record<string, unknown>;
            if (typeof x.id !== 'string' || !ID_RE.test(x.id) || typeof x.key !== 'string' || typeof x.nonce !== 'string' || typeof x.sha256 !== 'string') continue;
            const file: OpenedFile = { id: x.id, name: String(x.name ?? '').slice(0, 255), mime: String(x.mime ?? '').slice(0, 64), size: Number(x.size) || 0 };
            files.push(file);
            remember(opened, `${scope(w)}:${it.id}:${x.id}`, {
                box: it.box, name: file.name, mime: file.mime, size: file.size, key: Buffer.from(x.key, 'base64'), nonce: Buffer.from(x.nonce, 'base64'),
                sha256: x.sha256, author: it.author_user_id, device: it.author_device_id,
            }, KEPT_FILE_KEYS);
        }
        const signed = !!authorIk && verifyEd(authorIk, inboxSigningDigest(k.aad, nonce, ct, Buffer.from(it.wrapped, 'base64')), it.sig);
        const author = parsed.h?.a;
        return { id: it.id, body: parsed.body ?? null, files, a: typeof author === 'string' && APP_USER_ID_RE.test(author) ? author : null, signed };
    }

    function open(a: Record<string, unknown>) {
        const w = who(a);
        return {
            items: list(a.items, 'items', MAX_ITEMS).map((v) => {
                const o = obj(v, 'item');
                const it = itemOf(o);
                return openOne(w, it, typeof o.author_ik === 'string' && o.author_ik.length <= 64 ? o.author_ik : null);
            }),
        };
    }

    function sealFile(a: Record<string, unknown>) {
        const w = who(a);
        const box = id(a.box, 'box');
        const fileId = id(a.file_id, 'file_id');
        const data = bytes(a.bytes, 'bytes', FILE_BYTES);
        const key = random(32);
        const nonce = random(12);
        const sealed = gcmSeal(key, nonce, data, buildFileAad({ install_id: w.install, box, file_id: fileId, author_user_id: w.user, author_device_id: w.device }));
        remember(pending, `${scope(w)}:${fileId}`, {
            box, name: text(a.name, 'name', 255), mime: text(a.mime, 'mime', 64), size: data.length, key, nonce, sha256: sha256(sealed).toString('hex'), author: w.user, device: w.device,
        }, KEPT_PENDING);
        return { sealed: new Uint8Array(sealed) };
    }

    function openFile(a: Record<string, unknown>) {
        const w = who(a);
        const submissionId = id(a.submission_id, 'submission_id');
        const fileId = id(a.file_id, 'file_id');
        const f = opened.get(`${scope(w)}:${submissionId}:${fileId}`);
        if (!f) throw new MiniappHostError('MINIAPP_NO_KEY', 'open the answer first');
        const sealed = bytes(a.sealed, 'sealed', FILE_BYTES + 16);
        if (sha256(sealed).toString('hex') !== f.sha256) throw new MiniappHostError('MINIAPP_BAD_RECORD', 'this is not the file that was attached');
        const plain = gcmOpen(f.key, f.nonce, sealed, buildFileAad({ install_id: w.install, box: f.box, file_id: fileId, author_user_id: f.author, author_device_id: f.device }));
        if (!plain) throw new MiniappHostError('MINIAPP_BAD_RECORD', 'the file does not authenticate');
        return { bytes: new Uint8Array(plain), name: f.name, mime: f.mime };
    }

    function sealReason(a: Record<string, unknown>) {
        const w = who(a);
        const it = itemOf(a.item);
        const rev = int(a.rev, 'rev');
        const reason = text(a.reason, 'reason', 1000);
        const k = answerKey(w, it);
        if (!k) throw new MiniappHostError('MINIAPP_NO_KEY', 'this device can not open that answer');
        const aad = buildReasonAad({ install_id: w.install, submission_id: it.id, rev, by_user_id: w.user, by_device_id: w.device });
        const nonce = random(12);
        const ct = gcmSeal(k.key, nonce, padded({ reason }, INBOX_REASON_PAD), aad);
        k.key.fill(0);
        return { nonce: nonce.toString('base64'), ct: ct.toString('base64'), sig: sign(sha256(aad, nonce, ct)) };
    }

    function openReason(a: Record<string, unknown>) {
        const w = who(a);
        const it = itemOf(a.item);
        const r = obj(a.reason, 'reason');
        const byIk = text(a.by_ik, 'by_ik', 64);
        const k = answerKey(w, it);
        if (!k) return { reason: null };
        const aad = buildReasonAad({ install_id: w.install, submission_id: it.id, rev: int(a.rev, 'rev'), by_user_id: id(r.by_user_id, 'by'), by_device_id: id(r.by_device_id, 'by device') });
        const nonce = Buffer.from(text(r.nonce, 'nonce', 32), 'base64');
        const ct = Buffer.from(text(r.ct, 'ct', 5600), 'base64');
        const plain = verifyEd(byIk, sha256(aad, nonce, ct), text(r.sig, 'sig', 100)) ? gcmOpen(k.key, nonce, ct, aad) : null;
        k.key.fill(0);
        if (!plain) return { reason: null };
        try {
            const out = (JSON.parse(plain.toString('utf8')) as { reason?: unknown }).reason;
            return { reason: typeof out === 'string' ? out.slice(0, 1000) : null };
        } catch { return { reason: null }; }
    }

    /** "Forget what this device remembered" (a restored server): the next list is taken as new. Keys stay. */
    function forget(a: Record<string, unknown>) {
        const w = who(a);
        d.store.delete(`miniapp_inbox_pin:${scope(w)}`);
        d.store.delete(`miniapp_inbox_seen:${scope(w)}`);
        return {};
    }

    const api = { verify, makeCert, takeShares, seal, open, sealFile, openFile, sealReason, openReason, forget };
    const ops: Record<string, (a: Record<string, unknown>) => unknown> = api;
    return {
        ...api,
        /** The one IPC door. A new key is on disk before the answer goes back: a lost one would lose answers. */
        async run(op: string, args: unknown): Promise<unknown> {
            if (!Object.prototype.hasOwnProperty.call(ops, op)) return bad('op');
            const out = ops[op](obj(args, 'args'));
            await d.durable?.();
            return out;
        },
    };
}

export type Inbox = ReturnType<typeof createInbox>;
