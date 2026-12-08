/** Test helpers: real Ed25519 keys (Node crypto), real WASM engine, a fake "server" for the rules API. Tests only. */
import { generateKeyPairSync, sign as nodeSign, type KeyObject } from 'node:crypto';
import type { RuleSetBody, RuleSetDocument, RuleTrustedSigner } from '@cipherline/shared';
import type { RulesEngine } from './index';
import type { CachedRules, ListsFetch, RulesApi, RulesCache, RuleSetWire } from './rulesRuntime';
import { t } from '../../i18n';

export interface TestDevice { user_id: string; device_id: string; privateKey: KeyObject; publicKeyB64: string }

export function makeDevice(user_id = 'mod1', device_id = 'dev1'): TestDevice {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const spki = publicKey.export({ format: 'der', type: 'spki' });
    return { user_id, device_id, privateKey, publicKeyB64: Buffer.from(spki.subarray(spki.length - 32)).toString('base64') };
}

export const signerOf = (d: TestDevice): RuleTrustedSigner => ({
    user_id: d.user_id, device_id: d.device_id, public_key_b64: d.publicKeyB64, can_manage_safety: true, can_manage_automations: true,
});

export function signDoc(engine: RulesEngine, body: RuleSetBody, d: TestDevice): RuleSetDocument {
    const sig = nodeSign(null, Buffer.from(engine.signingBytes(body)), d.privateKey).toString('base64');
    return { ...body, sig_b64: sig };
}

export const SERVER = 'srv-1';

export function bodyOf(version: number, prev: string | null, d: TestDevice, rules: RuleSetBody['rules'], extra: Partial<RuleSetBody> = {}): RuleSetBody {
    return {
        schema: 'cipherline.ruleset/v1', server_id: SERVER, version, prev_hash: prev, min_engine: 1,
        signer: { user_id: d.user_id, device_id: d.device_id }, created_at: 1_800_000_000 + version, rules, lists: [], ...extra,
    };
}

export const BLOCK_INVITES = { id: 'preset.invite_links', get name() { return t('No invite links'); }, kind: 'links', params: { mode: 'deny', block_invites: true }, actions: [{ type: 'block' }, { type: 'flag' }], get explanation() { return t('We had a spam wave.'); } };

/** An in-memory stand-in for the server's rules endpoints. */
export class FakeServer {
    doc: RuleSetDocument | null = null;
    hash: string | null = null;
    signers: RuleTrustedSigner[] = [];
    policyChannelId: string | null = 'policy-1';
    lists: ListsFetch = { kind: 'ok', lists: {} };
    calls = { getRuleSet: 0, getSigners: 0, getLists: 0 };
    etagOf = () => (this.doc ? `"v${this.doc.version}"` : '"v0"');
    failSigners = false;

    api: RulesApi = {
        getRuleSet: async (etag) => {
            this.calls.getRuleSet++;
            const e = this.etagOf();
            if (etag && etag === e) return { status: 304, etag: e };
            const body: RuleSetWire = this.doc ? { version: this.doc.version, hash: this.hash ?? undefined, engine_level: this.doc.min_engine, doc: this.doc, policy_channel_id: this.policyChannelId } : { version: 0, policy_channel_id: this.policyChannelId };
            return { status: 200, etag: e, body };
        },
        getSigners: async () => { this.calls.getSigners++; if (this.failSigners) throw new Error('offline'); return this.signers; },
        getLists: async () => { this.calls.getLists++; return this.lists; },
    };

    publish(engine: RulesEngine, doc: RuleSetDocument): void { this.doc = doc; this.hash = engine.contentHash(doc); }
}

export class MemoryCache implements RulesCache {
    value: CachedRules | null = null;
    saves = 0;
    load() { return this.value ? structuredClone(this.value) : null; }
    save(c: CachedRules) { this.value = structuredClone(c); this.saves++; }
    clear() { this.value = null; }
}
