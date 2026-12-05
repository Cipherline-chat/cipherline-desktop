// ── Appeals (end-to-end encrypted to the moderators; docs/plans/mod-ux-build3c-api.md) ───────────

export const APPEAL_BUTTON = 'Appeal…';
export const APPEAL_BUTTON_TIP = 'Ask the moderators to look again. Only they can read it.';
export const appealTitle = (server: string) => `Ask ${server} to look again`;
export const APPEAL_COMPOSE_LEAD = 'Tell the moderators what you’d like them to know. You can send one appeal for this, and they answer here.';
export const appealPrivacy = (server: string) => `Only ${server}’s moderators can read this. Cipherline can’t, and neither can other members.`;
export const APPEAL_PLACEHOLDER = 'What happened, and what you’d like them to reconsider';
export const APPEAL_SEND = 'Send appeal';
export const APPEAL_SENDING = 'Sending…';
export const APPEAL_CANCEL = 'Not now';
export const appealCount = (n: number, max: number) => `${n} of ${max}`;
export const APPEAL_AFTER_REJECTED = 'Your last appeal wasn’t accepted. You can send a new one now.';

export const APPEAL_SENT_TITLE = 'Your appeal is with the moderators';
export const appealSentBody = (server: string, sentAt: string) => `Sent ${sentAt}. ${server}’s moderators will answer here, and in Home → From your servers. Nothing for you to do.`;
export const APPEAL_ACCEPTED_TITLE = 'The moderators accepted your appeal';
export const APPEAL_ACCEPTED_BODY = 'The action was lifted. You’re welcome back.';
export const APPEAL_REJECTED_TITLE = 'The moderators looked again';
export const appealRejectedBody = (nextAt: string | null) => nextAt ? `They decided to keep this in place. You can send another appeal on ${nextAt}.` : 'They decided to keep this in place.';
export const APPEAL_REPLY_LABEL = 'Their answer';
export const APPEAL_REPLY_LOST = 'They sent an answer, but it can only be opened on the device you appealed from.';
export const APPEAL_NO_REPLY = 'They didn’t add a message.';

export const APPEAL_OFF_TITLE = 'This server doesn’t take appeals';
export const appealOff = (server: string) => `${server} hasn’t turned appeals on. Only you see this.`;
export const APPEAL_ENDED_TITLE = 'There’s nothing to appeal any more';
export const APPEAL_ENDED_BODY = 'This one has ended, so there’s nothing left to ask about.';
export const APPEAL_NOT_READY_TITLE = 'Appeals can’t be sent just now';
export const appealNotReady = (server: string) => `${server} can’t receive appeals privately right now, so nothing was sent. Try again a little later.`;
export const APPEAL_LOAD_ERROR = 'We couldn’t reach the server. Nothing was sent. Try again in a moment.';
export const APPEAL_FAIL: Record<string, string> = {
    empty: 'Write a few words first.',
    too_long: 'That’s a bit long. Please keep it under 2000 characters.',
    not_ready: 'Appeals can’t be sent just now. Try again a little later.',
    pending: 'An appeal for this is already with the moderators.',
    cooldown: 'You’ve already sent an appeal for this recently.',
    closed: 'This one has ended, so it can’t be appealed any more.',
    off: 'This server doesn’t take appeals.',
    stale: 'The server’s key changed a moment ago. Nothing was sent. Please send it again.',
    limited: 'That was a lot at once. Wait a little and try again.',
    failed: 'We couldn’t send it. Nothing was sent. Try again in a moment.',
};

/**
 * Every sentence a member reads when moderation touches them (SPEC section 9.3, exact copy). PURE strings, no React, so the phone can
 * port the file word for word and a test can scan every sentence for the words we never use.
 *
 * Tone rules (SPEC 9.1): say what happened, what still works, when it changes, what you can do, in that order. Name the thing, never
 * judge the person. The actor is "the moderators" / "this server", plural and institutional, never a name. No "violation", "offence",
 * "punished", "suspended" or "strike". No exclamation mark except good news ("You're in. Welcome to Game night!").
 */
