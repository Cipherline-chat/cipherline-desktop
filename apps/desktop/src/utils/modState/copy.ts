// ── Appeals (end-to-end encrypted to the moderators; docs/plans/mod-ux-build3c-api.md) ───────────

export const APPEAL_BUTTON = msg('Appeal…');
export const APPEAL_BUTTON_TIP = msg('Ask the moderators to look again. Only they can read it.');
export const appealTitle = (server: string) => t('Ask {server} to look again', { server });
export const APPEAL_COMPOSE_LEAD = msg('Tell the moderators what you’d like them to know. You can send one appeal for this, and they answer here.');
export const appealPrivacy = (server: string) => `Only ${server}’s moderators can read this. Cipherline can’t, and neither can other members.`;
export const APPEAL_PLACEHOLDER = msg('What happened, and what you’d like them to reconsider');
export const APPEAL_SEND = msg('Send appeal');
export const APPEAL_SENDING = msg('Sending…');
export const APPEAL_CANCEL = msg('Not now');
export const appealCount = (n: number, max: number) => `${n} of ${max}`;
export const APPEAL_AFTER_REJECTED = msg('Your last appeal wasn’t accepted. You can send a new one now.');

export const APPEAL_SENT_TITLE = msg('Your appeal is with the moderators');
export const appealSentBody = (server: string, sentAt: string) => `Sent ${sentAt}. ${server}’s moderators will answer here, and in Home → From your servers. Nothing for you to do.`;
export const APPEAL_ACCEPTED_TITLE = msg('The moderators accepted your appeal');
export const APPEAL_ACCEPTED_BODY = msg('The action was lifted. You’re welcome back.');
export const APPEAL_REJECTED_TITLE = msg('The moderators looked again');
export const appealRejectedBody = (nextAt: string | null) => nextAt ? `They decided to keep this in place. You can send another appeal on ${nextAt}.` : 'They decided to keep this in place.';
export const APPEAL_REPLY_LABEL = msg('Their answer');
export const APPEAL_REPLY_LOST = msg('They sent an answer, but it can only be opened on the device you appealed from.');
export const APPEAL_NO_REPLY = msg('They didn’t add a message.');

