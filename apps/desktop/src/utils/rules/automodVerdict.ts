/**
 * Automod on a moderator's device (moderation plan 5.3): what to do about ONE flagged message this device has fetched, checked the
 * signature of and decrypted itself. PURE: the rules are injected (the running RulesRuntime in the app, the real WASM engine in tests), so
 * every judgement below is unit-tested end to end.
 *
 * Two questions, in this order:
 *  1. Does the server's rule set (the version this device is running) really hit this message? A receiver's flag is only a hint: the
 *     receivers are members' apps, and any one of them may be modified. No hit = `not_confirmed`, nothing happens.
 *  2. Could an UNMODIFIED app have sent it? Every honest send path that stamps a rule-set version checks the message against exactly that
 *     version first and refuses to send what a Block rule stops (ChatPane's composer and retry, the notification quick reply). So a plain
 *     text message whose stamp EQUALS the version this device runs, and which a Block rule stops when re-checked the way the sender's app
 *     checks (`pre_send`, display text, the author's roles), was sent by an app that skipped the check: `bypass`, and the owner's stronger
 *     action applies. Any doubt makes it an ordinary hit instead, never a bypass:
 *       - an edit (edits are not checked before sending; they are judged like any other hit);
 *       - a sticker (its text is generated, not typed or checked);
 *       - a stamp that differs from the running version (the rules changed in between), or no stamp at all (an older app, or a moderator's
 *         mod-log copy, which the server never stamps);
 *       - the author's roles are unknown (a role can exempt someone from a rule, and a missing fact must never convict);
 *       - the author's roles changed around or after the send, or the server could not say (`authorRolesStable`): their roles at send time,
 *         which decided what their app allowed, are then unknown. Example: an exempt role taken away after the message was sent.
 *
 * The rules' own server actions are the engine's to choose (it already drops punishments for the owner / admins and kick / ban unless the
 * owner allowed them); this module only maps them onto the moderation routes. `test` rules never act: the engine reports them separately
 * and they never change the outcome.
 */
import type { RuleEvalAuthor, RuleEvalMessage, RuleEvalMode, RuleVerdict } from '@cipherline/shared';
import { ruleMentionsFromContent } from './ruleMentions';
import { mentionsToDisplayText } from '../mentionTokens';
import type { RulesRuntime } from './rulesRuntime';
import { t } from '../../i18n';

export type AutomodBypassAction = 'delete' | 'delete_timeout' | 'delete_kick' | 'delete_ban';

export interface AutomodSettings {
    allowKickBan: boolean;
    bypassAction: AutomodBypassAction;
    bypassTimeoutSecs: number;
}

/** The rules as this device runs them. `version` 0 = the server has no rule set. */
export interface VerifierRules {
    version: number;
    evaluate(channelId: string, message: RuleEvalMessage, mode: RuleEvalMode, author: RuleEvalAuthor, opts: { allowKickBan: boolean }): RuleVerdict | null;
    ruleName(ruleId: string): string | null;
}

export interface FlaggedMessage {
    channelId: string;
    /** The decrypted, signature-checked content. */
    content: unknown;
    /** The rule-set version the sender's app declared for this row (null = none recorded). */
    stampedVersion: number | null;
    authorUserId: string;
    /** The author's roles NOW (the server's view from the claim, else the member list); null = unknown. */
    authorRoles: readonly string[] | null;
    /**
     * The server says the author's roles did not change from 10 minutes before the send until now, so their roles at send time are the
     * roles above. Anything but `true` (changed, or the server could not tell) rules a bypass out.
     */
    authorRolesStable?: boolean;
    authorIsOwner?: boolean;
    /** Only set when known; a missing fact never exempts anyone. */
    authorIsAdmin?: boolean;
    /** When the author joined the server (unix seconds). Only set when known; unknown = the engine treats the author as brand new. */
    authorJoinedAt?: number;
}

export type AutomodVerdictKind = 'confirmed' | 'bypass' | 'not_confirmed' | 'unverifiable';

