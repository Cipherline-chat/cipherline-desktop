import { isInviteUsable } from '../../../utils/inviteLimits';
import * as i18n from '../../../i18n';

/** The fields of a GET /servers/:id/invites row the card reads. */
export interface BringInvite {
    code: string;
    created_at: string;
    expires_at: string | null;
    max_uses: number | null;
    uses: number;
}

/**
 * The invite to put in the announcement: the newest one that works, never
 * expires and has no use cap (a post in the old Discord server stays up for
 * weeks, so a 7-day link would quietly die under it). null = make one.
 */
export function pickLastingInvite<T extends BringInvite>(rows: readonly T[], now: number = Date.now()): T | null {
    return [...rows]
        .filter(r => r && typeof r.code === 'string' && r.expires_at === null && r.max_uses === null && isInviteUsable(r, now))
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0] ?? null;
}

/** The post for the admin's Discord server (marketing doc 2026-12-10, section 5), with the link in it. */
export function bringMembersAnnouncement(link: string): string {
    return i18n.t('We’re setting up a home on Cipherline, a community chat where our messages, files and calls are end-to-end encrypted, so they can’t end up in search results. Our channels and roles are already there.\n\nJoin with this invite: {link}\n\nWorks on Windows, Mac, Linux, iPhone and Android, and there’s no ID or face scan.', { link });
}

/**
 * The counter line. `joined` = people in the Cipherline server other than you
 * (null while loading); `discordOthers` = non-bot people in the Discord member
 * list other than you (null from an older main process). The "of M" form is
 * only used when it can be true: M is known and at least N.
 */
export function joinedLine(joined: number | null, discordOthers: number | null, capped: boolean): string {
    if (joined === null) return i18n.t('Counting who has joined…');
    if (discordOthers !== null && discordOthers > 0 && joined <= discordOthers) {
        return capped
            ? i18n.t('{joined} of your {total}+ Discord members have joined', { joined: joined.toLocaleString(), total: discordOthers.toLocaleString() })
            : i18n.t('{total2, plural, one {{joined} of your {total} Discord member has joined} other {{joined} of your {total} Discord members have joined}}', { joined: joined.toLocaleString(), total: discordOthers.toLocaleString(), total2: discordOthers });
    }
    return i18n.t('{joined, plural, =0 {Nobody has joined yet} one {# person has joined} other {# people have joined}}', { joined });
}
