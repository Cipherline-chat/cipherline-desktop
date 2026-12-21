/**
 * React bindings for the rules runtime (moderation Phase 3b-1). Thin on purpose: every decision lives in utils/rules/*
 * (pure, unit-tested); these hooks only subscribe, debounce and hand the result to whatever UI renders it, so the coming UX
 * redesign can replace every component without touching this.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { RuleEvalAuthor, RuleEvalMessage, RuleSetDocument } from '@cipherline/shared';
import { countMentions } from '../utils/rules/mentionCount';
import { onRuntimeCreated, peekRuntime, retryRulesNow } from '../utils/rules/rulesRegistry';
import type { RulesRuntime, RulesState } from '../utils/rules/rulesRuntime';
import { GETTING_RULES, LISTS_SLOW_MS, RULES_STUCK, UPDATE_TO_CHAT, composerNote, summariseRules, type ComposerNote, type RuleSummaryLine } from '../utils/rules/rulesCopy';
import { tDynamic } from '../i18n';

const IDLE: RulesState = { phase: 'idle', version: 0, unverified: null, listsPending: false, engineTooOld: false };
const noopSubscribe = () => () => undefined;

/** The live state of one server's rules (re-renders when a new version is verified, lists arrive, or a document is refused). */
export function useRulesState(serverId: string | null, tick?: number): { state: RulesState; runtime: RulesRuntime | null } {
    void tick;
    const runtime = serverId ? peekRuntime(serverId) : null;
    const subscribe = useMemo(() => (runtime ? (cb: () => void) => runtime.subscribe(cb) : noopSubscribe), [runtime]);
    const state = useSyncExternalStore(subscribe, () => runtime?.getState() ?? IDLE, () => IDLE);
    return { state, runtime };
}

/**
 * A number that changes whenever the rules running for `serverId` change (a runtime appears, a new version is verified, lists arrive). For
 * a caller that only needs to recompute something derived from the runtime (the explicit-blur ask) and must not miss a runtime that was
 * created after its first render.
 */
export function useRulesRevision(serverId: string | null): number {
    const [rev, setRev] = useState(0);
    useEffect(() => {
        if (!serverId) return;
        let off: (() => void) | null = null;
        const attach = () => {
            off?.();
            const rt = peekRuntime(serverId);
            off = rt ? rt.subscribe(() => setRev(r => r + 1)) : null;
            setRev(r => r + 1);
        };
        attach();
        const offCreated = onRuntimeCreated(id => { if (id === serverId) attach(); });
        return () => { off?.(); offCreated(); };
    }, [serverId]);
    return rev;
}

