// Generates inbox-v1.json (contract §16.4, §16.5) from fixed seeds. Run: node packages/shared/miniapps/vectors/gen-inbox.mjs
// A reference implementation on node:crypto, written apart from inbox.ts and from the hosts. Not shipped.
import { createCipheriv, createPrivateKey, createPublicKey, diffieHellman, hkdfSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { b64, canonicalJson, edKeypair, edSign, gcmSeal, hex, sha256 } from './reference.mjs';

const fill = (n, start) => Uint8Array.from({ length: n }, (_, i) => (start + i * 7) & 0xff);
const enc = (s) => new TextEncoder().encode(s);
const cat = (...parts) => new Uint8Array(Buffer.concat(parts.map((p) => Buffer.from(p))));

function x25519(seed) {
    const priv = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), Buffer.from(seed)]), format: 'der', type: 'pkcs8' });
    const pub = new Uint8Array(createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32));
    return { priv, pub, seed };
}
const pubKey = (raw) => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), Buffer.from(raw)]), format: 'der', type: 'spki' });

/** eph_pub || nonce || AES-256-GCM(HKDF(X25519(eph, R), salt = eph_pub || R, info), nonce, secret, aad) */
function wrap(recipientPub, info, aad, secret, ephSeed, nonce) {
    const eph = x25519(ephSeed);
    const ss = diffieHellman({ privateKey: eph.priv, publicKey: pubKey(recipientPub) });
    const wk = new Uint8Array(hkdfSync('sha256', ss, cat(eph.pub, recipientPub), enc(info), 32));
    return { out: cat(eph.pub, nonce, gcmSeal(wk, nonce, secret, aad)), eph_seed_hex: hex(ephSeed), nonce_hex: hex(nonce) };
}

const CHANNEL = '0b7f6c0e-5d0a-4e3c-9a43-1d2f3a4b5c6d';
const INSTALL = '5c1e0a64-8f31-4b1e-8a77-2f6d9c0b1a22';
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const user = (n) => ID(100 + n);
const dev = (n) => ID(200 + n);
const identity = [0, 1, 2, 3, 4, 5].map((n) => edKeypair(fill(32, 40 + n * 13)));
const device = (n) => ({ id: dev(n), ik: b64(identity[n].pub) });
const spk = [0, 1, 2, 3, 4, 5].map((n) => x25519(fill(32, 9 + n * 17)));
const form = [x25519(fill(32, 61)), x25519(fill(32, 91)), x25519(fill(32, 121))];
const sign = (n, bytes) => b64(edSign(identity[n].priv, sha256(bytes)));

const sorted = (readers) => [...readers].sort((a, b) => (a.u < b.u ? -1 : 1)).map((r) => ({ u: r.u, d: [...r.d].sort((a, b) => (a.id < b.id ? -1 : 1)) }));
const cert = (over) => ({ d: 'miniapp-inbox-keys/v1', c: CHANNEL, i: INSTALL, kind: 'change', n: 1, g: 1, prev: null, pub: b64(form[0].pub), readers: [], by: user(0), dv: dev(0), t: 1_800_000_000_000, ...over });
const signed = (c, signer) => { const text = canonicalJson(c); return { cert: text, sig: sign(signer, enc(text)) }; };
const hashOf = (link) => hex(sha256(enc(link.cert)));

// ---- the good chain: set up by user 0, user 1 let in, user 1 removed (new key), then a reset by user 2
const c1 = signed(cert({ kind: 'genesis', readers: [{ u: user(0), d: [device(0)] }] }), 0);
const two = sorted([{ u: user(0), d: [device(0)] }, { u: user(1), d: [device(1)] }]);
const c2 = signed(cert({ n: 2, prev: hashOf(c1), readers: two, t: 1_800_000_000_100 }), 0);
const c3 = signed(cert({ n: 3, g: 2, prev: hashOf(c2), pub: b64(form[1].pub), readers: [{ u: user(0), d: [device(0)] }], t: 1_800_000_000_200 }), 0);
const c4 = signed(cert({ kind: 'reset', n: 4, g: 3, prev: hashOf(c3), pub: b64(form[2].pub), readers: [{ u: user(2), d: [device(2)] }], by: user(2), dv: dev(2), t: 1_800_000_000_300 }), 2);

