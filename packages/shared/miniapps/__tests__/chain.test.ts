import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { keyIdOf, mergeChain, resolveTrust, validateCert, verifyCert, windowAllows } from '../chain';
import vectors from '../vectors/chain-v1.json';

const edVerify = (pub: Uint8Array, msg: Uint8Array, sig: Uint8Array) =>
    verify(null, msg, createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(pub)]), format: 'der', type: 'spki' }), sig);
const signers = vectors.signers as Record<string, string>;

describe('chain-v1 golden vectors', () => {
    for (const c of vectors.cases) {
        it(c.name, () => {
            const t = resolveTrust({ roots: vectors.roots, legacy: vectors.legacy, chain: c.chain, now: c.now, fresh: c.fresh, verify: edVerify });
            const key = t.keys.find((k) => k.pubkey === signers[c.signer]);
            const ok = !!key && windowAllows(key, c.signed_at, c.now);
            expect(ok).toBe(c.expect);
        });
    }
    it('every bad certificate is refused', () => {
        for (const b of vectors.bad_certs) expect(verifyCert(b.cert, vectors.roots, edVerify), b.name).not.toEqual([]);
    });
    it('a different root does not verify the real certificate', () => {
        const good = vectors.cases[0].chain!.certs[0];
        expect(verifyCert(good, [vectors.other_root], edVerify)).not.toEqual([]);
        expect(verifyCert(good, vectors.roots, edVerify)).toEqual([]);
    });
    it('key ids match', () => {
        const c = vectors.cases[0].chain!.certs[0];
        expect(keyIdOf(c.pubkey)).toBe(c.key_id);
        expect(validateCert(c)).toEqual([]);
    });
    it('revocation never rolls back', () => {
        const { kept, incoming, expect_seq } = vectors.revocation_rollback;
        const merged = mergeChain({ v: 1, certs: [], revocation: kept }, { v: 1, certs: [], revocation: incoming }, vectors.roots, edVerify);
        expect(merged).toBeNull();
        const up = mergeChain({ v: 1, certs: [], revocation: incoming }, { v: 1, certs: [], revocation: kept }, vectors.roots, edVerify);
        expect(up?.revocation?.seq).toBe(expect_seq);
    });
    it('revoked releases flow into the trust result', () => {
        const t = resolveTrust({ roots: vectors.roots, legacy: [], chain: vectors.cases.find((c) => c.name.startsWith('two certificates'))!.chain, now: vectors.cases[0].now, fresh: false, verify: edVerify });
        expect(t.revoked_releases).toEqual(vectors.revoked_releases_in.rev1);
    });
    it('no roots and no legacy key: nothing is trusted', () => {
        const t = resolveTrust({ roots: [], legacy: [], chain: vectors.cases[0].chain, now: vectors.cases[0].now, fresh: true, verify: edVerify });
        expect(t.keys).toEqual([]);
    });
});