import { formatDate, formatDayTime, formatLeft, formatWhen, type Ts, toMs } from './formatUntil';
import type { LadderNext, ModNotice } from './memberState';

/** Words that must never appear in member-facing copy (copy.test.ts scans this file and the modstate components for them). */
export const BANNED_WORDS = ['violation', 'offence', 'offense', 'punish', 'suspend', 'strike'] as const;

const ORDINAL = ['', '1st', '2nd', '3rd'];
export const ordinal = (n: number): string => ORDINAL[n] ?? `${n}th`;

// ── Timeout ─────────────────────────────────────────────────────────────────────────────────────

export const TIMEOUT_TITLE = "You’re in a timeout";
export const TIMEOUT_LEAD = 'You can still read, listen and delete your own messages.';
export const timeoutNoticeTitle = (until: Ts, now: number) => `You’re in a timeout until ${formatWhen(until, now)}`;
export const TIMEOUT_NOTICE_BODY = 'Posting, editing, reacting and speaking come back on their own when it ends. You can still read every channel, listen in voice and delete your own messages.';
export const TIMEOUT_END_TITLE = 'You can chat again';
export const timeoutEndBody = (server: string, endedAt: Ts, now: number) => `Your timeout in ${server} ended at ${formatWhen(endedAt, now)}. Welcome back.`;
/** Screen-reader milestone announcements (one shared polite live region). */
export const announceStart = (server: string, until: Ts, now: number) => `You’re in a timeout in ${server} until ${formatWhen(until, now)}`;
export const announceOneMinute = 'One minute left in your timeout';
export const announceEnd = (channel: string | null) => `You can chat again${channel ? ` in #${channel}` : ''}`;
export const reactionsBackAt = (until: Ts, now: number) => `Reactions come back at ${formatWhen(until, now)}`;
export const replyBackAt = (until: Ts, now: number) => `Replies come back at ${formatWhen(until, now)}`;
export const reactAria = (until: Ts, now: number) => `Add reaction, available at ${formatWhen(until, now)}`;
export const replyAria = (until: Ts, now: number) => `Reply, available at ${formatWhen(until, now)}`;

// ── Hold (trap channel, lockdown overlay): generic by design, no reason / duration / channel ──────

export const HOLD_TITLE = 'You’re on hold for now';
export const HOLD_LEAD = 'You can read everything. Posting and speaking open once a moderator has had a look.';
export const holdNoticeTitle = (server: string) => `You’re on hold in ${server}`;
export const HOLD_NOTICE_BODY = 'Servers sometimes hold an account for a moment while a moderator has a look. You can still read every channel, and you don’t need to do anything.';
export const QUARANTINE_TITLE = 'You’re on hold during the lockdown';
export const quarantineLead = (until: Ts | null, now: number) =>
    `People who joined in the last hour can read but not post until it ends${until === null ? '' : `, by ${formatWhen(until, now)} at the latest`}.`;

// ── Warning ─────────────────────────────────────────────────────────────────────────────────────

export const warnTitle = (server: string) => `A warning from ${server}’s moderators`;
const NEXT_WORD: Record<string, string> = { timeout: 'a timeout', kick: 'being removed from the server', ban: 'a ban', softban: 'being removed from the server' };

/** "This is your 2nd warning in 30 days. One more means a timeout." (the heads-up is omitted when the server hides its ladder). */
export function warnLadderLine(open: number, next: LadderNext | null): string {
    const base = `This is your **${ordinal(open)} warning**${next && next.withinDays > 0 ? ` in ${next.withinDays} days` : ''}.`;
    if (!next || next.remaining <= 0) return base;
    // `other` = an automation with conditions acts at that count: it may not apply to this member, so say "could".
    if (next.action === 'other') return `${base} **${next.remaining === 1 ? 'One more' : `${next.remaining} more`}** could mean an automatic action.`;
    const more = next.remaining === 1 ? 'One more means' : `${next.remaining} more mean`;
    return `${base} **${more}** ${NEXT_WORD[next.action] ?? 'a further step'}.`;
}
export const warnExpiresLine = (expires: Ts | null, caseNumber: number | null) =>
    [expires === null ? null : `This warning stops counting on ${formatDate(expires)}.`, caseNumber === null ? null : `Case #${caseNumber}.`].filter(Boolean).join(' ');
