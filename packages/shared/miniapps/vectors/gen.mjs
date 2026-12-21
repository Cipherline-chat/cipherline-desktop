// Generates crypto-v1.json deterministically. Run: node packages/shared/miniapps/vectors/gen.mjs
// Everything is derived from fixed seeds, so the output never changes unless the contract does.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    appUserId, bundleHash, canonicalJson, deriveKapp, edKeypair, edSign, gcmOpen, gcmSeal, hex, sealRecord, sha256, signingDigest, unhex, b64,
} from './reference.mjs';

const fill = (n, start) => Uint8Array.from({ length: n }, (_, i) => (start + i * 7) & 0xff);
const channelKey = fill(32, 1);
const rawMessageKey = channelKey; // chat messages use the channel epoch key directly
const author = edKeypair(fill(32, 100));
const other = edKeypair(fill(32, 200));
const base = {
    channel_id: '0b7f6c0e-5d0a-4e3c-9a43-1d2f3a4b5c6d',
    epoch: 3,
    install_id: '5c1e0a64-8f31-4b1e-8a77-2f6d9c0b1a22',
    session_id: '5c1e0a64-8f31-4b1e-8a77-2f6d9c0b1a22',
    kind: 'event',
    author_user_id: 'f2d1e8b0-77a1-4c1d-b6f3-0a9c2d4e6f81',
    author_device_id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
    client_event_id: 'evt_0001_abcdef',
};
const cases = [
    { name: 'event', ctx: { ...base }, type: 'move', body: { sv: 1, from: [2, 1], to: [3, 2], note: 'ünï ✓' }, nonce: fill(12, 11) },
    { name: 'snapshot', ctx: { ...base, kind: 'snapshot', client_event_id: 'snap_0001_abcdef' }, type: 'snapshot', body: { sv: 1, board: [[0, 1], [1, 0]], turn: 'a' }, nonce: fill(12, 31) },
    { name: 'file_meta', ctx: { ...base, kind: 'file_meta', client_event_id: 'file_0001_abcdef' }, type: 'file_meta', body: { sv: 1, name: 'airhorn.webm', labels: ['memes/loud'], seconds: 3.5 }, nonce: fill(12, 51) },
    // `h` = what the host says in its own name (2026-12-14): the author's own app id, and the event number a snapshot covers.
    { name: 'event with host facts', ctx: { ...base, client_event_id: 'evt_0002_abcdef' }, type: 'move', body: { sv: 1, n: 2 }, h: { a: 'b'.repeat(26) }, nonce: fill(12, 91) },
    { name: 'snapshot with host facts', ctx: { ...base, kind: 'snapshot', client_event_id: 'snap_0002_abcdef' }, type: 'snapshot', body: { sv: 1, state: [1, 2] }, h: { a: 'b'.repeat(26), n: 412 }, nonce: fill(12, 111) },
];

const seal_cases = cases.map((c) => {
    const r = sealRecord({ channelKey, ctx: c.ctx, type: c.type, body: c.body, h: c.h, nonce: c.nonce, devicePriv: author.priv });
    return {
        name: c.name, ctx: c.ctx, type: c.type, body: c.body, ...(c.h ? { h: c.h } : {}),
        nonce_hex: hex(c.nonce), k_app_hex: hex(r.kapp), aad_hex: hex(r.aad), plaintext_hex: hex(r.plaintext),
        ct_hex: hex(r.ct), digest_hex: hex(r.digest), sig_hex: hex(r.sig),
    };
});
const ev = seal_cases[0];
const evCt = unhex(ev.ct_hex), evNonce = unhex(ev.nonce_hex), evAad = unhex(ev.aad_hex);
const kapp = unhex(ev.k_app_hex);

// ---- opening cases (M3 and M5): a host must produce exactly `expect`
const open_cases = [];
const add = (name, key, aad, nonce, ct, expect, plaintext_hex) =>
    open_cases.push({ name, key_hex: hex(key), aad_hex: hex(aad), nonce_hex: hex(nonce), ct_hex: hex(ct), expect, ...(plaintext_hex ? { plaintext_hex } : {}) });
