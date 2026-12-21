// Generates chain-v1.json deterministically. Run: node packages/shared/miniapps/vectors/gen-chain.mjs
// Throwaway test seeds are used here only; the output holds public keys, messages and signatures, never a seed.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { b64, canonicalJson, edKeypair, edSign, sha256, hex } from './reference.mjs';

const fill = (n, s) => Uint8Array.from({ length: n }, (_, i) => (s + i * 11) & 0xff);
const enc = (s) => new TextEncoder().encode(s);
const root = edKeypair(fill(32, 31));
const root2 = edKeypair(fill(32, 32));
const storeA = edKeypair(fill(32, 61));
const storeB = edKeypair(fill(32, 62));
const legacy = edKeypair(fill(32, 91));
const outsider = edKeypair(fill(32, 92));
const keyId = (k) => hex(sha256(k.pub)).slice(0, 16);
const CERT = 'cipherline-store-cert-v1\n';
const REV = 'cipherline-revocation-v1\n';
const cert = (rootKey, k, serial, nb, na) => {
    const body = { v: 1, kind: 'store-cert', key_id: keyId(k), pubkey: b64(k.pub), serial, not_before: nb, not_after: na };
    return { ...body, sig: b64(edSign(rootKey.priv, enc(CERT + canonicalJson(body)))) };
};
const revocation = (rootKey, seq, ids, rels) => {
    const body = { v: 1, kind: 'revocation', seq, issued_at: '2027-02-01T00:00:00.000Z', revoked_key_ids: ids, revoked_releases: rels };
    return { ...body, sig: b64(edSign(rootKey.priv, enc(REV + canonicalJson(body)))) };
};
const certA = cert(root, storeA, 1, '2026-12-14T00:00:00.000Z', '2027-03-14T00:00:00.000Z');
const certB = cert(root, storeB, 2, '2027-03-01T00:00:00.000Z', '2027-05-30T00:00:00.000Z');
const certForeign = cert(outsider, storeB, 3, '2027-03-01T00:00:00.000Z', '2027-05-30T00:00:00.000Z');
const certLong = cert(root, storeB, 4, '2027-03-01T00:00:00.000Z', '2027-09-01T00:00:00.000Z');
const rel1 = '11111111-2222-4333-8444-555555555555';
const rev1 = revocation(root, 1, [], [rel1]);
const rev2 = revocation(root, 2, [keyId(storeA)], [rel1]);
const revForeign = revocation(outsider, 9, [keyId(storeB)], []);
const T = (s) => Date.parse(s);
const cases = [
    { name: 'store key inside its window', chain: { v: 1, certs: [certA], revocation: null }, now: T('2027-01-10T00:00:00Z'), fresh: true, signer: 'A', signed_at: '2027-01-01T00:00:00.000Z', expect: true },
    { name: 'signed before not_before', chain: { v: 1, certs: [certA], revocation: null }, now: T('2027-01-10T00:00:00Z'), fresh: false, signer: 'A', signed_at: '2026-12-13T23:59:59.000Z', expect: false },
    { name: 'signed after not_after', chain: { v: 1, certs: [certA], revocation: null }, now: T('2027-03-20T00:00:00Z'), fresh: false, signer: 'A', signed_at: '2027-03-14T00:00:01.000Z', expect: false },
    { name: 'expired key, cached release signed inside its window still opens', chain: { v: 1, certs: [certA], revocation: null }, now: T('2027-09-01T00:00:00Z'), fresh: false, signer: 'A', signed_at: '2027-02-01T00:00:00.000Z', expect: true },
    { name: 'expired key more than 30 days, new download refused', chain: { v: 1, certs: [certA], revocation: null }, now: T('2027-09-01T00:00:00Z'), fresh: true, signer: 'A', signed_at: '2027-02-01T00:00:00.000Z', expect: false },
    { name: 'signed_at more than 24 h in the future', chain: { v: 1, certs: [certA], revocation: null }, now: T('2027-01-01T00:00:00Z'), fresh: false, signer: 'A', signed_at: '2027-01-03T00:00:00.000Z', expect: false },
    { name: 'certificate signed by a key that is not a root', chain: { v: 1, certs: [certForeign], revocation: null }, now: T('2027-03-10T00:00:00Z'), fresh: true, signer: 'B', signed_at: '2027-03-05T00:00:00.000Z', expect: false },
    { name: 'certificate longer than 100 days', chain: { v: 1, certs: [certLong], revocation: null }, now: T('2027-03-10T00:00:00Z'), fresh: true, signer: 'B', signed_at: '2027-03-05T00:00:00.000Z', expect: false },
    { name: 'no certificate for the signing key', chain: { v: 1, certs: [certA], revocation: null }, now: T('2027-03-10T00:00:00Z'), fresh: true, signer: 'B', signed_at: '2027-03-05T00:00:00.000Z', expect: false },
    { name: 'revoked key id', chain: { v: 1, certs: [certA], revocation: rev2 }, now: T('2027-02-10T00:00:00Z'), fresh: false, signer: 'A', signed_at: '2027-01-01T00:00:00.000Z', expect: false },
    { name: 'revocation list not signed by a root is ignored', chain: { v: 1, certs: [certB], revocation: revForeign }, now: T('2027-03-10T00:00:00Z'), fresh: true, signer: 'B', signed_at: '2027-03-05T00:00:00.000Z', expect: true },
    { name: 'legacy key still works with no window', chain: null, now: T('2027-03-10T00:00:00Z'), fresh: true, signer: 'legacy', signed_at: '2026-12-01T00:00:00.000Z', expect: true },
    { name: 'two certificates, second key works', chain: { v: 1, certs: [certA, certB], revocation: rev1 }, now: T('2027-03-10T00:00:00Z'), fresh: true, signer: 'B', signed_at: '2027-03-05T00:00:00.000Z', expect: true },
];
const out = {
    description: 'Signing chain vectors (docs/plans/apps/signing-chain.md). Public data only. Each case: does a release signed by `signer` at `signed_at` verify given the chain, `now` (ms) and `fresh`?',
    roots: [b64(root.pub)],
    legacy: [b64(legacy.pub)],
    signers: { A: b64(storeA.pub), B: b64(storeB.pub), legacy: b64(legacy.pub) },
    revoked_releases_in: { rev1: [rel1] },
    cases,
    revocation_rollback: { kept: rev2, incoming: rev1, expect_seq: 2 },
    bad_certs: [
        { name: 'tampered serial', cert: { ...certA, serial: 9 } },
        { name: 'key_id mismatch', cert: { ...certA, key_id: '0000000000000000' } },
        { name: 'unknown field', cert: { ...certA, extra: 1 } },
        { name: 'wrong prefix (signed as a release would be)', cert: (() => { const b = { v: 1, kind: 'store-cert', key_id: keyId(storeB), pubkey: b64(storeB.pub), serial: 5, not_before: '2027-03-01T00:00:00.000Z', not_after: '2027-05-30T00:00:00.000Z' }; return { ...b, sig: b64(edSign(root.priv, enc(canonicalJson(b)))) }; })() },
    ],
    other_root: b64(root2.pub),
};
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'chain-v1.json'), JSON.stringify(out, null, 2) + '\n');
console.log('wrote chain-v1.json', cases.length, 'cases');