export const WARN_ACK = 'Got it';

// ── Voice while timed out ──────────────────────────────────────────────────────────────────────

export const LISTENING_ONLY = 'Listening only until';
/** Tooltip for a locked call control (mic, camera, share) while timed out: the time it comes back, in the shared clock format. */
export const listeningOnlyTip = (until: Ts, now: number) => `You’re in a timeout, so this is off until ${formatWhen(until, now)}. You can still listen.`;

// ── Removed (kick / ban) ───────────────────────────────────────────────────────────────────────

export const removedTitle = (server: string) => `You were removed from ${server}`;
export const REMOVED_LEAD = 'You can come back any time someone sends you a new invite.';
export const REJOIN_FRESH = 'Your roles and nickname reset. Your old messages stay. A time-out that is still running carries on until it ends.';
export const NO_REASON_GIVEN = 'No reason was given.';
export const bannedTitle = (server: string, until: Ts | null, now: number) =>
    until === null ? `You’re banned from ${server}` : `You’re banned from ${server} for ${durationWords(toMs(until) - now)}`;
export const bannedLead = (until: Ts | null, now: number, appealable: boolean) =>
    until === null
        ? `This ban doesn’t end on its own.${appealable ? ' If you think it’s a mistake, you can ask the moderators to look again.' : ''}`
        : `It ends on ${formatWhen(until, now)}. After that, you can rejoin with an invite.`;
export const PRIVATE_PAGE_FOOT = 'Only you see this. It stays in Home → From your servers for 30 days.';
export const NO_APPEALS_FOOT = (server: string) => `${server} doesn’t take appeals. Only you see this page.`;

/** "7 days", "3 hours": a ban length in words, rounded up so a 6 d 23 h remainder still reads as 7 days. */
export function durationWords(ms: number): string {
    const d = Math.round(ms / 86_400_000);
    if (d >= 1) return `${d} day${d > 1 ? 's' : ''}`;
    const h = Math.max(1, Math.round(ms / 3_600_000));
    return `${h} hour${h > 1 ? 's' : ''}`;
}

// ── Join flow ───────────────────────────────────────────────────────────────────────────────────

export interface JoinCopy { title: string; body: string; tone: 'wait' | 'info' | 'closed' }
export const joinBanned = (server: string, until: Ts | null, now: number): JoinCopy => ({
    tone: 'closed', title: `You can’t join ${server}`,
    body: until === null
        ? 'You’re banned from this server. If you think that’s a mistake, you can ask its moderators to look again.'
        : `You’re banned from this server until ${formatWhen(until, now)} (${formatLeft(toMs(until) - now)}). This invite will work after that.`,
});
export const joinTooNew = (server: string, qualifies: Ts, now: number): JoinCopy => ({
    tone: 'wait', title: `Your account is a little too new for ${server}`,
    body: `This server lets accounts settle in before they join. Yours will qualify on ${formatDayTime(qualifies, now)}.`,
});
export const joinEmail = (server: string): JoinCopy => ({
    tone: 'info', title: 'Verify your email to join',
    body: `${server} only lets in accounts with a verified email. Check your inbox for the link we sent when you signed up.`,
});
export const JOIN_POW_TITLE = 'Checking you’re human…';
export const JOIN_POW_BODY = 'Your device is solving a small puzzle. There’s nothing to click, and nothing about you is sent.';
export const JOIN_POW_SLOW = 'Almost there. Older devices take a little longer.';
export const joinWelcome = (server: string) => `You’re in. Welcome to ${server}!`;
export const waitingTitle = 'You’re in the waiting room';
export const waitingLead = (server: string) =>
    `${server}’s moderators say hello to new people before letting them in. We’ll tell you the moment you’re in, so feel free to close this and carry on.`;
