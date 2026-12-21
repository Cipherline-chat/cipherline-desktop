/**
 * The REAL io behind `runClientSteps`: the existing rules-publish path (rulesPublish.ts + rulesRegistry.ts: the device signs, the lists are encrypted into the
 * policy channel, one atomic PUT) and the ordinary encrypted channel-message path for info cards. Wiring only; the decisions are in clientSteps.ts.
 */
import axios from 'axios';
import type { RuleTrustedSigner } from '@cipherline/shared';
import { apiUrl } from '../apiPath';
import { buildRules, stateFromDocument, suggestedPresetsForLevel } from '../rules/rulePresets';
import { publishRuleSet } from '../rules/rulesPublish';
import type { RulesRuntime } from '../rules/rulesRuntime';
import { bindRulesSession, getRulesEngine, getRulesSession, noteServerChannels, openRulesRuntime, policyCrypto, publishIoFor } from '../rules/rulesRegistry';
import { CardStepError, mergeTemplateRules, type ClientStepsIo } from './clientSteps';
import type { BlueprintApi } from './blueprintApi';
import { t } from '../../i18n';

/** The refusals the channel-message route gives for a rule-set reason (apps/api/src/servers/rules/rules-post-gate.ts). */
const RULES_REFUSALS = new Set(['RULESET_STALE', 'RULESET_ENGINE_TOO_OLD']);
const refusalCode = (e: unknown): string | undefined => (e as { response?: { data?: { code?: unknown } } })?.response?.data?.code as string | undefined;

/**
 * Bring this device's runtime up to `version` (the set it just signed). `refresh` never throws and is single-flight, so a refresh
 * that was already running when the PUT landed returns the OLD head: hence the loop. Bounded: a set this device cannot verify
 * stays where it is, and the post that follows says so instead of hanging.
 */
async function catchUp(rt: RulesRuntime | null, version: number): Promise<void> {
    for (let i = 0; i < 3 && rt && rt.getState().version < version; i++) await rt.refresh(true);
}

export function deviceClientStepsIo(a: { serverId: string; token: string | null; userId: string | null; deviceId: string | null; api: BlueprintApi; via?: 'mcp' }): ClientStepsIo {
    const { serverId, token, userId, deviceId, api, via } = a;
    const auth = { headers: { Authorization: `Bearer ${token ?? ''}` } };
    return {
        async publishRules(step) {
            if (!token || !userId || !deviceId) return { ok: false, message: t('Sign in again to publish the filters.') };
            if (!getRulesSession() || getRulesSession()!.userId !== userId) bindRulesSession({ token, userId, deviceId });
            const rt = await openRulesRuntime(serverId);
            await rt?.refresh(true); // the head we chain onto is the server's CURRENT one
            const engine = await getRulesEngine();
            const doc = rt?.getDocument() ?? null;
            const head = doc ? { version: doc.version, hash: engine.contentHash(doc) } : { version: 0, hash: null as string | null };
            const read = stateFromDocument(doc, rt?.getLists()['custom.words'] ?? null, rt?.getLists() ?? {});
            // The server's protection level (just set by the template): Balanced and Strict also turn on "Block slurs".
            let level: string | undefined;
            try { level = (await axios.get(apiUrl`/servers/${serverId}/safety`, auth)).data?.level; } catch { level = undefined; }
            const merged = mergeTemplateRules({ state: read.state, foreignRules: read.foreignRules, foreignLists: read.foreignLists, foreignListEntries: read.foreignListEntries }, step,
                undefined, doc ? {} : suggestedPresetsForLevel(level));
            let signers: RuleTrustedSigner[] = [];
            try { signers = (await axios.get(apiUrl`/servers/${serverId}/ruleset/signers`, auth)).data?.signers ?? []; } catch { /* the key check is skipped; the server and every verifier still check */ }
            const res = await publishRuleSet({
                engine, io: publishIoFor(serverId, { via }), crypto: policyCrypto, serverId, signer: { user_id: userId, device_id: deviceId }, head,
                built: buildRules(merged.state, merged.foreign), signers, now: () => Math.floor(Date.now() / 1000),
            });
            if (!res.ok) return { ok: false, message: res.message };
            // Every channel post declares the rule-set version it was checked against, and the server refuses an older one
            // (409 RULESET_STALE) on any channel a Block rule covers: every template's filters cover every channel. Until now nothing
            // moved this runtime off the version it read BEFORE this publish except the `server:ruleset` event's 0-10 s jittered
            // refetch, so the info cards posted a moment later were refused on every template that has them.
            await catchUp(rt, res.version);
            return { ok: true };
        },
        async postCard(channelId, card, fallbackText) {
            const session = getRulesSession();
            if (!session) throw new CardStepError('error', 'not signed in');
            // 1. This channel's sender key on THIS device. The creator's device mints it when the server never had one (a channel the
            //    template just made), otherwise pulls + asks; bounded, so a slow key never hangs the dialog.
            try { await publishIoFor(serverId).ensurePolicyKey(channelId); } catch { throw new CardStepError('keys', 'channel key not ready'); }
            let enc: Awaited<ReturnType<typeof policyCrypto.encrypt>>;
            try { enc = await policyCrypto.encrypt(JSON.stringify({ type: 'card', card, fallback_text: fallbackText }), channelId); }
            catch { throw new CardStepError('keys', 'could not encrypt for this channel'); }
            // 2. The declared rule-set version. The rules interceptor stamps it from the runtime of the server it maps the channel to;
            //    a brand-new server's channel list may not have reached RulesHost yet, and an unmapped channel declares NO version
            //    (412 RULESET_ENGINE_TOO_OLD). Map it and make sure the runtime exists before posting.
            noteServerChannels(serverId, [channelId]);
            const rt = await openRulesRuntime(serverId);
            const post = () => axios.post(apiUrl`/channels/${channelId}/messages`, { sender_device_id: session.deviceId, ...enc }, { headers: { ...auth.headers, 'x-device-id': session.deviceId } });
            try {
                return { id: (await post()).data.id as string };
            } catch (first) {
                let last: unknown = first;
                // Someone changed the rules between our catch-up and this post: fetch the new set once and resend (the composer's rule).
                if (refusalCode(first) === 'RULESET_STALE' && rt) {
                    await rt.refresh(true);
                    try { return { id: (await post()).data.id as string }; } catch (again) { last = again; }
                }
                if (RULES_REFUSALS.has(refusalCode(last) ?? '')) throw new CardStepError('rules', refusalCode(last));
                throw new CardStepError('error', (last as Error)?.message);
            }
        },
        pinCard: (channelId, messageId, position) => api.pinCard(serverId, channelId, messageId, position),
    };
}