const base2 = { n: 2, prev: hashOf(c1), readers: two, t: 1_800_000_000_100 };
const chain_cases = [
    { name: 'genesis alone', chain: [c1], expect: 'ok' },
    { name: 'a reader added by a reader', chain: [c1, c2], expect: 'ok' },
    { name: 'a removal makes a new key', chain: [c1, c2, c3], expect: 'ok' },
    { name: 'a reset is accepted and named', chain: [c1, c2, c3, c4], expect: 'ok', resets: [4] },
    { name: 'pinned at 2, served 3', chain: [c1, c2, c3], pin: { n: 2, hash: hashOf(c2) }, expect: 'ok' },
    { name: 'rollback: pinned at 3, served 2', chain: [c1, c2], pin: { n: 3, hash: hashOf(c3) }, expect: 'rollback' },
    { name: 'fork: another certificate at the pinned n', chain: [c1, signed(cert({ ...base2, t: 1 }), 0)], pin: { n: 2, hash: hashOf(c2) }, expect: 'fork' },
    { name: 'change signed by someone who was not a reader', chain: [c1, signed(cert({ ...base2, by: user(1), dv: dev(1) }), 1)], expect: 'signer' },
    { name: 'change signed with a key that is not the listed one (directory substitution)', chain: [c1, signed(cert(base2), 3)], expect: 'signature' },
    { name: 'substituted key in the signer\u2019s own entry, signed with it', chain: [c1, signed(cert({ ...base2, readers: sorted([{ u: user(0), d: [{ id: dev(0), ik: b64(identity[3].pub) }] }, two[1]]) }), 3)], expect: 'signature' },
    { name: 'signature of another certificate', chain: [c1, { cert: c2.cert, sig: c1.sig }], expect: 'signature' },
    { name: 'wrong prev', chain: [c1, signed(cert({ ...base2, prev: '0'.repeat(64) }), 0)], expect: 'link' },
    { name: 'n skips', chain: [c1, signed(cert({ ...base2, n: 3 }), 0)], expect: 'link' },
    { name: 'new key without a new generation', chain: [c1, signed(cert({ ...base2, pub: b64(form[1].pub) }), 0)], expect: 'link' },
    { name: 'generation jumps two', chain: [c1, signed(cert({ ...base2, g: 3, pub: b64(form[1].pub) }), 0)], expect: 'link' },
    { name: 'a second genesis', chain: [c1, signed(cert({ ...base2, kind: 'genesis', readers: [{ u: user(1), d: [device(1)] }], by: user(1), dv: dev(1) }), 1)], expect: 'link' },
    { name: 'reset without a new key', chain: [c1, signed(cert({ ...base2, kind: 'reset' }), 0)], expect: 'link' },
    { name: 'does not start at a genesis', chain: [c2], expect: 'link' },
    { name: 'another install', chain: [signed(cert({ kind: 'genesis', i: ID(999), readers: [{ u: user(0), d: [device(0)] }] }), 0)], expect: 'link' },
    { name: 'not canonical', chain: [{ cert: c1.cert.replace('{', '{ '), sig: c1.sig }], expect: 'shape' },
    { name: 'unsorted readers', chain: [c1, signed(cert({ ...base2, readers: [two[1], two[0]] }), 0)], expect: 'shape' },
    { name: 'extra field', chain: [signed({ ...cert({ kind: 'genesis', readers: [{ u: user(0), d: [device(0)] }] }), note: 'x' }, 0)], expect: 'shape' },
];

// ---- one submission to generation 1, under certificate 2
const AUTHOR = 4;
const K = fill(32, 201);
const sub = {
    channel_id: CHANNEL, install_id: INSTALL, box: 'f12', submission_id: ID(500), author_user_id: user(AUTHOR), author_device_id: dev(AUTHOR),
    generation: 1, pub_hash: hex(sha256(form[0].pub)), cert_hash: hashOf(c2), sent_at: 1_800_000_000_500,
};
const aadOf = (x) => enc(canonicalJson({ d: 'miniapp-inbox/v1', c: x.channel_id, i: x.install_id, b: x.box, s: x.submission_id, u: x.author_user_id, dv: x.author_device_id, g: x.generation, p: x.pub_hash, h: x.cert_hash, t: x.sent_at }));
const body = { sv: 1, name: 'Zoë ✓', answers: { q1: 'yes' } };
const padded = (value, block) => {
    const bare = enc(canonicalJson({ ...value, pad: '' })).length;
    return enc(canonicalJson({ ...value, pad: ' '.repeat(Math.ceil(bare / block) * block - bare) }));
};
const fileKey = fill(32, 33), fileNonce = fill(12, 44), fileBytes = enc('not really a picture'), FILE = ID(600);
const fileAad = enc(canonicalJson({ d: 'miniapp-inbox-file/v1', i: INSTALL, b: 'f12', f: FILE, u: user(AUTHOR), dv: dev(AUTHOR) }));
const fileCt = gcmSeal(fileKey, fileNonce, fileBytes, fileAad);
const files = [{ id: FILE, name: 'proof.webp', mime: 'image/webp', size: fileBytes.length, key: b64(fileKey), nonce: b64(fileNonce), sha256: hex(sha256(fileCt)) }];
const facts = { a: 'mfrggzdfmztwq2lknnwg23tpoa' };
const plaintext = padded({ body, files, h: facts }, 4096);
const aad = aadOf(sub);
const nonce = fill(12, 77);
const ct = gcmSeal(K, nonce, plaintext, aad);
const w = wrap(form[0].pub, 'cipherline/miniapp-inbox/wrap/v1', aad, K, fill(32, 88), fill(12, 99));
const sig = edSign(identity[AUTHOR].priv, sha256(cat(aad, nonce, ct, w.out)));