/** The "rules in this channel" lines for the header chip and popover. */
export function useChannelRuleSummary(serverId: string | null, channelId: string | null): RuleSummaryLine[] {
    const { state, runtime } = useRulesState(serverId);
    return useMemo(() => {
        const doc: RuleSetDocument | null = runtime?.getDocument() ?? null;
        return channelId ? summariseRules(doc, channelId, runtime?.getMedia() ?? null) : [];
        // `state.version` changes whenever a new document is adopted.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [runtime, channelId, state.version]);
}

export const COMPOSER_DEBOUNCE_MS = 150;

export interface ComposerRules {
    /** The note to show above the composer, or null. Debounced while typing. */
    note: ComposerNote | null;
    /** True when sending must be disabled: a Block rule matched, a rule needs a newer app, or the lists are still syncing. */
    blocked: boolean;
    /**
     * Synchronous re-check at the moment of sending (never trusts the debounced value). Returns the note when the send must NOT go.
     * `only`: judge exactly these attachments and no mentions instead of the draft's (a voice note is sent on its own, without the text).
     */
    check: (text: string, only?: { attachments: RuleEvalMessage['attachments'] }) => ComposerNote | null;
    /** Resolves once the server's rules have loaded (call before `check` at send time). */
    ready: () => Promise<void>;
    /** The rule-set version `check` used; read right after it. `undefined` = no rules running for this composer. */
    version: () => number | undefined;
}

/**
 * Evaluate the draft as the user types (150 ms idle debounce; the engine takes well under 1 ms for a typical message, so
 * this never janks) and again, synchronously, on send. `enabled` false (DMs, no server, a channel without rules) costs nothing.
 */
export function useComposerRules(args: {
    serverId: string | null;
    channelId: string | null;
    text: string;
    attachments?: RuleEvalMessage['attachments'];
    mentions?: RuleEvalMessage['mentions'];
    userId: string | null;
    roleIds?: readonly string[];
    /** When this member joined the server (unix seconds); undefined = unknown. */
    memberJoinedAt?: number;
    enabled: boolean;
}): ComposerRules {
    const { serverId, channelId, text, attachments, mentions, userId, roleIds, memberJoinedAt, enabled } = args;
    const { state, runtime } = useRulesState(serverId);
    const [note, setNote] = useState<ComposerNote | null>(null);
    const latest = useRef({ channelId, userId, roleIds, memberJoinedAt, attachments, mentions, runtime });
    useEffect(() => { latest.current = { channelId, userId, roleIds, memberJoinedAt, attachments, mentions, runtime }; });

    const evaluate = useCallback((t: string, only?: { attachments: RuleEvalMessage['attachments'] }): ComposerNote | null => {
        const l = latest.current;
        if (!l.runtime || !l.channelId) return null;
        const author: RuleEvalAuthor = { user_id: l.userId ?? undefined, ...(l.roleIds ? { roles: [...l.roleIds] } : {}), ...(l.memberJoinedAt !== undefined ? { member_joined_at: l.memberJoinedAt } : {}) };
        const msg = only ? { text: t, attachments: only.attachments } : { text: t, attachments: l.attachments, mentions: l.mentions };
        const verdict = l.runtime.evaluate(l.channelId, msg, 'pre_send', author);
        return composerNote(verdict);
    }, []);

    useEffect(() => {
        if (!enabled || !runtime || state.version === 0) { setNote(null); return; }
        const id = setTimeout(() => setNote(evaluate(text)), COMPOSER_DEBOUNCE_MS);
        return () => clearTimeout(id);
        // A new verified version, lists arriving, or the channel changing re-checks the draft too.
    }, [enabled, runtime, text, channelId, attachments, mentions, memberJoinedAt, state.version, state.listsPending, evaluate]);

    const check = useCallback((t: string, only?: { attachments: RuleEvalMessage['attachments'] }) => (enabled ? evaluate(t, only) : null), [enabled, evaluate]);
    // A send must never be judged against "not loaded yet": wait for the set first (a no-op once it has loaded, i.e. almost always).
    const ready = useCallback(async () => {
        const rt = latest.current.runtime;
        const phase = rt?.getState().phase;
        if (enabled && rt && (phase === 'idle' || phase === 'loading')) await rt.refresh().catch(() => undefined);
    }, [enabled]);
    // The version `check` judged against: read in the SAME synchronous step as the check, and declared on the POST (markRulesChecked).
    const version = useCallback(() => (enabled ? latest.current.runtime?.getState().version : undefined), [enabled]);
    return { note: enabled ? note : null, blocked: enabled && note !== null, check, ready, version };
}

/** Remember what was just sent / received for the duplicate-spam window (fingerprints only). */
export function noteMessageForRules(serverId: string | null, channelId: string, authorId: string, text: string, mentions: RuleEvalMessage['mentions'] = undefined): void {
    if (!serverId) return;
    peekRuntime(serverId)?.noteMessage(channelId, authorId, text, undefined, countMentions(mentions));
}

export interface ChannelRulesHold {
    /** 'lists' = a custom list is waiting for its key; 'update' = a rule needs a newer app; null = nothing held. */
    hold: 'lists' | 'update' | null;
    /** The sentence to show (and to put in a refusal toast) while held, or null. */
    text: string | null;
    /** The 'lists' wait has gone on for LISTS_SLOW_MS: say so and offer Retry. */
    slow: boolean;
    retrying: boolean;
    retry: () => void;
}

/**
 * Is posting ANYTHING in this channel on hold because the server's rules cannot run here yet? The message box already refuses text in
 * that state; this is for every other way to post (stickers, GIFs, files, voice notes, polls, reactions), which never went through the
 * text check and so slipped past it. Re-evaluated whenever the running set, its lists or the channel change, and once more when the wait
 * turns "slow".
 */
export function useChannelRulesHold(serverId: string | null, channelId: string | null, userId: string | null, roleIds?: readonly string[], enabled = true, memberJoinedAt?: number): ChannelRulesHold {
    const { state, runtime } = useRulesState(serverId);
    const [now, setNow] = useState(() => Date.now());
    const [retrying, setRetrying] = useState(false);
    const roleKey = roleIds ? roleIds.join(',') : '';
    const hold = useMemo(() => {
        if (!enabled || !runtime || !channelId || state.version === 0) return null;
        const author: RuleEvalAuthor = { user_id: userId ?? undefined, ...(roleIds ? { roles: [...roleIds] } : {}), ...(memberJoinedAt !== undefined ? { member_joined_at: memberJoinedAt } : {}) };
        return runtime.channelHold(channelId, author);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- roleKey stands in for roleIds
    }, [enabled, runtime, channelId, userId, roleKey, memberJoinedAt, state.version, state.listsPending]);
    const since = state.listsPendingSince ?? null;
    useEffect(() => {
        if (hold !== 'lists' || since == null) return;
        const left = since + LISTS_SLOW_MS - Date.now();
        if (left <= 0) { setNow(Date.now()); return; }
        const id = setTimeout(() => setNow(Date.now()), left + 50);
        return () => clearTimeout(id);
    }, [hold, since]);
    // A hold with no wait stamp (a list that failed its hash check) is "slow" from the start: nothing will arrive by itself.
    const slow = hold === 'lists' && (since == null || now - since >= LISTS_SLOW_MS);
    const retry = useCallback(() => {
        if (!serverId || retrying) return;
        setRetrying(true);
        void retryRulesNow(serverId).finally(() => { setRetrying(false); setNow(Date.now()); });
    }, [serverId, retrying]);
    const text = hold === 'update' ? tDynamic(UPDATE_TO_CHAT) : hold === 'lists' ? tDynamic(slow ? RULES_STUCK : GETTING_RULES) : null;
    return { hold, text, slow, retrying, retry };
}
