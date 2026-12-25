/**
 * notificationDecision — the ONE place that decides what an incoming message
 * does to the UI: does it count as a mention, does it bump the unread badge,
 * does it make a sound, does it raise an OS toast.
 *
 * Why this exists: those four answers used to be computed in three separate
 * places that disagreed with each other.
 *
 *   • Dashboard's DM path (pullMessages) decided "unread" from
 *     `!document.hasFocus() || activeChat.id !== convId` and decided "mention"
 *     from messageTextMentionsUser() alone.
 *   • Dashboard's channel path (handleChannelMessage) decided "mention" from
 *     messageTextMentionsUser + mentions_everyone + role pings.
 *   • useNotificationDispatch decided "sound/toast" from its own suppression
 *     rule AND counted a user-configured KEYWORD hit as a mention.
 *
 * The keyword rule existing on only one side is a confirmed way to get the
 * exact symptom "I hear the notification sound but nothing on screen changes":
 * in a conversation set to @mentions-only or muted, a message containing a
 * configured keyword passes notify()'s mention test (sound + toast fire) but
 * fails Dashboard's, so neither the unread counter nor the mention counter is
 * ever incremented. Same divergence, opposite direction, whenever the two
 * focus/active-conversation expressions drift apart.
 *
 * Pure functions over plain data — no DOM, no React, no prefs object — so the
 * rules are testable under vitest's node environment (see
 * notificationDecision.test.ts), the same approach used for utils/unreadBadges.ts
 * and utils/inviteLimits.ts.
 */

import { matchesKeyword } from './mentionKeywords';
import { channelTextMentionsViewer } from './mentionTokens';

export type NotifMode = 'all' | 'mentions' | 'none';

export interface NotifDecisionInput {
    /** Decrypted message body. Empty string for non-text content. */
    text: string;
    /**
     * A direct ping detected by the caller: @user for DMs; @user, @everyone or
     * an @role the user holds for server channels. Keyword matching is NOT the
     * caller's job — it happens here so every surface applies it identically.
     */
    directMention: boolean;
    /**
     * The direct ping is only a group one (@everyone, @here or a role), not
     * the viewer's own @name. At 'none' ("Muted"), or at 'mentions' when
     * keywords are set, such a ping still counts on the badge but makes no
     * sound or toast.
     */
    groupPingOnly?: boolean;
    /** The user's configured trigger keywords (NotificationPrefs.keywords). */
    keywords: string[];
    /** Effective per-conversation / per-channel notification mode. */
    mode: NotifMode;
    /** document.hasFocus() — read ONCE per batch by the caller, not per message. */
    windowFocused: boolean;
    /** True when this conversation/channel is the one currently on screen. */
    isActiveConversation: boolean;
    /** NotificationPrefs.suppress_when_active_conv. */
    suppressWhenActiveConv: boolean;
    /** Result of computeDnd(...).active. Pass false where DND doesn't apply. */
    dndActive: boolean;
    /** NotificationPrefs.dnd_let_mentions_through. */
    dndLetMentionsThrough: boolean;
}

export interface NotifDecision {
    /** Direct ping OR keyword hit. This is the value every surface must use. */
    isMention: boolean;
    /** Increment the per-conversation mention counter. */
    countsMention: boolean;
    /** Increment the per-conversation unread counter. */
    countsUnread: boolean;
    /** Play the notification sound. */
    playsSound: boolean;
    /**
     * Raise an OS toast. Identical to playsSound here — the caller still applies
     * `suppress_when_window_focused` on top, which is a toast-only preference.
     */
    showsToast: boolean;
}

/**
 * Resolve everything an incoming message should do, in one pass.
 *
 * The rules, stated once:
 *
 *   seen        = the user is demonstrably looking at this conversation right
 *                 now (window focused AND it's the open one). A blurred window
 *                 means they're elsewhere even if the conversation is "open".
 *   isMention   = direct ping OR keyword hit.
 *   countsMention  = !seen && isMention. Mentions count even in a muted
 *                    conversation — that's the whole point of muting to
 *                    "@mentions only" vs. going silent.
 *   countsUnread   = !seen && mode !== 'none'. An @mentions-only conversation
 *                    still accumulates unread — it is shown quietly rather
 *                    than not at all. Only Muted suppresses the count itself.
 *   playsSound     = the mode allows it (see quietGroupPing), DND
 *                    isn't swallowing it, and the user
 *                    hasn't asked for silence on the conversation they're
 *                    actively reading.
 *
 * Note the one intentional asymmetry: DND suppresses sound and toast but never
 * the badge. "Do not disturb" means don't interrupt me, not don't tell me it
 * happened — the count is still there when the user looks.
 */
