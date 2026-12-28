/**
 * Receiver-side enforcement (moderation plan 5.3, Phase 3b-1): every incoming text message is evaluated when it is RENDERED
 * (history lazily, never during backfill) and hidden behind "Hidden by a server rule · Show" when a rule says so. A hit on a LIVE
 * message also flags it for moderators: `{channel_id, message_id}` only (no rule, no text), after a random 0-3 s, once per
 * message per device. Nothing here can delete or post anything (M2); "Show" only reveals the message on this screen.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { receiverDisposition } from '../utils/rules/rulesCopy';
import { ruleMentionsFromContent } from '../utils/rules/ruleMentions';
import { APP_AUTHOR_FACTS } from '../utils/rules/authorFacts';
import { useRulesState } from './useServerRules';
import type { RuleEvalAuthor } from '@cipherline/shared';

const ALERT_FRESH_MS = 2 * 60_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export { ruleMentionsFromContent };

export interface ReceiverMsg {
    id: string;
    sender_user_id?: string | null;
    timestamp?: number | string | null;
    content?: { type?: string; text?: string; mentions?: unknown } | null;
    /** The edit row whose text this message now shows (utils/channelHistoryMerge.ts), and when it was sent. */
    last_edit_id?: string | null;
    last_edit_at?: number | string | null;
    /** A bot or webhook post: never counts as a brand-new member. Set by the row from the server's own app marker. */
    from_app?: boolean;
}

export function useReceiverRules(args: {
    serverId: string | null;
    channelId: string | null;
    userId: string | null;
    /**
     * The roles the SENDER holds, looked up in the member store by user id; `undefined` = unknown (not in the roster yet). Never the
     * viewer's roles. Unknown sends no `roles` fact at all, so a missing fact can never exempt anyone.
     */
    senderRoleIds?: (senderUserId: string) => readonly string[] | undefined;
    /** The sender's age facts (`member_joined_at`) from the member store; undefined = unknown. Without it an age rule treats everyone as brand new. */
    senderFacts?: (senderUserId: string) => Pick<RuleEvalAuthor, 'member_joined_at'> | undefined;
    enabled: boolean;
    /** Posts the ids-only flag. Injected so the hook stays free of HTTP. */
    flag: (channelId: string, messageId: string) => void;
}) {
    const { serverId, channelId, userId, senderRoleIds, senderFacts, enabled, flag } = args;
    const { state, runtime } = useRulesState(serverId);
    const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
    const flagged = useRef(new Set<string>());
    // Keyed by message id, and remembers the TEXT it judged: an edit changes the text under the same id, and must be judged again
    // (otherwise "send something clean, then edit it" walks straight past every receiver).
    // A new rule-set version, lists arriving, a channel change or a new roster starts a NEW map, in the same render that sees the change
    // (clearing it in an effect left already-drawn rows showing the old answer). The map is also the rows' re-draw token (`stamp`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const verdicts = useMemo(() => new Map<string, { version: number; text: string; hidden: boolean; reason: string | null }>(), [enabled, runtime, userId, state.version, state.listsPending, channelId, senderRoleIds, senderFacts]);
    const latestFlag = useRef(flag);
    useEffect(() => { latestFlag.current = flag; });

    const isHidden = useCallback((msg: ReceiverMsg): { reasonText: string | null } | null => {
        if (!enabled || !runtime || !channelId || state.version === 0) return null;
        if (msg.content?.type !== 'text' || typeof msg.content.text !== 'string') return null;
        if (msg.sender_user_id && msg.sender_user_id === userId) return null; // the sender-side check covers your own messages
        if (revealed.has(msg.id)) return null;
        let v = verdicts.get(msg.id);
        if (!v || v.version !== state.version || v.text !== msg.content.text) {
            const mentions = ruleMentionsFromContent(msg.content.mentions);
            const senderRoles = msg.sender_user_id ? senderRoleIds?.(msg.sender_user_id) : undefined;
            const verdict = runtime.evaluate(
                channelId,
                { text: msg.content.text, ...(mentions ? { mentions } : {}) },
                'on_receipt',
                { user_id: msg.sender_user_id ?? undefined, ...(senderRoles ? { roles: [...senderRoles] } : {}), ...(msg.sender_user_id ? senderFacts?.(msg.sender_user_id) : undefined), ...(msg.from_app ? APP_AUTHOR_FACTS : undefined) },
            );
            const d = receiverDisposition(verdict);
            v = { version: state.version, text: msg.content.text, hidden: d.hidden, reason: d.reasonText };
            verdicts.set(msg.id, v);
            // Flag a LIVE hit once (never history), after a random 0-3 s so a hundred apps do not all post at the same instant. The flag names
            // the row that HOLDS this text: the edit row when the text came from an edit (live from when the edit was made), else the message.
            const fromEdit = typeof msg.last_edit_id === 'string' && UUID_RE.test(msg.last_edit_id);
            const flagId = fromEdit ? msg.last_edit_id as string : msg.id;
            const at = fromEdit ? msg.last_edit_at : msg.timestamp;
            const ts = typeof at === 'number' ? at : Date.parse(String(at ?? ''));
            if (d.alert && UUID_RE.test(flagId) && Number.isFinite(ts) && Date.now() - ts < ALERT_FRESH_MS && !flagged.current.has(flagId)) {
                flagged.current.add(flagId);
                const cid = channelId;
                setTimeout(() => latestFlag.current(cid, flagId), Math.floor(Math.random() * 3000));
            }
        }
        return v.hidden ? { reasonText: v.reason } : null;
    }, [enabled, runtime, channelId, userId, senderRoleIds, senderFacts, revealed, state.version, verdicts]);

    // Your OWN messages: would the other members' apps hide this one? Judged exactly as they judge it (`on_receipt` with no window of
    // recent messages, as a receiver has none of yours; the sender's roles
    // from the same member store, so an exempt role counts the same way), never flagged, nothing sent. Drives the private
    // "Others see this message as hidden" note under the sender's message; the rule itself is never named.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const own = useMemo(() => new Map<string, { version: number; text: string; hidden: boolean }>(), [verdicts]);
    const hiddenFromOthers = useCallback((msg: ReceiverMsg): boolean => {
        if (!enabled || !runtime || !channelId || !userId || state.version === 0) return false;
        if (msg.sender_user_id !== userId) return false;
        if (msg.content?.type !== 'text' || typeof msg.content.text !== 'string') return false;
        let v = own.get(msg.id);
        if (!v || v.version !== state.version || v.text !== msg.content.text) {
            const mentions = ruleMentionsFromContent(msg.content.mentions);
            const roles = senderRoleIds?.(userId);
            const verdict = runtime.evaluateAsReceiver(
                channelId,
                { text: msg.content.text, ...(mentions ? { mentions } : {}) },
                { user_id: userId, ...(roles ? { roles: [...roles] } : {}), ...senderFacts?.(userId) },
            );
            v = { version: state.version, text: msg.content.text, hidden: receiverDisposition(verdict).hidden };
            own.set(msg.id, v);
        }
        return v.hidden;
    }, [enabled, runtime, channelId, userId, senderRoleIds, senderFacts, state.version, own]);

    const reveal = useCallback((id: string) => setRevealed(prev => new Set(prev).add(id)), []);
    // What a memoised message row (components/MemoRow.tsx) must list in its deps: without these, "Show" changed nothing on screen
    // until something else happened to re-draw the row.
    const isRevealed = useCallback((id: string) => revealed.has(id), [revealed]);
    const stamp = enabled && runtime && state.version !== 0 ? verdicts : null;
    return { isHidden, reveal, hiddenFromOthers, isRevealed, stamp };
}