export interface AutomodDecision {
    verdict: AutomodVerdictKind;
    ruleId: string | null;
    ruleName: string | null;
    versionUsed: number;
    stampedVersion: number | null;
    /** Redact the flagged row (server-side tombstone). */
    delete: boolean;
    /** An edit row: the message it edited, also redacted when `delete` (the server checks both rows have the same author). */
    editTargetId: string | null;
    timeoutSecs: number | null;
    warn: boolean;
    kick: boolean;
    ban: boolean;
    /** For the moderation routes' required reason. Names the rule, never the text. */
    reason: string;
}

export const TIMEOUT_DEFAULT_SECS = 600;
export const TIMEOUT_MIN_SECS = 60;
export const TIMEOUT_MAX_SECS = 28 * 24 * 3600;
const REASON_MAX = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const clampTimeout = (n: number) => Math.max(TIMEOUT_MIN_SECS, Math.min(TIMEOUT_MAX_SECS, Math.trunc(n)));

/** The duration a `timeout` action asks for (whichever of the usual names it uses), else the default. */
export function timeoutSecsOf(params: Record<string, unknown> | undefined | null): number {
    for (const k of ['duration_s', 'seconds', 'secs', 'timeout_s']) {
        const v = params?.[k];
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) return clampTimeout(v);
    }
    return TIMEOUT_DEFAULT_SECS;
}

function none(verdict: AutomodVerdictKind, rules: VerifierRules, stamped: number | null): AutomodDecision {
    return {
        verdict, ruleId: null, ruleName: null, versionUsed: rules.version, stampedVersion: stamped,
        delete: false, editTargetId: null, timeoutSecs: null, warn: false, kick: false, ban: false, reason: '',
    };
}

const clipReason = (s: string) => (s.length > REASON_MAX ? `${s.slice(0, REASON_MAX - 1)}…` : s);