// ---- the form private key shared to user 1's device
const share = { install_id: INSTALL, generation: 1, pub_hash: sub.pub_hash, to_user_id: user(1), to_device_id: dev(1), by_user_id: user(0), by_device_id: dev(0) };
const shareAad = enc(canonicalJson({ d: 'miniapp-inbox-share/v1', i: share.install_id, g: share.generation, p: share.pub_hash, to_u: share.to_user_id, to_dv: share.to_device_id, by: share.by_user_id, dv: share.by_device_id }));
const s = wrap(spk[1].pub, 'cipherline/miniapp-inbox/keyshare/v1', shareAad, form[0].seed, fill(32, 111), fill(12, 122));

// ---- a reason written by user 0
const reason = { install_id: INSTALL, submission_id: sub.submission_id, rev: 1, by_user_id: user(0), by_device_id: dev(0) };
const reasonAad = enc(canonicalJson({ d: 'miniapp-inbox-reason/v1', i: reason.install_id, s: reason.submission_id, rev: reason.rev, by: reason.by_user_id, dv: reason.by_device_id }));
const reasonPlain = padded({ reason: 'Welcome aboard' }, 1024);
const reasonNonce = fill(12, 133);
const reasonCt = gcmSeal(K, reasonNonce, reasonPlain, reasonAad);
const reasonSig = edSign(identity[0].priv, sha256(cat(reasonAad, reasonNonce, reasonCt)));

const open_fail = [
    ['another box', { box: 'f13' }], ['another author', { author_user_id: user(5) }], ['another device', { author_device_id: dev(5) }],
    ['another submission id', { submission_id: ID(501) }], ['another install', { install_id: ID(999) }], ['another channel', { channel_id: ID(998) }],
    ['another generation', { generation: 2 }], ['another certificate', { cert_hash: hashOf(c3) }], ['another time', { sent_at: sub.sent_at + 1 }],
].map(([name, patch]) => ({ name, ctx: { ...sub, ...patch } }));

writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'inbox-v1.json'), JSON.stringify({
    channel_id: CHANNEL, install_id: INSTALL,
    identities: identity.map((k, n) => ({ n, device_id: dev(n), user_id: user(n), seed_hex: hex(fill(32, 40 + n * 13)), pub_b64: b64(k.pub) })),
    signed_prekeys: spk.map((k, n) => ({ n, seed_hex: hex(k.seed), pub_b64: b64(k.pub) })),
    form_keys: form.map((k, i) => ({ generation: i + 1, seed_hex: hex(k.seed), pub_b64: b64(k.pub), pub_hash: hex(sha256(k.pub)) })),
    chain_cases,
    good_chain: [c1, c2, c3, c4],
    submission: {
        ctx: sub, key_hex: hex(K), body, files, h: facts, aad_hex: hex(aad), plaintext_hex: hex(plaintext), nonce_hex: hex(nonce), ct_hex: hex(ct),
        w_hex: hex(w.out), w_eph_seed_hex: w.eph_seed_hex, w_nonce_hex: w.nonce_hex, digest_hex: hex(sha256(cat(aad, nonce, ct, w.out))), sig_hex: hex(sig),
    },
    open_fail,
    share: { ctx: share, aad_hex: hex(shareAad), recipient: 1, out_hex: hex(s.out), eph_seed_hex: s.eph_seed_hex, nonce_hex: s.nonce_hex, secret_hex: hex(form[0].seed) },
    file: { file_id: FILE, key_hex: hex(fileKey), nonce_hex: hex(fileNonce), aad_hex: hex(fileAad), plaintext_hex: hex(fileBytes), ct_hex: hex(fileCt), sha256: hex(sha256(fileCt)) },
    reason: { ctx: reason, text: 'Welcome aboard', aad_hex: hex(reasonAad), plaintext_hex: hex(reasonPlain), nonce_hex: hex(reasonNonce), ct_hex: hex(reasonCt), sig_hex: hex(reasonSig) },
}, null, 1) + '\n');
console.log(`inbox-v1.json: ${chain_cases.length} chain cases, ${open_fail.length} tampered contexts`);