export const waitingStatus = (askedAgo: string) => `Waiting for a moderator · asked ${askedAgo}`;
export const WAITING_FOOT = 'Requests expire after 7 days. Moderators see your username, how old your account is and whether your email is verified. Nothing else.';
export const deniedTitle = (server: string) => `${server} didn’t accept your request this time`;
export const DENIED_LEAD = 'Servers decide who joins, and they don’t share why. It doesn’t affect your account or any other server.';
export const DENIED_FOOT = 'You can ask again with an invite after 24 hours.';
export const joinRefused = (server: string): JoinCopy => ({
    tone: 'closed', title: `You can’t join ${server} right now`,
    body: 'This server has extra requirements for new accounts, and yours doesn’t meet them. Servers keep the details private, so we can’t say which.',
});
export const joinPaused = (server: string): JoinCopy => ({
    tone: 'wait', title: `${server} has paused new members`, body: 'This usually lasts under an hour. Try this invite again a bit later.',
});
export const joinFull = (server: string): JoinCopy => ({
    tone: 'wait', title: `${server}’s waiting room is full`, body: 'Lots of people are asking to join right now. Try this invite again a little later.',
});
export const INVITES_PAUSED_TITLE = 'Invites are paused for now';
export const invitesPausedBody = (server: string, until: Ts | null, now: number) =>
    `${server}’s moderators paused new invites for a little while${until === null ? '' : `, until ${formatWhen(until, now)} at the latest`}. People using a link you already shared wait for approval until then.`;
export const INVITES_MODS_TITLE = 'Only moderators can invite people here';
export const invitesModsBody = (server: string) => `${server} keeps invites to its moderators. Ask one of them for a link.`;

// ── Lockdown, rules, update, slowmode, paused, rate limit ───────────────────────────────────────

export const lockdownBanner = (server: string) => `${server} is in lockdown for a little while. New joins are paused and chat is slower.`;
/** The bar in the message box's place while "only staff can chat" is on (instead of a send the server would refuse). */
export const LOCKDOWN_STAFF_ONLY_TITLE = 'Only staff can chat right now';
export const lockdownStaffOnlyLead = (server: string, until: Ts | null, now: number) =>
    `${server} is locked down${until === null ? ' until the moderators end it' : ` until ${formatWhen(until, now)}`}. You can still read everything, and your draft stays here.`;
export const lockdownEnds = (until: Ts | null, now: number) => (until === null ? 'Ends when the moderators say' : `Ends ${formatWhen(until, now)}`);
export const rulesGateTitle = (server: string, changed: boolean) => (changed ? `${server} updated its rules` : `Before you chat in ${server}`);
export const rulesGateLead = (changed: boolean) => (changed ? 'Accept the new rules to keep chatting.' : 'Read the server’s rules. You only need to do this once.');
export const RULES_ACCEPT = 'I’ll follow these rules';
export const RULES_ACCEPT_CHANGED = 'Accept the new rules';
export const RULES_GATE_FOOT = 'You can read without agreeing. Agreeing lets you chat.';
/** The one line in the message box's place while the rules wait (the rules themselves live on the Server guide page). */
export const rulesLineTitle = (changed: boolean) => (changed ? 'The rules changed. Agree to the new ones to keep chatting.' : 'Agree to the server’s rules to chat here.');
export const RULES_LINE_OPEN = 'Read the rules';
export const RULES_AGREED = 'You agreed to these rules.';
export const UPDATE_TITLE = 'Update Cipherline to chat here';
export const updateLead = (channel: string) => `#${channel} uses a newer server rule than this version understands. Reading, and every other channel, work as usual.`;
export const slowmodeHint = (channel: string, left: string) => ({ lead: `Slowmode is on in #${channel}.`, rest: `You can send again in ${left}. Your message stays here.` });
export const pausedTitle = (channel: string) => `#${channel} is paused for now`;
/** Names what paused the channel: a moderator, an automation (a schedule is one too), or, when the server did not say, nobody in particular. */
export const pausedLead = (until: Ts | null, now: number, note: string | null, by?: 'moderator' | 'automation') => {
    const head = by === 'automation' ? 'An automation paused posting here' : by === 'moderator' ? 'Moderators paused posting here' : 'Posting is paused here';
    const tail = until === null ? ' until it is reopened' : ` until ${formatWhen(until, now)}`;
    return `${head}${tail}. Other channels are open.${note ? ` The note: “${note}”` : ''}`;
};
export const rateLimited = (left: string) => `That was a lot at once. Try again in ${left}.`;
export const blockedHintTail = 'Your message stays here.';

