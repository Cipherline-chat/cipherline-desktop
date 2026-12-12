/**
 * Plain-language wording for what the rules engine decides (moderation plan 6.3): the composer hint, the receiver stand-in, and the
 * "rules in this channel" summary. PURE (no React): the coming UX redesign replaces the components, never this.
 *
 * Copy rules from the plan: name the thing, never the person; no "violation" wording; say what IS allowed when we can.
 */
import type { RuleDef, RuleSetDocument, RuleSetMedia, RuleVerdict } from '@cipherline/shared';
import { explicitActionFor } from '@cipherline/shared';
import { msg, t, tDynamic } from '../../i18n';

export const UPDATE_TO_CHAT = msg('This channel uses a newer server rule. Update Cipherline to chat here.');
export const GETTING_RULES = msg("Getting this server's rules…");
/** After this long waiting for the lists, "Getting…" becomes an error with a Retry (the wait itself goes on in the background). */
export const LISTS_SLOW_MS = 20_000;
export const RULES_STUCK = msg("Couldn't get this server's rules yet. This device is waiting for a key from another member's device, so sending is paused here.");
/** What a held channel says when something other than the message box tries to post (a sticker, a GIF, a file, a reaction). */
export const HOLD_ACCEPT = msg('Accept this server’s rules to chat, react or send anything here.');

export type ComposerNoteKind = 'blocked' | 'update' | 'lists';

export interface ComposerNote {
    kind: ComposerNoteKind;
    /** 'lists' only: the wait has gone on long enough to say so plainly and offer a Retry. */
    slow?: boolean;
    /** One sentence, ready for an `aria-live="polite"` region and the Send button's tooltip. */
    text: string;
    /** UTF-16 [start, end) ranges in the draft to underline (dotted); empty for whole-message rules. */
    spans: [number, number][];
    ruleName?: string;
    /** The message is stopped because of a link (a links rule): the composer must not fetch or show a link preview for it. */
    linkBlocked?: boolean;
}

/** The sentence for a blocking verdict: the engine's default text, then the author's own note in quotes. */
export function blockText(verdict: RuleVerdict): string {
    const r = verdict.reason;
    if (!r) return t('This message can’t be sent here.');
    return r.explanation ? `${r.default_text} “${r.explanation}”` : r.default_text;
}

/** The composer's note for a pre-send verdict, or null when the message may go. `null` verdict = nothing to enforce. */
export function composerNote(verdict: RuleVerdict | null): ComposerNote | null {
    if (!verdict) return null;
    if (verdict.outcome === 'fail_closed') {
        const reasons = verdict.fail_closed.map(f => f.reason);
        // A rule this engine cannot run outranks a list that is still arriving: only the first needs the user to act.
        if (reasons.some(r => r.startsWith('unsupported'))) return { kind: 'update', text: tDynamic(UPDATE_TO_CHAT), spans: [] };
        return { kind: 'lists', text: tDynamic(GETTING_RULES), spans: [] };
    }
    if (verdict.outcome !== 'block') return null;
    const id = verdict.reason?.rule_id;
    const spans = verdict.hits.filter(h => h.rule_id === id).flatMap(h => h.spans);
    return { kind: 'blocked', text: blockText(verdict), spans, ruleName: verdict.reason?.rule_name, ...(verdict.reason?.kind === 'links' ? { linkBlocked: true } : {}) };
}

/** Receiver side: should this message be hidden behind "Hidden by a server rule · Show"? */
export function receiverDisposition(verdict: RuleVerdict | null): { hidden: boolean; flagged: boolean; alert: boolean; reasonText: string | null } {
    if (!verdict) return { hidden: false, flagged: false, alert: false, reasonText: null };
    return {
        hidden: verdict.outcome === 'hide',
        flagged: verdict.outcome === 'hide' || verdict.outcome === 'flag',
        alert: verdict.alert === true,
        reasonText: verdict.reason ? blockText(verdict) : null,
    };
}