for (const sc of seal_cases) add(`open ${sc.name} with K_app`, unhex(sc.k_app_hex), unhex(sc.aad_hex), unhex(sc.nonce_hex), unhex(sc.ct_hex), 'ok', sc.plaintext_hex);
// M3a: a sealed app record must not open as a message (the message path only ever holds the raw epoch key)
add('M3: event ciphertext opened with the raw channel key (message path)', rawMessageKey, evAad, evNonce, evCt, 'fail');
// M3b: a chat-message-style ciphertext (raw channel key, its own AAD) must not open as an app record under K_app
const msgNonce = fill(12, 71);
const msgAad = new TextEncoder().encode(canonicalJson({ c: base.channel_id, e: base.epoch, m: 'message-1' }));
const msgCt = gcmSeal(rawMessageKey, msgNonce, new TextEncoder().encode('hello'), msgAad);
add('M3: message ciphertext opened under K_app with the message AAD', kapp, msgAad, msgNonce, msgCt, 'fail');
add('M3: message ciphertext opened under K_app with the event AAD', kapp, evAad, msgNonce, msgCt, 'fail');
// M3c: a message sealed under K_app's inputs but the message AAD swapped in for the event ciphertext
add('M3: event ciphertext opened with the message AAD', kapp, msgAad, evNonce, evCt, 'fail');
// AAD binding
const mutate = (patch) => unhex(ev.aad_hex).length && new TextEncoder().encode(canonicalJson({
    d: 'miniapp-event/v1', c: base.channel_id, e: base.epoch, i: base.install_id, s: base.session_id, k: 'event',
    u: base.author_user_id, dv: base.author_device_id, x: base.client_event_id, ...patch,
}));
add('AAD: kind swapped to snapshot', kapp, mutate({ k: 'snapshot' }), evNonce, evCt, 'fail');
add('AAD: other session', kapp, mutate({ s: 'aaaaaaaa-0000-4000-8000-000000000000' }), evNonce, evCt, 'fail');
add('AAD: other epoch', kapp, mutate({ e: 4 }), evNonce, evCt, 'fail');
add('AAD: other author user', kapp, mutate({ u: 'bbbbbbbb-0000-4000-8000-000000000000' }), evNonce, evCt, 'fail');
add('AAD: other author device', kapp, mutate({ dv: 'cccccccc-0000-4000-8000-000000000000' }), evNonce, evCt, 'fail');
add('AAD: other client event id', kapp, mutate({ x: 'evt_9999_zzzzzz' }), evNonce, evCt, 'fail');
add('AAD: wrong domain string', kapp, mutate({ d: 'message/v1' }), evNonce, evCt, 'fail');
// Key binding
add('K_app of another install', deriveKapp(channelKey, base.channel_id, 'ffffffff-0000-4000-8000-000000000000'), evAad, evNonce, evCt, 'fail');
add('K_app of another channel', deriveKapp(channelKey, 'dddddddd-0000-4000-8000-000000000000', base.install_id), evAad, evNonce, evCt, 'fail');
add('K_app from another epoch key', deriveKapp(fill(32, 9), base.channel_id, base.install_id), evAad, evNonce, evCt, 'fail');
// Tampering
const flip = (b, i) => { const c = Uint8Array.from(b); c[i] ^= 1; return c; };
add('ciphertext bit flipped', kapp, evAad, evNonce, flip(evCt, 0), 'fail');
add('tag bit flipped', kapp, evAad, evNonce, flip(evCt, evCt.length - 1), 'fail');
add('nonce bit flipped', kapp, evAad, flip(evNonce, 0), evCt, 'fail');
add('truncated ciphertext', kapp, evAad, evNonce, evCt.slice(0, evCt.length - 1), 'fail');
for (const c of open_cases) { // self-check the generator
    const out = gcmOpen(unhex(c.key_hex), unhex(c.nonce_hex), unhex(c.ct_hex), unhex(c.aad_hex));
    if ((out !== null) !== (c.expect === 'ok')) throw new Error(`generator disagrees with itself: ${c.name}`);
}

// ---- signature cases (M5)
const digest = unhex(ev.digest_hex), sig = unhex(ev.sig_hex);
const sig_cases = [
    { name: 'author device signature verifies', pub_hex: hex(author.pub), digest_hex: ev.digest_hex, sig_hex: ev.sig_hex, expect: 'ok' },
    { name: 'signature of another device', pub_hex: hex(other.pub), digest_hex: ev.digest_hex, sig_hex: ev.sig_hex, expect: 'fail' },
    { name: 'tampered ciphertext changes the digest', pub_hex: hex(author.pub), digest_hex: hex(signingDigest(evAad, evNonce, flip(evCt, 3))), sig_hex: ev.sig_hex, expect: 'fail' },
    { name: 'tampered nonce changes the digest', pub_hex: hex(author.pub), digest_hex: hex(signingDigest(evAad, flip(evNonce, 2), evCt)), sig_hex: ev.sig_hex, expect: 'fail' },
    { name: 'tampered AAD changes the digest', pub_hex: hex(author.pub), digest_hex: hex(signingDigest(mutate({ u: 'bbbbbbbb-0000-4000-8000-000000000000' }), evNonce, evCt)), sig_hex: ev.sig_hex, expect: 'fail' },
    { name: 'signature bit flipped', pub_hex: hex(author.pub), digest_hex: ev.digest_hex, sig_hex: hex(flip(sig, 5)), expect: 'fail' },
];

