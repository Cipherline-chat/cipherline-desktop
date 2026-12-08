/**
 * The device half of "turn a filter on / off, set the custom word list" for an approved change set: the SAME rules-publish path the Rules screen and
 * "Apply a template" use (the device signs the rule set, the custom list is encrypted into the policy channel, one atomic PUT chained onto the
 * server's current head). Read here, patch (batch.ts applyRulesPatch), publish.
 *
 * SAFETY: if the server already has a custom word list that this device cannot decrypt yet (keys still syncing), `read` returns null instead of
 * an empty list: publishing a patch over a list we could not read would silently drop the existing words.
 */
import axios from 'axios';
import type { RuleTrustedSigner } from '@cipherline/shared';
import { apiUrl } from '../apiPath';
import { buildRules, stateFromDocument, CUSTOM_LIST_ID } from '../rules/rulePresets';
import { publishRuleSet } from '../rules/rulesPublish';
import { getRulesEngine, getRulesSession, openRulesRuntime, policyCrypto, publishIoFor } from '../rules/rulesRegistry';
import { applyRulesPatch, type RulesPatch } from './batch';
import type { RulesState } from './batchOps';
import { t } from '../../i18n';

/** FNV-1a (64-bit, hex): a change detector for "did the filters change while the user was reviewing", not a security hash. */
export function fnv1a64(s: string): string {
    let h = 0xcbf29ce484222325n;
    for (let i = 0; i < s.length; i++) { h ^= BigInt(s.charCodeAt(i)); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; }
    return h.toString(16).padStart(16, '0');
}

async function readAll(serverId: string) {
    const rt = await openRulesRuntime(serverId);
    if (!rt) return null;
    await rt.refresh(true);
    const doc = rt.getDocument();
    const words = rt.getLists()[CUSTOM_LIST_ID] ?? null;
    const hasCustom = !!doc?.rules.some((r) => r.id === 'preset.custom_words');
    if (hasCustom && words === null) return null; // cannot read the existing list: never overwrite blind
    const read = stateFromDocument(doc, words, rt.getLists());
    return { rt, doc, read };
}

export async function readRulesState(serverId: string): Promise<RulesState | null> {
    const r = await readAll(serverId);
    if (!r) return null;
    const { state, foreignRules } = r.read;
    const fp = fnv1a64(JSON.stringify([r.doc?.version ?? 0, state.enabled, state.advanced, state.customWords, state.customListName, foreignRules.map((x) => x.id)]));
    return { state, fingerprint: fp };
}

export async function publishRulesPatch(serverId: string, patch: RulesPatch): Promise<{ ok: true } | { ok: false; message: string }> {
    const session = getRulesSession();
    if (!session) return { ok: false, message: t('Sign in again to publish the filters.') };
    const r = await readAll(serverId);
    if (!r) return { ok: false, message: t('The filters could not be read on this device yet.') };
    const engine = await getRulesEngine();
    const head = r.doc ? { version: r.doc.version, hash: engine.contentHash(r.doc) } : { version: 0, hash: null as string | null };
    const next = applyRulesPatch(r.read.state, patch);
    const auth = { headers: { Authorization: `Bearer ${session.token}` } };
    let signers: RuleTrustedSigner[] = [];
    try { signers = (await axios.get(apiUrl`/servers/${serverId}/ruleset/signers`, auth)).data?.signers ?? []; } catch { /* the key check is skipped; the server and every verifier still check */ }
    const res = await publishRuleSet({
        engine, io: publishIoFor(serverId, { via: 'mcp' }), crypto: policyCrypto, serverId, signer: { user_id: session.userId, device_id: session.deviceId }, head,
        built: buildRules(next, { rules: r.read.foreignRules, lists: r.read.foreignLists, listEntries: r.read.foreignListEntries }), signers, now: () => Math.floor(Date.now() / 1000),
    });
    return res.ok ? { ok: true } : { ok: false, message: res.message };
}