export const APPEAL_OFF_TITLE = msg('This server doesn’t take appeals');
export const appealOff = (server: string) => `${server} hasn’t turned appeals on. Only you see this.`;
export const APPEAL_ENDED_TITLE = msg('There’s nothing to appeal any more');
export const APPEAL_ENDED_BODY = msg('This one has ended, so there’s nothing left to ask about.');
export const APPEAL_NOT_READY_TITLE = msg('Appeals can’t be sent just now');
export const appealNotReady = (server: string) => `${server} can’t receive appeals privately right now, so nothing was sent. Try again a little later.`;
export const APPEAL_LOAD_ERROR = msg('We couldn’t reach the server. Nothing was sent. Try again in a moment.');
export const APPEAL_FAIL: Record<string, string> = {
    get empty() { return t('Write a few words first.'); },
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
import { REASK_WAIT_MS } from './waitingStore';
import type { LadderNext, ModNotice } from './memberState';
import { msg, t, tDynamic } from '../../i18n';

/** Words that must never appear in member-facing copy (copy.test.ts scans this file and the modstate components for them). */
export const BANNED_WORDS = ['violation', 'offence', 'offense', 'punish', 'suspend', 'strike'] as const;

const ORDINAL = ['', '1st', '2nd', '3rd'];
export const ordinal = (n: number): string => ORDINAL[n] ?? `${n}th`;

// ── Timeout ─────────────────────────────────────────────────────────────────────────────────────

export const TIMEOUT_TITLE = msg("You’re in a timeout");
export const TIMEOUT_LEAD = msg('You can still read, listen and delete your own messages.');
export const timeoutNoticeTitle = (until: Ts, now: number) => t('You’re in a timeout until {until}', { until: formatWhen(until, now) });
export const TIMEOUT_NOTICE_BODY = msg('Posting, editing, reacting and speaking come back on their own when it ends. You can still read every channel, listen in voice and delete your own messages.');
export const TIMEOUT_END_TITLE = msg('You can chat again');
export const timeoutEndBody = (server: string, endedAt: Ts, now: number) => `Your timeout in ${server} ended at ${formatWhen(endedAt, now)}. Welcome back.`;
/** Screen-reader milestone announcements (one shared polite live region). */
export const announceStart = (server: string, until: Ts, now: number) => t('You’re in a timeout in {server} until {until}', { server, until: formatWhen(until, now) });
export const announceOneMinute = msg('One minute left in your timeout');
export const announceEnd = (channel: string | null) => (channel ? t('You can chat again in #{channel}', { channel }) : t('You can chat again'));
export const reactionsBackAt = (until: Ts, now: number) => `Reactions come back at ${formatWhen(until, now)}`;
export const replyBackAt = (until: Ts, now: number) => `Replies come back at ${formatWhen(until, now)}`;
export const reactAria = (until: Ts, now: number) => `Add reaction, available at ${formatWhen(until, now)}`;
export const replyAria = (until: Ts, now: number) => `Reply, available at ${formatWhen(until, now)}`;

// ── Hold (trap channel, lockdown overlay): generic by design, no reason / duration / channel ──────

export const HOLD_TITLE = msg('You’re on hold for now');
export const HOLD_LEAD = msg('You can read everything. Posting and speaking open once a moderator has had a look.');
export const holdNoticeTitle = (server: string) => t('You’re on hold in {server}', { server });
export const HOLD_NOTICE_BODY = msg('Servers sometimes hold an account for a moment while a moderator has a look. You can still read every channel, and you don’t need to do anything.');
export const QUARANTINE_TITLE = msg('You’re on hold during the lockdown');
export const quarantineLead = (until: Ts | null, now: number) =>
    `People who joined in the last hour can read but not post until it ends${until === null ? '' : `, by ${formatWhen(until, now)} at the latest`}.`;

// ── Warning ─────────────────────────────────────────────────────────────────────────────────────

export const warnTitle = (server: string) => t('A warning from {server}’s moderators', { server });
const NEXT_WORD: Record<string, string> = { get timeout() { return t('a timeout'); }, get kick() { return t('being removed from the server'); }, get ban() { return t('a ban'); }, get softban() { return t('being removed from the server'); } };

/** "This is your 2nd warning in 30 days. One more means a timeout." (the heads-up is omitted when the server hides its ladder). */
export function warnLadderLine(open: number, next: LadderNext | null): string {
    const base = `This is your **${ordinal(open)} warning**${next && next.withinDays > 0 ? ` in ${next.withinDays} days` : ''}.`;
    if (!next || next.remaining <= 0) return base;
    // `other` = an automation with conditions acts at that count: it may not apply to this member, so say "could".
    if (next.action === 'other') return t('{remaining, plural, one {{base} **One more** could mean an automatic action.} other {{base} **# more** could mean an automatic action.}}', { base, remaining: next.remaining });
    const more = next.remaining === 1 ? 'One more means' : `${next.remaining} more mean`;
    return `${base} **${more}** ${NEXT_WORD[next.action] ?? 'a further step'}.`;
}
export const warnExpiresLine = (expires: Ts | null, caseNumber: number | null) =>
    [expires === null ? null : `This warning stops counting on ${formatDate(expires)}.`, caseNumber === null ? null : `Case #${caseNumber}.`].filter(Boolean).join(' ');
/** The line above the newest warning when earlier ones are still unread: they fold into it (TimelineNotices). */
export const earlierWarnings = (n: number, cases: readonly number[]) => (cases.length
    ? t('{n, plural, one {# earlier warning (case {cases}) is listed in Home.} other {# earlier warnings (cases {cases}) are listed in Home.}}', { n, cases: cases.map(c => `#${c}`).join(', ') })
    : t('{n, plural, one {# earlier warning is listed in Home.} other {# earlier warnings are listed in Home.}}', { n }));
export const WARN_ACK = msg('Got it');

// ── Voice while timed out ──────────────────────────────────────────────────────────────────────

export const LISTENING_ONLY = msg('Listening only until');
/** Tooltip for a locked call control (mic, camera, share) while timed out: the time it comes back, in the shared clock format. */
export const listeningOnlyTip = (until: Ts, now: number) => t('You’re in a timeout, so this is off until {until}. You can still listen.', { until: formatWhen(until, now) });

// ── Removed (kick / ban) ───────────────────────────────────────────────────────────────────────

export const removedTitle = (server: string) => t('You were removed from {server}', { server });
export const REMOVED_LEAD = msg('You can come back any time someone sends you a new invite.');
export const REJOIN_FRESH = msg('Your roles and nickname reset. Your old messages stay. A time-out that is still running carries on until it ends.');
export const NO_REASON_GIVEN = msg('No reason was given.');
export const bannedTitle = (server: string, until: Ts | null, now: number) =>
    until === null ? t('You’re banned from {server}', { server }) : t('You’re banned from {server} for {durationWords}', { server, durationWords: durationWords(toMs(until) - now) });
export const bannedLead = (until: Ts | null, now: number, appealable: boolean) =>
    until === null
        ? `This ban doesn’t end on its own.${appealable ? ' If you think it’s a mistake, you can ask the moderators to look again.' : ''}`
        : `It ends on ${formatWhen(until, now)}. After that, you can rejoin with an invite.`;
export const PRIVATE_PAGE_FOOT = msg('Only you see this. It stays in Home → From your servers for 30 days.');
export const NO_APPEALS_FOOT = (server: string) => `${server} doesn’t take appeals. Only you see this page.`;

/** "7 days", "3 hours": a ban length in words, rounded up so a 6 d 23 h remainder still reads as 7 days. */
export function durationWords(ms: number): string {
    const d = Math.round(ms / 86_400_000);
    if (d >= 1) return t('{d, plural, one {# day} other {# days}}', { d });
    const h = Math.max(1, Math.round(ms / 3_600_000));
    return t('{h, plural, one {# hour} other {# hours}}', { h });
}

// ── Join flow ───────────────────────────────────────────────────────────────────────────────────

export interface JoinCopy { title: string; body: string; tone: 'wait' | 'info' | 'closed' }
export const joinBanned = (server: string, until: Ts | null, now: number): JoinCopy => ({
    tone: 'closed', title: t('You can’t join {server}', { server }),
    body: until === null
        ? t('You’re banned from this server. If you think that’s a mistake, you can ask its moderators to look again.')
        : t('You’re banned from this server until {until} ({left}). This invite will work after that.', { until: formatWhen(until, now), left: formatLeft(toMs(until) - now) }),
});
export const joinTooNew = (server: string, qualifies: Ts, now: number): JoinCopy => ({
    tone: 'wait', title: t('Your account is a little too new for {server}', { server }),
    body: t('This server lets accounts settle in before they join. Yours will qualify on {qualifies}.', { qualifies: formatDayTime(qualifies, now) }),
});
export const joinEmail = (server: string): JoinCopy => ({
    tone: 'info', title: t('Verify your email to join'),
    body: t('{server} only lets in accounts with a verified email. Check your inbox for the link we sent when you signed up.', { server }),
});
export const JOIN_POW_TITLE = msg('Checking you’re human…');
export const JOIN_POW_BODY = msg('Your device is solving a small puzzle. There’s nothing to click, and nothing about you is sent.');
export const JOIN_POW_SLOW = msg('Almost there. Older devices take a little longer.');
export const joinWelcome = (server: string) => `You’re in. Welcome to ${server}!`;
export const waitingTitle = msg('You’re in the waiting room');
export const waitingLead = (server: string) =>
    `${server}’s moderators say hello to new people before letting them in. We’ll tell you the moment you’re in, so feel free to close this and carry on.`;
export const waitingStatus = (askedAgo: string) => t('Waiting for a moderator · asked {askedAgo}', { askedAgo });
export const WAITING_FOOT = msg('Requests expire after 7 days. Moderators see your username, how old your account is and whether your email is verified. Nothing else.');
export const deniedTitle = (server: string) => t('{server} didn’t accept your request this time', { server });
export const DENIED_LEAD = msg('Servers decide who joins, and they don’t share why. It doesn’t affect your account or any other server.');
/** "You can ask again…": the exact moment when it is known (counted as the API counts it), else the rule, never a guessed time. */
const askAgain = (at: number | null, now: number) => (at === null || !Number.isFinite(at)
    ? t('You can ask again with an invite 24 hours after it was turned down.')
    : t('You can ask again with an invite after {when}.', { when: formatWhen(at, now) }));
/** The turned-down page and dialog: when they may ask again, from the decision time. */
export const deniedFoot = (decidedAt: Ts | null | undefined, now: number) =>
    askAgain(decidedAt === null || decidedAt === undefined ? null : toMs(decidedAt) + REASK_WAIT_MS, now);
/** The join refused because they were turned down less than a day ago (`retry_at` from the API, or null when it did not say). */
export const joinRecentlyDeclined = (server: string, retryAt: Ts | null, now: number): JoinCopy => ({
    tone: 'closed', title: deniedTitle(server), body: `${DENIED_LEAD} ${askAgain(retryAt === null ? null : toMs(retryAt), now)}`,
});
export const joinRefused = (server: string): JoinCopy => ({
    tone: 'closed', title: t('You can’t join {server} right now', { server }),
    body: t('This server has extra requirements for new accounts, and yours doesn’t meet them. Servers keep the details private, so we can’t say which.'),
});
export const joinPaused = (server: string): JoinCopy => ({
    tone: 'wait', title: t('{server} has paused new members', { server }), body: t('This usually lasts under an hour. Try this invite again a bit later.'),
});
export const joinFull = (server: string): JoinCopy => ({
    tone: 'wait', title: t('{server}’s waiting room is full', { server }), body: t('Lots of people are asking to join right now. Try this invite again a little later.'),
});
export const INVITES_PAUSED_TITLE = msg('Invites are paused for now');
export const invitesPausedBody = (server: string, until: Ts | null, now: number) =>
    `${server}’s moderators paused new invites for a little while${until === null ? '' : `, until ${formatWhen(until, now)} at the latest`}. People using a link you already shared wait for approval until then.`;
export const INVITES_MODS_TITLE = msg('Only moderators can invite people here');
export const invitesModsBody = (server: string) => `${server} keeps invites to its moderators. Ask one of them for a link.`;

// ── Lockdown, rules, update, slowmode, paused, rate limit ───────────────────────────────────────

export const lockdownBanner = (server: string) => `${server} is in lockdown for a little while. New joins are paused and chat is slower.`;
/** The bar in the message box's place while "only staff can chat" is on (instead of a send the server would refuse). */
export const LOCKDOWN_STAFF_ONLY_TITLE = msg('Only staff can chat right now');
export const lockdownStaffOnlyLead = (server: string, until: Ts | null, now: number) =>
    `${server} is locked down${until === null ? ' until the moderators end it' : ` until ${formatWhen(until, now)}`}. You can still read everything, and your draft stays here.`;
export const lockdownEnds = (until: Ts | null, now: number) => (until === null ? 'Ends when the moderators say' : `Ends ${formatWhen(until, now)}`);
export const rulesGateTitle = (server: string, changed: boolean) => (changed ? t('{server} updated its rules', { server }) : t('Before you chat in {server}', { server }));
export const rulesGateLead = (changed: boolean) => (changed ? 'Accept the new rules to keep chatting.' : 'Read the server’s rules. You only need to do this once.');
export const RULES_ACCEPT = msg('I’ll follow these rules');
export const RULES_ACCEPT_CHANGED = msg('Accept the new rules');
export const RULES_GATE_FOOT = msg('You can read without agreeing. Agreeing lets you chat.');
/** The one line in the message box's place while the rules wait (the rules themselves live on the Server guide page). */
export const rulesLineTitle = (changed: boolean) => (changed ? t('The rules changed. Agree to the new ones to keep chatting.') : t('Agree to the server’s rules to chat here.'));
export const RULES_LINE_OPEN = msg('Read the rules');
export const RULES_AGREED = msg('You agreed to these rules.');
export const UPDATE_TITLE = msg('Update Cipherline to chat here');
export const updateLead = (channel: string, appChat?: boolean) => `${appChat ? `The ${channel} chat` : `#${channel}`} uses a newer server rule than this version understands. Reading, and every other channel, work as usual.`;
export const slowmodeHint = (channel: string, left: string, appChat?: boolean) => ({ lead: appChat ? t('Slowmode is on in the {app} chat.', { app: channel }) : t('Slowmode is on in #{channel}.', { channel }), rest: `You can send again in ${left}. Your message stays here.` });
export const pausedTitle = (channel: string, appChat?: boolean) => (appChat ? t('The {app} chat is paused for now', { app: channel }) : t('#{channel} is paused for now', { channel }));
/** Names what paused the channel: a moderator, an automation (a schedule is one too), or, when the server did not say, nobody in particular. */
export const pausedLead = (until: Ts | null, now: number, note: string | null, by?: 'moderator' | 'automation') => {
    const head = by === 'automation' ? 'An automation paused posting here' : by === 'moderator' ? 'Moderators paused posting here' : 'Posting is paused here';
    const tail = until === null ? ' until it is reopened' : ` until ${formatWhen(until, now)}`;
    return `${head}${tail}. Other channels are open.${note ? ` The note: “${note}”` : ''}`;
};
/** A chat lockdown pauses every chat channel at once (the server's lock answer carries `lockdown: true`), so this bar never says "other channels are open". */
export const lockdownChatTitle = (server: string) => t('{server} is locked down', { server });
export const lockdownChatLead = (until: Ts | null, now: number) =>
    `Posting is paused in every channel${until === null ? ' until the moderators end it' : ` until ${formatWhen(until, now)}`}. You can still read everything, and your draft stays here.`;
export const rateLimited = (left: string) => `That was a lot at once. Try again in ${left}.`;
export const blockedHintTail = msg('Your message stays here.');

// ── Friend requests ─────────────────────────────────────────────────────────────────────────────

export const friendPauseNewcomer = (who: string, availableAt: Ts, days: number | null, server: string | null, now: number) => ({
    title: t('You can send {who} a request on {availableAt}.', { who, availableAt: formatDate(availableAt) }),
    body: days && server
        ? t('{days, plural, one {New members of {server} wait # day before sending friend requests there. Requests {who} sends you still come through.} other {New members of {server} wait # days before sending friend requests there. Requests {who} sends you still come through.}}', { server, who, days })
        : t('Friend requests between new members are paused for now. Requests {who} sends you still come through.', { who }),
    at: now,
});
export const friendPauseLockdown = (server: string | null, until: Ts | null, now: number) => ({
    title: t('Friend requests between {count} members are paused during its lockdown.', { count: server ?? 'this server' }),
    body: until === null ? t('Try again once the lockdown ends.') : t('Try again after {until}.', { until: formatWhen(until, now) }),
});

// ── Private notes in the timeline ───────────────────────────────────────────────────────────────

export const REMOVED_ONE = msg('Your message was removed by this server’s moderators');
export const removedMany = (n: number, channel: string | null, at: Ts, now: number, appChat?: boolean) =>
    `${n} of your messages${channel ? (appChat ? ` in the ${channel} chat` : ` in #${channel}`) : ''} were removed by this server’s moderators · ${formatWhen(at, now)}`;
export const REPLY_TO_REMOVED = msg('Original message was removed');
export const HIDDEN_BY_RULES = msg('Hidden by this server’s rules');
export const ONLY_YOU = msg('Only you can see this');
/** Under your OWN message when this server's rules hide it on other members' screens. Never names the rule. */
export const HIDDEN_FROM_OTHERS = msg('Others see this message as hidden by this server’s rules. You can edit or delete it.');
export const REASON_LABEL = msg('Reason from the moderators');

// ── Home: From your servers ─────────────────────────────────────────────────────────────────────

export const HOME_TITLE = msg('From your servers');
export const HOME_SUB = msg('Only you see these · kept 30 days');
export function noticeRow(n: ModNotice, now: number): { title: string; sub: string } {
    const reason = n.reasonPublic ? t('Reason: {reasonPublic}', { reasonPublic: n.reasonPublic }) : null;
    const caseLine = n.caseNumber === null ? null : t('Case #{caseNumber}', { caseNumber: n.caseNumber });
    const join = (...p: Array<string | null>) => p.filter(Boolean).join(' · ');
    switch (n.kind) {
        case 'ban':
            return {
                title: n.expiresAt === null ? t('You’re banned from {server}', { server: n.serverName }) : t('You’re banned from {server} until {when}', { server: n.serverName, when: formatDayTime(n.expiresAt, now) }),
                sub: join(reason ?? tDynamic(NO_REASON_GIVEN).replace(/\.$/, ''), caseLine),
            };
        case 'kick':
            return { title: t('You were removed from {server}', { server: n.serverName }), sub: n.reasonPublic ? join(reason, caseLine) : `${tDynamic(NO_REASON_GIVEN)} ${t('You can rejoin with a new invite.')}` };
        case 'warn':
            return { title: t('A warning in {server}', { server: n.serverName }), sub: join(reason, n.expiresAt === null ? null : t('stops counting on {date}', { date: formatDate(n.expiresAt) }), caseLine) };
        case 'timeout':
            return { title: n.expiresAt !== null && n.expiresAt > now ? t('You’re in a timeout in {server}', { server: n.serverName }) : t('You were in a timeout in {server}', { server: n.serverName }), sub: join(reason, n.expiresAt === null ? null : t('until {when}', { when: formatWhen(n.expiresAt, now) }), caseLine) };
        case 'hold':
            return { title: t('You were on hold in {server}', { server: n.serverName }), sub: t('A moderator had a look. Nothing for you to do.') };
        case 'unban':
            return { title: t('Your ban in {server} has ended', { server: n.serverName }), sub: t('You can rejoin with an invite.') };
        case 'appeal_ok':
            return { title: t('{server} accepted your appeal', { server: n.serverName }), sub: join(t('The action was lifted'), caseLine) };
        case 'appeal_no':
            return { title: t('{server} looked at your appeal again', { server: n.serverName }), sub: join(t('They decided to keep it in place'), caseLine) };
    }
}
export const APPEAL_SEE_ANSWER = msg('See their answer');
export const NOTICE_GOT_IT = msg('Got it');
export const NOTICE_CLEAR_ALL = msg('Clear all');

// ── Appeals (not built yet: the encrypted drop box is Phase 3) ───────────────────────────────────

export const APPEAL_SOON = msg('Appeals are coming soon');
export const APPEAL_SOON_TIP = msg('Appeals will open once servers can receive them privately. Nothing to do for now.');
