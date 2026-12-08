/**
 * Join / invite refusals as member-facing STATES (SPEC section 9.3 rows 4c, 5a-5h, 7a). PURE: a refusal the API sent (its `code` and the
 * fields it carries) in, a calm view model out. No React, no network, no clock (`now` is an input).
 *
 * The API is deliberately generic where privacy needs it (`JOIN_CHECK_FAILED` never says which check failed) and so is this: nothing here
 * invents a reason. An unknown code maps to null so the caller keeps showing the API's own sentence.
 */
import { toMs } from './formatUntil';
import * as copy from './copy';
import * as i18n from '../../i18n';

export type JoinTone = 'wait' | 'info' | 'closed';
export type JoinAction = 'close' | 'remind' | 'retry' | 'appeal';

export interface JoinView {
    code: string;
    tone: JoinTone;
    icon: 'ban' | 'clock' | 'mail' | 'shield' | 'users' | 'link' | 'door';
    title: string;
    body: string;
    /** Buttons, left to right; the LAST is the primary. */
    actions: JoinAction[];
    /** When a reminder should fire (epoch ms) for `remind`. */
    remindAt?: number;
    /** BANNED only: the case the ban belongs to, so "Appeal…" can name it. */
    caseNumber?: number | null;
    /** `retry` re-tries the join once (the person fixed something outside the app, like verifying an email). */
}

export interface JoinRefusal { code: string | null; data?: Record<string, unknown> }

const time = (v: unknown): number | null => {
    if (typeof v !== 'string') return null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
};

/** The server a refusal is about, for the copy ("Game night"). */
export function joinView(r: JoinRefusal, server: string, now: number): JoinView | null {
    const d = r.data ?? {};
    switch (r.code) {
        case 'BANNED': {
            const until = time(d.banned_until);
            const c = copy.joinBanned(server, until, now);
            return { code: 'BANNED', tone: c.tone, icon: 'ban', title: c.title, body: c.body, actions: d.appealable === true && typeof d.case_number === 'number' ? ['close', 'appeal'] : ['close'], caseNumber: typeof d.case_number === 'number' ? d.case_number : null };
        }
        case 'JOIN_ACCOUNT_TOO_NEW': {
            const q = time(d.qualifies_at);
            // No date from the API: say it generically rather than invent one.
            const c = q === null
                ? { tone: 'wait' as const, title: `Your account is a little too new for ${server}`, body: 'This server lets accounts settle in before they join. Try this invite again a little later.' }
                : copy.joinTooNew(server, q, now);
            return { code: 'JOIN_ACCOUNT_TOO_NEW', tone: c.tone, icon: 'clock', title: c.title, body: c.body, actions: q === null ? ['close'] : ['close', 'remind'], remindAt: q ?? undefined };
        }
        case 'JOIN_EMAIL_UNVERIFIED': {
            const c = copy.joinEmail(server);
            return { code: 'JOIN_EMAIL_UNVERIFIED', tone: c.tone, icon: 'mail', title: c.title, body: c.body, actions: ['close', 'retry'] };
        }
        case 'JOIN_CHECK_FAILED': {
            const c = copy.joinRefused(server);
            // Nothing the person can change, so no retry: only Close.
            return { code: 'JOIN_CHECK_FAILED', tone: c.tone, icon: 'shield', title: c.title, body: c.body, actions: ['close'] };
        }
        case 'JOIN_RECENTLY_DECLINED': {
            // Turned down less than a day ago: the same calm "didn't accept" as the turned-down page, plus the moment the API will
            // take a new ask (`retry_at`), with a reminder for exactly then. Never red, never a reason.
            const at = time(d.retry_at);
            const c = copy.joinRecentlyDeclined(server, at, now);
            return { code: 'JOIN_RECENTLY_DECLINED', tone: c.tone, icon: 'door', title: c.title, body: c.body, actions: at === null ? ['close'] : ['close', 'remind'], remindAt: at ?? undefined };
        }
        case 'JOIN_PAUSED': {
            const c = copy.joinPaused(server);
            return { code: 'JOIN_PAUSED', tone: c.tone, icon: 'clock', title: c.title, body: c.body, actions: ['close', 'remind'], remindAt: now + 3_600_000 };
        }
        case 'JOIN_QUEUE_FULL': {
            const c = copy.joinFull(server);
            return { code: 'JOIN_QUEUE_FULL', tone: c.tone, icon: 'users', title: c.title, body: c.body, actions: ['close'] };
        }
        case 'INVITES_PAUSED': {
            // A MEMBER trying to create an invite (not a joiner): `until` is the lockdown's end when the API says it.
            return { code: 'INVITES_PAUSED', tone: 'wait', icon: 'clock', title: copy.INVITES_PAUSED_TITLE, body: copy.invitesPausedBody(server, time(d.until), now), actions: ['close'] };
        }
        case 'INVITES_MODS_ONLY':
            return { code: 'INVITES_MODS_ONLY', tone: 'info', icon: 'users', title: copy.INVITES_MODS_TITLE, body: copy.invitesModsBody(server), actions: ['close'] };
        default:
            return null;
    }
}

/** "Remind me then": a LOCAL reminder (no server involved): how long to wait, clamped to a sane range. */
export function reminderDelayMs(remindAt: number | undefined, now: number): number {
    const t = remindAt === undefined ? now + 3_600_000 : toMs(remindAt);
    return Math.min(Math.max(t - now, 1000), 14 * 86_400_000);
}

/** A friend-request refusal (`403 FRIEND_REQUEST_SERVER_RESTRICTED`), shown INSIDE Add friend. `available_at` only when the API sends it. */
export function friendPauseView(data: Record<string, unknown> | undefined, who: string, now: number): { title: string; body: string; disabledUntil: number | null } {
    const d = data ?? {};
    const at = time(d.available_at);
    if (d.reason === 'lockdown') {
        const c = copy.friendPauseLockdown(typeof d.server_name === 'string' ? d.server_name : null, at, now);
        return { ...c, disabledUntil: at };
    }
    if (at !== null) {
        const c = copy.friendPauseNewcomer(who, at, typeof d.min_days === 'number' ? d.min_days : null, typeof d.server_name === 'string' ? d.server_name : null, now);
        return { title: c.title, body: c.body, disabledUntil: at };
    }
    // The API (today) sends only a message: say the same thing generically, with no invented date.
    return { title: i18n.t('You can’t send {who} a request just yet.', { who }), body: i18n.t('Friend requests between new members of a shared server are paused for now. Requests {who} sends you still come through.', { who }), disabledUntil: null };
}