export function resolveNotification(input: NotifDecisionInput): NotifDecision {
    const {
        text, directMention, groupPingOnly, keywords, mode,
        windowFocused, isActiveConversation, suppressWhenActiveConv,
        dndActive, dndLetMentionsThrough,
    } = input;

    const keywordHit = matchesKeyword(text ?? '', keywords ?? []) !== null;
    const isMention = directMention || keywordHit;

    // "The user can already see this land." Computed once, shared by the badge
    // rules and the alert rules so they can never drift apart again.
    const seen = windowFocused && isActiveConversation;

    // Same rule as the phones. A group ping (@everyone, @here, a role) does not
    // ring at "Muted", nor at "@Mentions Only" once the user has keywords: that
    // is how people ask to hear only their words (and their own name).
    const quietGroupPing = !!groupPingOnly && !keywordHit
        && (mode === 'none' || (mode === 'mentions' && (keywords ?? []).some(k => k.trim())));
    const modeAllows = mode === 'all' || (isMention && !quietGroupPing);

    const countsMention = !seen && isMention;
    // Tracked for every mode except a full mute. This used to be
    // `!seen && modeAllows && mode !== 'none'`, i.e. an @mentions-only
    // conversation counted NOTHING for an ordinary message — so a server you
    // had turned pings off for looked identical to one with nothing new in
    // it. "Don't ping me" and "don't tell me" are different requests; only
    // Muted asks for the second. What the badge then LOOKS like (a quiet grey
    // count rather than the alert red one) is a rendering decision, made in
    // unreadBadges.resolveBadge from this same mode.
    const countsUnread = !seen && mode !== 'none';

    const dndSwallows = dndActive && !(isMention && dndLetMentionsThrough);
    const alerts = modeAllows && !dndSwallows && !(suppressWhenActiveConv && seen);

    return {
        isMention,
        countsMention,
        countsUnread,
        playsSound: alerts,
        showsToast: alerts,
    };
}

/**
 * Owner rule R6: while one of the user's phones is attentive (the mobile app is
 * open in their hand), this PC stays silent: no OS toast, no notification
 * sound, no taskbar flash. Badges and in-app unread are NOT touched; the
 * message is still counted and shown, it just does not interrupt (the same
 * asymmetry as Do Not Disturb, see resolveNotification).
 *
 * Applied on top of resolveNotification's decision, in the one place that
 * fires alerts (useNotificationDispatch's notify()), so the caller's badge
 * counters, which share the original decision object, are unaffected.
 *
 * `mobileAttentive` is the server's answer (utils/remoteAttention.ts), already
 * collapsed to false when unknown, so an old server, a stale answer or a closed
 * socket all leave this a no-op: today's behaviour. A call is never silenced by
 * this: a ringing call must reach every device the user might answer on, and
 * the incoming-call UI owns its own ringtone.
 */
export function gateOnOtherDeviceAttention(
    decision: NotifDecision,
    input: { category: string; mobileAttentive: boolean; sessionSilent?: boolean },
): NotifDecision {
    // `sessionSilent`: this PC is locked / asleep / just woke (utils/sessionLock.ts).
    // The phone is being told instead (the server cleared this device's attention
    // at the lock), so alerting here would double up and pile up for unlock.
    if (!input.mobileAttentive && !input.sessionSilent) return decision;
    if (input.category === 'call') return decision;
    if (!decision.playsSound && !decision.showsToast) return decision;
    return { ...decision, playsSound: false, showsToast: false };
}

/** Content types that are actions ON another message, never a new message. */
const CHANNEL_ACTION_TYPES = new Set(['edit', 'delete', 'reaction']);

export interface ChannelMessageDecisionInput
    extends Omit<NotifDecisionInput, 'text' | 'directMention'> {
    /** The DECRYPTED content. Never anything the server can read. */
    content: { type?: string; text?: string } | null | undefined;
    senderUserId: string | null | undefined;
    userId: string | null | undefined;
    /** The row's sender-set @everyone/@here flag (the one plaintext hint). */
    mentionsEveryone?: boolean;
    /** Role ids the viewer holds in the channel's server. */
    myRoleIds: ReadonlySet<string>;
    /**
     * The channel is muted (its own mute, its category's or its server's; see
     * utils/channelMute.ts). Forces mode 'none' AND narrows what still counts
     * as a mention to a DIRECT @mention of the viewer: @everyone/@here, role
     * pings and keyword hits are suppressed (Discord's semantics).
     */
    muted?: boolean;
}

/**
 * What a decrypted SERVER-CHANNEL message does to badges and alerts — the
 * channel counterpart of resolveNotification, with the mention detection and
 * the "is this a countable message at all" gate folded in, so the live path,
 * the boot/reconnect reconcile and the late-key replay cannot disagree.
 *
 * Returns null for a message that never counts: our own (or one with no
 * sender), or an edit / delete / reaction.
 *
 * The notification level gates only what NON-mentions do: a mention always
 * sets countsMention (red badge) unless the user is looking right at it,
 * whatever the level — see resolveNotification.
 */
export function decideChannelMessage(input: ChannelMessageDecisionInput): NotifDecision | null {
    const { content, senderUserId, userId, mentionsEveryone: everyoneFlag, myRoleIds: roleIds, muted, ...restIn } = input;
    const mentionsEveryone = everyoneFlag;
    const myRoleIds: ReadonlySet<string> = roleIds;
    const rest = muted ? { ...restIn, mode: 'none' as const, keywords: [] as string[] } : restIn;
    if (!content?.type || CHANNEL_ACTION_TYPES.has(content.type)) return null;
    if (!senderUserId || senderUserId === userId) return null;
    const text = content.type === 'text' ? (content.text ?? '') : '';
    const namesViewer = !!userId && text.includes(`<@u:${userId}:`);
    const directMention = muted
        ? namesViewer
        : channelTextMentionsViewer({ text, userId, mentionsEveryone, myRoleIds });
    return resolveNotification({
        ...rest,
        text,
        // Muted: only a token that names the viewer counts. The plain-text
        // "@everyone"/"@here" test inside messageTextMentionsUser, the sender's
        // everyone flag and role pings are all suppressed.
        directMention,
        groupPingOnly: directMention && !namesViewer,
    });
}