// ----------------------------------------------------------------------------------------------- "rules in this channel"

const KIND_PHRASE: Record<string, (r: RuleDef) => string> = {
    links: r => {
        const p = (r.params ?? {}) as { mode?: string; block_invites?: boolean; lists?: string[] };
        if (p.mode === 'allow') return 'Only approved links are allowed';
        if (p.block_invites && !(p.lists?.length)) return 'Blocks invite links to other servers';
        return p.lists?.length ? 'Blocks known scam and phishing links' : 'Blocks some links';
    },
    keywords: () => t('Blocks some words'),
    regex: () => 'Blocks some patterns',
    mentions: r => `At most ${(r.params as { max?: number } | undefined)?.max ?? 5} mentions in a message`,
    caps: () => 'Blocks messages that are mostly capital letters',
    emoji: r => `At most ${(r.params as { max?: number } | undefined)?.max ?? 10} emoji in a message`,
    duplicate: () => 'Blocks sending the same message again and again',
    attachments: r => {
        const p = (r.params ?? {}) as { deny_ext?: string[]; block_all?: boolean };
        if (p.block_all) return 'Attachments are not allowed';
        return p.deny_ext?.length ? 'Blocks risky files (programs and installers)' : 'Limits attachments';
    },
    length: () => 'Limits message length',
};

export interface RuleSummaryLine { id: string; text: string; testOnly: boolean; blocks: boolean }

const blocksSender = (r: RuleDef): boolean =>
    (r.actions ?? []).some(a => a.type === 'block') && (!r.applies || r.applies.length === 0 || r.applies.includes('pre_send')) && r.kind !== 'auto_reply';

/** Does the rule's channel scope cover this channel? */
export function coversChannel(r: RuleDef, channelId: string): boolean {
    const s = r.scope;
    if (!s || s.channels === 'all') return true;
    const ids = (s.channel_ids ?? []).map(x => x.toLowerCase());
    const inList = ids.includes(channelId.toLowerCase());
    return s.channels === 'include' ? inList : !inList;
}

/**
 * Every device-run BLOCK rule is always listed (members are entitled to know what blocks them); alert-only and other
 * automation rules are not. A custom list is described by its name only, never its contents.
 */
export const EXPLICIT_BLUR_SUMMARY = msg('Images that look explicit are blurred on your device. You can tap Show.');
export const EXPLICIT_BLOCK_SUMMARY = msg('Images that look explicit can’t be sent here, and are hidden on your device if one gets through. There is no Show button.');

export function summariseRules(doc: RuleSetDocument | null, channelId: string, media?: RuleSetMedia | null): RuleSummaryLine[] {
    if (!doc) return [];
    const out: RuleSummaryLine[] = [];
    // Members are entitled to know the server asks their app to blur (`media` is the verified, signer-checked value from the runtime).
    const explicitAction = explicitActionFor(media, channelId);
    if (explicitAction) out.push({ id: 'media.explicit_blur', text: explicitAction === 'block' ? tDynamic(EXPLICIT_BLOCK_SUMMARY) : tDynamic(EXPLICIT_BLUR_SUMMARY), testOnly: false, blocks: explicitAction === 'block' });
    for (const r of doc.rules) {
        if (r.mode === 'test' || !coversChannel(r, channelId) || !blocksSender(r)) continue;
        const phrase = KIND_PHRASE[r.kind]?.(r) ?? 'A server rule applies';
        const listNames = ((r.params as { lists?: string[] } | undefined)?.lists ?? [])
            .map(id => doc.lists.find(l => l.id === id)?.name).filter((n): n is string => !!n);
        const text = r.kind === 'keywords' && listNames.length ? t('Blocks words on the list “{listNames}”', { listNames: listNames.join('”, “') }) : (r.name && r.name.length <= 60 && !KIND_PHRASE[r.kind] ? r.name : phrase);
        out.push({ id: r.id, text, testOnly: false, blocks: true });
    }
    return out;
}
