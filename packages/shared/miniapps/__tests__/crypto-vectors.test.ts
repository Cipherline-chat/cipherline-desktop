import { describe, expect, it } from 'vitest';
import {
    buildAad, hkdfInfo, hkdfSalt, sealPlaintext, signingDigest, toHex, fromHex, aadMatchesRow, type HostFacts, type SealContext,
} from '../index';
import {
    appUserId, deriveKapp, edVerify, gcmOpen, gcmSeal, sealRecord, edKeypair, hex, unhex,
} from '../vectors/reference.mjs';
import v from '../vectors/crypto-v1.json';

describe('crypto-v1 vectors: the TypeScript helpers reproduce the reference', () => {
    it.each(v.seal_cases)('seal case $name: AAD, plaintext and digest from shared/miniapps/seal.ts', (c) => {
        expect(toHex(buildAad(c.ctx as SealContext))).toBe(c.aad_hex);
        expect(toHex(sealPlaintext(c.type, c.body, (c as { h?: HostFacts }).h))).toBe(c.plaintext_hex);
        expect(toHex(signingDigest(fromHex(c.aad_hex), fromHex(c.nonce_hex), fromHex(c.ct_hex)))).toBe(c.digest_hex);
    });
    it.each(v.seal_cases)('seal case $name: full seal with the reference primitives is byte-identical', (c) => {
        const author = edKeypair(unhex(v.author_device_seed_hex));
        expect(hex(author.pub)).toBe(v.author_device_public_key_hex);
        const r = sealRecord({ channelKey: unhex(v.channel_key_hex), ctx: c.ctx, type: c.type, body: c.body, h: (c as { h?: HostFacts }).h, nonce: unhex(c.nonce_hex), devicePriv: author.priv });
        expect(hex(r.kapp)).toBe(c.k_app_hex);
        expect(hex(r.ct)).toBe(c.ct_hex);
        expect(hex(r.sig)).toBe(c.sig_hex);
    });
    it('HKDF inputs are the contract strings', () => {
        expect(new TextDecoder().decode(hkdfSalt(v.channel_id))).toBe(v.channel_id);
        expect(new TextDecoder().decode(hkdfInfo(v.install_id))).toBe(`cipherline/miniapp/v1|${v.install_id}`);
        expect(hex(deriveKapp(unhex(v.channel_key_hex), v.channel_id, v.install_id))).toBe(v.seal_cases[0].k_app_hex);
    });
    it('AAD field order does not matter (canonical), values do', () => {
        const c = v.seal_cases[0].ctx as SealContext;
        expect(toHex(buildAad({ ...c }))).toBe(v.seal_cases[0].aad_hex);
        expect(toHex(buildAad({ ...c, epoch: 4 }))).not.toBe(v.seal_cases[0].aad_hex);
        const a = JSON.parse(new TextDecoder().decode(buildAad(c)));
        expect(a.d).toBe('miniapp-event/v1');
        expect(Object.keys(a).sort()).toEqual(['c', 'd', 'dv', 'e', 'i', 'k', 's', 'u', 'x']);
    });
});

describe('M3 / M5: every open case and signature case behaves as listed', () => {
    it.each(v.open_cases)('open: $name', (c) => {
        const out = gcmOpen(unhex(c.key_hex), unhex(c.nonce_hex), unhex(c.ct_hex), unhex(c.aad_hex));
        if (c.expect === 'ok') {
            expect(out).not.toBeNull();
            expect(hex(out!)).toBe((c as { plaintext_hex: string }).plaintext_hex);
        } else expect(out).toBeNull();
    });
    it.each(v.sig_cases)('signature: $name', (c) => {
        expect(edVerify(unhex(c.pub_hex), unhex(c.digest_hex), unhex(c.sig_hex))).toBe(c.expect === 'ok');
    });
    it('the suite covers the required M3 failures in both directions', () => {
        const names = v.open_cases.map((c) => c.name).join('\n');
        expect(names).toMatch(/event ciphertext opened with the raw channel key/);
        expect(names).toMatch(/message ciphertext opened under K_app/);
        expect(v.open_cases.filter((c) => c.expect === 'fail').length).toBeGreaterThanOrEqual(15);
        expect(new Set(v.seal_cases.map((c) => c.ctx.kind))).toEqual(new Set(['event', 'snapshot', 'file_meta']));
    });
    it('a server that swaps a record between kinds is caught by the row check', () => {
        const ctx = v.seal_cases[0].ctx as SealContext;
        expect(aadMatchesRow(ctx, { kind: 'event', session_id: ctx.session_id })).toBe(true);
        expect(aadMatchesRow(ctx, { kind: 'snapshot' })).toBe(false);
        expect(aadMatchesRow(ctx, { author_user_id: 'someone-else' })).toBe(false);
    });
    it('sealing twice with different nonces gives different ciphertexts (nonce is required input)', () => {
        const kapp = unhex(v.seal_cases[0].k_app_hex);
        const pt = unhex(v.seal_cases[0].plaintext_hex), aad = unhex(v.seal_cases[0].aad_hex);
        expect(hex(gcmSeal(kapp, new Uint8Array(12).fill(1), pt, aad))).not.toBe(hex(gcmSeal(kapp, new Uint8Array(12).fill(2), pt, aad)));
    });
});

describe('AppUserId vectors (for the API package)', () => {
    it.each(v.app_user_id.cases)('$app_id / $server_id / $user_id', (c) => {
        expect(appUserId(v.app_user_id.secret_utf8, c.app_id, c.server_id, c.user_id)).toBe(c.expected);
    });
    it('differs per app and per server (M9)', () => {
        const [a, b, c] = v.app_user_id.cases.map((x) => x.expected);
        expect(new Set([a, b, c]).size).toBe(3);
    });
});