export function decideAutomod(msg: FlaggedMessage, rules: VerifierRules, settings: AutomodSettings): AutomodDecision {
    const stamped = typeof msg.stampedVersion === 'number' && Number.isSafeInteger(msg.stampedVersion) && msg.stampedVersion > 0 ? msg.stampedVersion : null;
    const c = (msg.content && typeof msg.content === 'object' && !Array.isArray(msg.content) ? msg.content : {}) as Record<string, unknown>;
    const isEdit = c.type === 'edit';
    // Receivers flag text only (a message, or the edit that put new text on one). Anything else has nothing a rule could have matched.
    if ((c.type !== 'text' && !isEdit) || typeof c.text !== 'string') return none('not_confirmed', rules, stamped);
    if (rules.version <= 0) return none('not_confirmed', rules, stamped);
    const editTargetId = isEdit && typeof c.target_id === 'string' && UUID_RE.test(c.target_id) ? c.target_id : null;

    const roles = msg.authorRoles ? [...msg.authorRoles] : null;
    const author: RuleEvalAuthor = {
        user_id: msg.authorUserId,
        ...(roles ? { roles } : {}),
        ...(msg.authorIsOwner ? { is_owner: true } : {}),
        ...(msg.authorIsAdmin ? { is_admin: true } : {}),
        ...(msg.authorJoinedAt !== undefined ? { member_joined_at: msg.authorJoinedAt } : {}),
    };
    const mentions = ruleMentionsFromContent(c.mentions);
    // Exactly what receivers judged: the text as sent, with its declared mentions.
    const v = rules.evaluate(msg.channelId, { text: c.text, ...(mentions ? { mentions } : {}) }, 'verifier', author, { allowKickBan: settings.allowKickBan });
    if (!v) return none('unverifiable', rules, stamped);
    if (!v.alert) return none('not_confirmed', rules, stamped);

    const hitId = v.reason?.rule_id ?? v.hits[0]?.rule_id ?? null;
    const punishable = !msg.authorIsOwner && !msg.authorIsAdmin;

    // ── 2. Could an unmodified app have sent this? ─────────────────────────────────────────────────────────────────────────────────────
    const bypassEligible = !isEdit && !('sticker' in c) && stamped !== null && stamped === rules.version && roles !== null
        && msg.authorRolesStable === true;
    if (bypassEligible) {
        // The sender's composer checks the DISPLAY text (mention tokens shown as @names) with its own user id and roles, and no owner /
        // admin facts (those never change a pre-send outcome).
        const pre = rules.evaluate(msg.channelId, { text: mentionsToDisplayText(c.text), ...(mentions ? { mentions } : {}) }, 'pre_send',
            { user_id: msg.authorUserId, roles: roles as string[], ...(msg.authorJoinedAt !== undefined ? { member_joined_at: msg.authorJoinedAt } : {}) }, { allowKickBan: settings.allowKickBan });
        if (pre?.outcome === 'block') {
            const ruleId = pre.reason?.rule_id ?? hitId;
            const name = (ruleId && rules.ruleName(ruleId)) || pre.reason?.rule_name || 'a server rule';
            let action = settings.bypassAction;
            // Content-triggered kick / ban is the owner's separate opt-in (decision 5): without it the bypass action stops at a timeout.
            if ((action === 'delete_kick' || action === 'delete_ban') && !settings.allowKickBan) action = 'delete_timeout';
            return {
                verdict: 'bypass', ruleId, ruleName: name, versionUsed: rules.version, stampedVersion: stamped,
                delete: true, editTargetId: null,
                timeoutSecs: punishable && action === 'delete_timeout' ? clampTimeout(settings.bypassTimeoutSecs) : null,
                warn: false,
                kick: punishable && action === 'delete_kick',
                ban: punishable && action === 'delete_ban',
                reason: clipReason(t('Automod: sent from a modified app ({name})', { name })),
            };
        }
    }

    // ── An ordinary hit: the rules' own server actions. ────────────────────────────────────────────────────────────────────────────────
    let del = false; let timeoutSecs: number | null = null; let warn = false; let kick = false; let ban = false;
    for (const a of v.actions) {
        switch (a.type) {
            case 'delete': del = true; break;
            case 'timeout': if (punishable) timeoutSecs = Math.max(timeoutSecs ?? 0, timeoutSecsOf(a.params)); break;
            case 'warn': if (punishable) warn = true; break;
            case 'kick': if (punishable && settings.allowKickBan) kick = true; break;
            case 'ban': if (punishable && settings.allowKickBan) ban = true; break;
            default: break; // add_role / remove_role: not carried out by automod (yet)
        }
    }
    // A ban already removes them; a kick makes a timeout moot.
    if (ban) { kick = false; timeoutSecs = null; }
    if (kick) timeoutSecs = null;
    const actRule = v.actions[0]?.rule_id ?? hitId;
    const name = (actRule && rules.ruleName(actRule)) || v.reason?.rule_name || 'a server rule';
    return {
        verdict: 'confirmed', ruleId: actRule, ruleName: name, versionUsed: rules.version, stampedVersion: stamped,
        delete: del, editTargetId: del ? editTargetId : null, timeoutSecs, warn, kick, ban,
        reason: clipReason(`Automod: ${name}`),
    };
}

/** The server actions this decision records on the flag (enums only). */
export function decisionActions(d: AutomodDecision): Array<'timeout' | 'warn' | 'kick' | 'ban'> {
    const out: Array<'timeout' | 'warn' | 'kick' | 'ban'> = [];
    if (d.timeoutSecs !== null) out.push('timeout');
    if (d.warn) out.push('warn');
    if (d.kick) out.push('kick');
    if (d.ban) out.push('ban');
    return out;
}

/** The running rule set as the verifier reads it. */
export function verifierRulesOf(rt: Pick<RulesRuntime, 'getState' | 'evaluateForVerifier' | 'ruleName'>): VerifierRules {
    return {
        // Read live: decideAutomod reads it in the same synchronous step as it evaluates, so both always name the same set.
        get version() { return rt.getState().version; },
        evaluate: (channelId, message, mode, author, opts) => rt.evaluateForVerifier(channelId, message, mode, author, opts.allowKickBan),
        ruleName: (id) => rt.ruleName(id),
    };
}
