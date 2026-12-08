/**
 * Publishing a rule set from a moderator's device (moderation Phase 3b-1): build the next version of the chain, put the custom
 * lists in the encrypted policy channel, sign the document with THIS device's identity key (in the Electron main process; the
 * renderer never holds the key), and PUT it. PURE orchestration over injected I/O: the order of steps and every failure
 * mapping is unit-tested; the Rules screen only calls `publishRuleSet` and shows its `message`.
 *
 * Order matters:
 *   1. ensure the policy channel exists and we hold its key (only when there is a custom list);
 *   2. encrypt + post the lists message (BEFORE signing: the manifest names its message id, epoch and hash);
 *   3. build the body (version = head + 1, prev_hash = head.hash), fill `client_part` and the custom list's `content_hash`;
 *   4. `engine.signingBytes` -> main-process Ed25519 -> `sig_b64`;
 *   5. PUT. A 409 means another moderator saved first: nothing is half-applied and the caller rebases.
 */
import type { RuleListDecl, RuleSetBody, RuleSetDocument, RuleTrustedSigner } from '@cipherline/shared';
import type { RulesEngine } from './index';
import { buildBody, CUSTOM_LIST_ID, SLUR_LIST_ID, type BuiltRules } from './rulePresets';
import { encryptLists, type PolicyCrypto } from './policyLists';
import { t } from '../../i18n';

export type PublishFailure =
    | 'conflict'          // another moderator saved first: review and save again
    | 'no_signature'      // the device could not sign (identity key unavailable)
    | 'key_mismatch'      // this device's identity key is not the one the server lists for it: other members would refuse the set
    | 'lists_failed'      // the encrypted lists could not be stored (channel key not ready, network)
    | 'invalid'           // the server refused the document's shape
    | 'pending_migration' // the server has not applied the rules SQL yet
    | 'error';

export type PublishResult = { ok: true; version: number; hash: string } | { ok: false; code: PublishFailure; message: string; current?: { version: number; hash: string | null } };

export interface PublishIo {
    ensurePolicyChannel(): Promise<{ channel_id: string }>;
    /** Make sure this device holds (or mints) the policy channel's sender key. Rejects if it cannot. */
    ensurePolicyKey(channelId: string): Promise<void>;
    postPolicyMessage(channelId: string, enc: { epoch: number; nonce_b64: string; ciphertext_b64: string; signature_b64: string }): Promise<{ id: string }>;
    putRuleSet(doc: RuleSetDocument): Promise<{ ok: true; version: number; hash: string } | { ok: false; code: 'conflict' | 'invalid' | 'pending_migration' | 'error'; message?: string; current?: { version: number; hash: string | null } }>;
    signBytes(bytesB64: string): Promise<{ identityPub: string; sig: string } | null>;
}

export const FAILURE_COPY: Record<PublishFailure, string> = {
    get conflict() { return t('Another moderator changed the rules. Review and save again.'); },
    get no_signature() { return t('This device couldn’t sign the change. Restart Cipherline and try again.'); },
    get key_mismatch() { return t('This device’s key doesn’t match what the server has for it, so other members wouldn’t accept the change. Sign out and back in on this device.'); },
    get lists_failed() { return t('Couldn’t save your word list yet (this server’s keys are still syncing). Try again in a moment.'); },
    get invalid() { return t('The server didn’t accept these rules. Nothing was changed.'); },
    get pending_migration() { return t('Server rules aren’t available yet on this server. Nothing was changed.'); },
    get error() { return t('Couldn’t save the rules. Nothing was changed.'); },
};
const fail = (code: PublishFailure, current?: { version: number; hash: string | null }): PublishResult => ({ ok: false, code, message: FAILURE_COPY[code], current });

const b64 = (u: Uint8Array): string => { let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s); };

export async function publishRuleSet(args: {
    engine: RulesEngine;
    io: PublishIo;
    crypto: PolicyCrypto;
    serverId: string;
    signer: { user_id: string; device_id: string };
    /** The server's current head (version 0 / null hash when there is no rule set yet). */
    head: { version: number; hash: string | null };
    built: BuiltRules;
    /** Trusted signers as the server lists them: used to catch a device-key mismatch before anything is published. */
    signers: RuleTrustedSigner[];
    now: () => number;
}): Promise<PublishResult> {
    const { engine, io } = args;
    let lists: RuleListDecl[] = args.built.lists.map(l => ({ ...l }));
    let clientPart: RuleSetBody['client_part'];

    try {
        // Every client_part list (the custom words, the built-in slurs) goes in ONE encrypted policy message; the signed document carries only hashes.
        const clientLists: Record<string, string[]> = {};
        if (args.built.customList) clientLists[CUSTOM_LIST_ID] = args.built.customList;
        if (args.built.slurList) clientLists[SLUR_LIST_ID] = args.built.slurList;
        for (const [id, entries] of Object.entries(args.built.extraClientLists ?? {})) clientLists[id] = entries;
        // A declared encrypted list whose words this device cannot read (keys still syncing) must never be re-published as an empty promise:
        // the other members' engines would refuse every rule that uses it. Say "not yet" instead.
        if (lists.some(l => l.source === 'client_part' && !(l.id in clientLists))) return fail('lists_failed');
        if (Object.keys(clientLists).length) {
            let enc;
            let channelId: string;
            try {
                channelId = (await io.ensurePolicyChannel()).channel_id;
                await io.ensurePolicyKey(channelId);
                enc = await encryptLists(args.crypto, channelId, args.serverId, args.head.version + 1, clientLists);
            } catch { return fail('lists_failed'); }
            let posted: { id: string };
            try { posted = await io.postPolicyMessage(channelId, enc); } catch { return fail('lists_failed'); }
            clientPart = { channel_id: channelId, message_id: posted.id, epoch: enc.epoch, hash: enc.hash };
            lists = lists.map(l => (l.id in clientLists ? { ...l, content_hash: engine.listHash(clientLists[l.id]) } : l));
        }

        const body = buildBody({
            serverId: args.serverId, version: args.head.version + 1, prevHash: args.head.hash, signer: args.signer, createdAt: args.now(),
            built: { ...args.built, lists },
        });
        if (clientPart) body.client_part = clientPart;

        const bytes = engine.signingBytes(body);
        const signed = await io.signBytes(b64(bytes));
        if (!signed) return fail('no_signature');
        const mine = args.signers.find(s => s.user_id === args.signer.user_id && s.device_id === args.signer.device_id);
        if (mine && mine.public_key_b64 !== signed.identityPub) return fail('key_mismatch');

        const doc: RuleSetDocument = { ...body, sig_b64: signed.sig };
        const put = await io.putRuleSet(doc);
        if (!put.ok) return fail(put.code, put.current);
        return { ok: true, version: put.version, hash: put.hash };
    } catch {
        return fail('error');
    }
}
