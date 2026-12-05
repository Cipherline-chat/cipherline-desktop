/**
 * The sentence an OS notification carries for something moderation did to the member (SPEC 9.3 "Where a notice lands": "Game night: you're
 * in a timeout until 4:40 PM"). PURE. null = nothing worth interrupting for. Never names a moderator, never carries a trap-channel cause
 * (a hold reads as any hold), and the clock comes from the shared formatter so a 24 h setting is honoured.
 */
import { formatClock } from '../a11y/timeFormat';
import type { MemberActioned } from './memberState';

export function osNoticeText(e: MemberActioned, server: string): string | null {
    switch (e.action) {
        case 'timeout': return e.expiresAt === null ? null : `${server}: you’re in a timeout until ${formatClock(e.expiresAt)}`;
        case 'hold': return `${server}: you’re on hold for now`;
        case 'kick':
        case 'softban': return `${server}: you were removed`;
        case 'ban': return `${server}: you’re banned`;
        case 'untimeout':
        case 'release': return `${server}: you can chat again`;
        case 'appeal_accepted': return `${server}: the moderators accepted your appeal`;
        case 'appeal_rejected': return `${server}: the moderators answered your appeal`;
        default: return null;
    }
}
