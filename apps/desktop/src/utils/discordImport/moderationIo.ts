/**
 * The REAL io behind `applyModeration` (moderationApply.ts): the existing rules-publish path (rulesPublish.ts + rulesRegistry.ts: this device
 * signs, the word lists are encrypted into the policy channel, one atomic PUT) and the ordinary safety route. Wiring only; the decisions are in
 * moderationApply.ts / moderationPlan.ts.
 */
import axios from 'axios';
import type { RuleTrustedSigner } from '@cipherline/shared';
import { apiUrl } from '../apiPath';
import { buildBody, buildRules, stateFromDocument } from '../rules/rulePresets';
import { publishRuleSet } from '../rules/rulesPublish';
import { bindRulesSession, getRulesEngine, getRulesSession, openRulesRuntime, policyCrypto, publishIoFor } from '../rules/rulesRegistry';
import { IMPORT_RULE_PREFIX } from './moderationPlan';
import { preflightIssues, type ModerationApplyDeps } from './moderationApply';
import { t } from '../../i18n';

const isImportId = (id: string) => id.startsWith(IMPORT_RULE_PREFIX);

export function deviceModerationDeps(a: { serverId: string; token: string | null; userId: string | null; deviceId: string | null }): ModerationApplyDeps {
    const { serverId, token, userId, deviceId } = a;
    const auth = { headers: { Authorization: `Bearer ${token ?? ''}` } };
    return {
        async preflight(rules, lists, entries) {
            const engine = await getRulesEngine();
            const declared = lists.map(l => (l.source === 'client_part' ? { ...l, content_hash: engine.listHash(entries[l.id] ?? []) } : l));
            const body = buildBody({
                serverId, version: 1, prevHash: null, signer: { user_id: userId ?? '', device_id: deviceId ?? '' }, createdAt: Math.floor(Date.now() / 1000),
                built: { rules, lists: declared, customList: null, slurList: null },
            });
            const set = engine.loadUnverified(body, entries); // authored right here: nothing from the network
            try { return preflightIssues(set.info); } finally { set.dispose(); }
        },
        async publishRules(set) {
            if (!token || !userId || !deviceId) return { ok: false, message: t('Sign in again, then add them.') };
            if (!getRulesSession() || getRulesSession()!.userId !== userId) bindRulesSession({ token, userId, deviceId });
            const rt = await openRulesRuntime(serverId);
            await rt?.refresh(true); // the head we chain onto is the server's CURRENT one
            const engine = await getRulesEngine();
            const doc = rt?.getDocument() ?? null;
            const head = doc ? { version: doc.version, hash: engine.contentHash(doc) } : { version: 0, hash: null as string | null };
            const words = rt?.getLists()['custom.words'] ?? null;
            if (doc?.rules.some(r => r.id === 'preset.custom_words') && words === null) return { ok: false, message: t('The existing word list could not be read on this device yet.') };
            const read = stateFromDocument(doc, words, rt?.getLists() ?? {});
            // A retry replaces what an earlier run of this import wrote; everything else on the server is carried through untouched.
            const keepEntries: Record<string, string[]> = {};
            for (const [id, e] of Object.entries(read.foreignListEntries)) if (!isImportId(id)) keepEntries[id] = e;
            const state = set.media && !read.state.explicitBlur ? { ...read.state, explicitBlur: { on: true } } : read.state;
            const built = buildRules(state, {
                rules: [...read.foreignRules.filter(r => !isImportId(r.id)), ...set.rules],
                lists: [...read.foreignLists.filter(l => !isImportId(l.id)), ...set.lists],
                listEntries: { ...keepEntries, ...set.listEntries },
            });
            let signers: RuleTrustedSigner[] = [];
            try { signers = (await axios.get(apiUrl`/servers/${serverId}/ruleset/signers`, auth)).data?.signers ?? []; } catch { /* the key check is skipped; the server and every verifier still check */ }
            // A brand-new server's policy-channel key may still be syncing for a few seconds: wait and try again before giving up.
            let res = await publishOnce();
            for (let i = 0; i < 3 && !res.ok && res.code === 'lists_failed'; i++) {
                await new Promise(r => setTimeout(r, 2500));
                res = await publishOnce();
            }
            return res.ok ? { ok: true } : { ok: false, message: res.message };
            async function publishOnce() {
                return publishRuleSet({
                    engine, io: publishIoFor(serverId), crypto: policyCrypto, serverId, signer: { user_id: userId as string, device_id: deviceId as string }, head,
                    built, signers, now: () => Math.floor(Date.now() / 1000),
                });
            }
        },
        async putSafety(body) {
            try {
                await axios.put(apiUrl`/servers/${serverId}/safety`, body, auth);
                return { ok: true };
            } catch (e) {
                const m = (e as { response?: { data?: { message?: unknown } } }).response?.data?.message;
                return { ok: false, message: typeof m === 'string' && m ? m : t('The server did not accept it.') };
            }
        },
    };
}