// ── Friend requests ─────────────────────────────────────────────────────────────────────────────

export const friendPauseNewcomer = (who: string, availableAt: Ts, days: number | null, server: string | null, now: number) => ({
    title: `You can send ${who} a request on ${formatDate(availableAt)}.`,
    body: days && server
        ? `New members of ${server} wait ${days} day${days > 1 ? 's' : ''} before sending friend requests there. Requests ${who} sends you still come through.`
        : `Friend requests between new members are paused for now. Requests ${who} sends you still come through.`,
    at: now,
});
export const friendPauseLockdown = (server: string | null, until: Ts | null, now: number) => ({
    title: `Friend requests between ${server ?? 'this server'} members are paused during its lockdown.`,
    body: until === null ? 'Try again once the lockdown ends.' : `Try again after ${formatWhen(until, now)}.`,
});

// ── Private notes in the timeline ───────────────────────────────────────────────────────────────

export const REMOVED_ONE = 'Your message was removed by this server’s moderators';
export const removedMany = (n: number, channel: string | null, at: Ts, now: number) =>
    `${n} of your messages${channel ? ` in #${channel}` : ''} were removed by this server’s moderators · ${formatWhen(at, now)}`;
export const REPLY_TO_REMOVED = 'Original message was removed';
export const HIDDEN_BY_RULES = 'Hidden by this server’s rules';
export const ONLY_YOU = 'Only you can see this';
export const REASON_LABEL = 'Reason from the moderators';

// ── Home: From your servers ─────────────────────────────────────────────────────────────────────

export const HOME_TITLE = 'From your servers';
export const HOME_SUB = 'Only you see these · kept 30 days';
export function noticeRow(n: ModNotice, now: number): { title: string; sub: string } {
    const reason = n.reasonPublic ? `Reason: ${n.reasonPublic}` : null;
    const caseLine = n.caseNumber === null ? null : `Case #${n.caseNumber}`;
    const join = (...p: Array<string | null>) => p.filter(Boolean).join(' · ');
    switch (n.kind) {
        case 'ban':
            return {
                title: n.expiresAt === null ? `You’re banned from ${n.serverName}` : `You’re banned from ${n.serverName} until ${formatDayTime(n.expiresAt, now)}`,
                sub: join(reason ?? NO_REASON_GIVEN.replace(/\.$/, ''), caseLine),
            };
        case 'kick':
            return { title: `You were removed from ${n.serverName}`, sub: n.reasonPublic ? join(reason, caseLine) : `${NO_REASON_GIVEN} You can rejoin with a new invite.` };
        case 'warn':
            return { title: `A warning in ${n.serverName}`, sub: join(reason, n.expiresAt === null ? null : `stops counting on ${formatDate(n.expiresAt)}`, caseLine) };
        case 'timeout':
            return { title: `You were in a timeout in ${n.serverName}`, sub: join(reason, n.expiresAt === null ? null : `until ${formatWhen(n.expiresAt, now)}`, caseLine) };
        case 'hold':
            return { title: `You were on hold in ${n.serverName}`, sub: 'A moderator had a look. Nothing for you to do.' };
        case 'unban':
            return { title: `Your ban in ${n.serverName} has ended`, sub: 'You can rejoin with an invite.' };
        case 'appeal_ok':
            return { title: `${n.serverName} accepted your appeal`, sub: join('The action was lifted', caseLine) };
        case 'appeal_no':
            return { title: `${n.serverName} looked at your appeal again`, sub: join('They decided to keep it in place', caseLine) };
    }
}
export const NOTICE_GOT_IT = 'Got it';
export const NOTICE_CLEAR_ALL = 'Clear all';

// ── Appeals (not built yet: the encrypted drop box is Phase 3) ───────────────────────────────────

export const APPEAL_SOON = 'Appeals are coming soon';
export const APPEAL_SOON_TIP = 'Appeals will open once servers can receive them privately. Nothing to do for now.';