// ---- canonical JSON, bundle hash, release signing
const canonical_json = [
    { input: { b: 1, a: [true, null, 'x'], c: { z: 1, y: 'é' } }, output: '{"a":[true,null,"x"],"b":1,"c":{"y":"é","z":1}}' },
    { input: { n: 1.5, m: -0, s: 'line\n"quote"' }, output: '{"m":0,"n":1.5,"s":"line\\n\\"quote\\""}' },
    { input: [], output: '[]' },
];
for (const c of canonical_json) if (canonicalJson(c.input) !== c.output) throw new Error('canonical vector wrong');
const files = [
    { path: 'index.html', bytes: 11, content_utf8: '<html></html' },
    { path: 'app.js', bytes: 20, content_utf8: 'console.log("hi");\n\n\n' },
    { path: 'manifest.json', bytes: 2, content_utf8: '{}' },
].map((f) => ({ path: f.path, content_utf8: f.content_utf8, bytes: new TextEncoder().encode(f.content_utf8).length, sha256: hex(sha256(new TextEncoder().encode(f.content_utf8))) }));
const bundle = { files, bundle_hash: bundleHash(files), bundle_host: bundleHash(files).slice(0, 32) };

const releaseKey = edKeypair(fill(32, 150));
const release = {
    release_id: '11111111-2222-4333-8444-555555555555',
    app_id: 'cl.example',
    version: '1.0.0',
    bundle_hash: bundle.bundle_hash,
    files: files.map((f) => ({ path: f.path, sha256: f.sha256, bytes: f.bytes })),
    manifest: { id: 'cl.example', version: '1.0.0' },
    signed_at: '2026-12-12T00:00:00.000Z',
};
const release_signing = {
    note: 'The manifest here is abbreviated: this vector covers canonical JSON and the signature only. sig = Ed25519(release key, UTF-8(canonical JSON of the record without sig)).',
    public_key_hex: hex(releaseKey.pub),
    record_without_sig: release,
    signing_bytes_hex: hex(new TextEncoder().encode(canonicalJson(release))),
    sig_b64: b64(edSign(releaseKey.priv, new TextEncoder().encode(canonicalJson(release)))),
};

// ---- AppUserId (contract §11.6) for the API package
const idSecret = 'miniapp-id-secret-test-vector';
const app_user_ids = [
    { app_id: 'cl.calendar', server_id: 'srv-1', user_id: 'user-1' },
    { app_id: 'cl.calendar', server_id: 'srv-2', user_id: 'user-1' },
    { app_id: 'cl.boardnight', server_id: 'srv-1', user_id: 'user-1' },
].map((x) => ({ ...x, expected: appUserId(idSecret, x.app_id, x.server_id, x.user_id) }));

const out = {
    version: 1,
    spec: 'docs/plans/apps/contract.md §3, §7.3, §11.6',
    how_to_use: [
        'seal_cases: seal with the given key, nonce and device key; every output must equal the listed hex.',
        'open_cases: AES-256-GCM open with key_hex/nonce_hex/aad_hex over ct_hex (ciphertext || 16-byte tag); result must match `expect`.',
        'sig_cases: Ed25519 verify sig over the 32-byte digest.',
        'channel_key is the epoch key; message decryption uses it directly and must never succeed on app records (M3).',
    ],
    channel_key_hex: hex(channelKey),
    channel_id: base.channel_id,
    install_id: base.install_id,
    author_device_public_key_hex: hex(author.pub),
    author_device_seed_hex: hex(fill(32, 100)),
    seal_cases, open_cases, sig_cases, canonical_json, bundle, release_signing,
    app_user_id: { secret_utf8: idSecret, cases: app_user_ids },
};
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'crypto-v1.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`wrote crypto-v1.json: ${seal_cases.length} seal, ${open_cases.length} open, ${sig_cases.length} sig cases`);
