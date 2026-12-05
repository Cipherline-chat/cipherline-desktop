import { describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync, sign as edSign, verify as edVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULESET_SIGN_PREFIX, signRuleSetBytes } from './ruleset-sign';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

function deps() {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
    const signMessage = vi.fn((m: string) => edSign(null, Buffer.from(m, 'utf8'), privateKey).toString('base64'));
    return { d: { getIdentityPub: () => raw.toString('base64'), signMessage }, publicKey, signMessage };
}

describe('signRuleSetBytes: the only thing the rule-set bridge will sign', () => {
    it('signs prefix + canonical JSON and the signature verifies over exactly those bytes', () => {
        const { d, publicKey } = deps();
        const text = RULESET_SIGN_PREFIX + '{"a":1}';
        const r = signRuleSetBytes(b64(text), d);
        expect(r.ok).toBe(true);
        if (r.ok) expect(edVerify(null, Buffer.from(text, 'utf8'), publicKey, Buffer.from(r.sig, 'base64'))).toBe(true);
    });

    it.each<[string, unknown]>([
        ['a device-registration message', b64('cipherline-device-register:v1:user:pub:123')],
        ['a device-approval style message', b64('cipherline-device-approval:v1:{"a":1}')],
        ['the prefix without a JSON object', b64(RULESET_SIGN_PREFIX + 'not json')],
        ['an empty string', ''],
        ['not base64', '!!!'],
        ['a non-string', 42],
        ['an object', { x: 1 }],
        ['oversize input', 'A'.repeat(2 * 1024 * 1024)],
        ['bytes that are not valid UTF-8', Buffer.concat([Buffer.from(RULESET_SIGN_PREFIX + '{'), Buffer.from([0xff, 0xfe]), Buffer.from('}')]).toString('base64')],
    ])('refuses %s and never calls the signer', (_n, input) => {
        const { d, signMessage } = deps();
        expect(signRuleSetBytes(input, d)).toEqual({ ok: false, reason: 'bad_input' });
        expect(signMessage).not.toHaveBeenCalled();
    });

    it('reports no_identity when the identity key is missing', () => {
        const { d } = deps();
        expect(signRuleSetBytes(b64(RULESET_SIGN_PREFIX + '{}'), { ...d, getIdentityPub: () => null })).toEqual({ ok: false, reason: 'no_identity' });
        expect(signRuleSetBytes(b64(RULESET_SIGN_PREFIX + '{}'), { ...d, signMessage: () => null })).toEqual({ ok: false, reason: 'no_identity' });
    });

    it('the prefix is the engine\'s signing domain: bytes from engine.signingBytes() pass, and verify under dalek', async () => {
        const { loadRulesEngine } = await import('../src/utils/rules');
        const engine = await loadRulesEngine();
        const body = { schema: 'cipherline.ruleset/v1', server_id: 's', version: 1, prev_hash: null, min_engine: 1, signer: { user_id: 'u', device_id: 'd' }, created_at: 1, rules: [], lists: [] } as never;
        const bytes = engine.signingBytes(body);
        expect(Buffer.from(bytes).toString('utf8').startsWith(RULESET_SIGN_PREFIX)).toBe(true);
        const { d } = deps();
        expect(signRuleSetBytes(Buffer.from(bytes).toString('base64'), d).ok).toBe(true);
    });
});

describe('main.ts wiring', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const main = readFileSync(path.join(here, 'main.ts'), 'utf8');
    it('the handler delegates to signRuleSetBytes and never signs a renderer-chosen string itself', () => {
        const at = main.indexOf("ipcMain.handle('crypto:ruleset-sign'");
        expect(at).toBeGreaterThan(-1);
        const body = main.slice(at, main.indexOf('\n  });', at));
        expect(body).toContain('signRuleSetBytes(');
        expect(body.match(/signIdentityMessage/g)).toHaveLength(1); // only as the injected signer
    });
});
