/**
 * The Moderation screen (owner's UX round 2026-12-02, marks 30 / 38 / 39): ONE screen for moderators with two tabs, Inbox (today's Mod
 * inbox: reports, appeals, flagged messages, join requests) and Live (today's Lockdown mode: who is joining and posting, threat level,
 * clean-up). The pure part: which tab opens, the tab keys, and the words on the header shield and the lockdown bar. UX only; the API
 * re-checks every read and action.
 */

import * as i18n from '../../i18n';
export type ModerationTab = 'inbox' | 'live';

export const MODERATION_TABS: ReadonlyArray<{ id: ModerationTab; label: string }> = [
    { id: 'inbox', get label() { return i18n.t('Inbox'); } },
    { id: 'live', get label() { return i18n.t('Live'); } },
];

/** An explicit request wins (the raid card and the chat's lockdown bar ask for Live). Otherwise Live while locked down, else the Inbox. */
export function openingTab(request: ModerationTab | null | undefined, lockedDown: boolean): ModerationTab {
    if (request === 'inbox' || request === 'live') return request;
    return lockedDown ? 'live' : 'inbox';
}

/** WAI-ARIA tabs with automatic activation: Left / Right wrap, Home / End jump. null = not a tab key. */
export function tabAfterKey(cur: ModerationTab, key: string): ModerationTab | null {
    const ids = MODERATION_TABS.map(t => t.id);
    const i = ids.indexOf(cur);
    if (key === 'ArrowRight') return ids[(i + 1) % ids.length];
    if (key === 'ArrowLeft') return ids[(i - 1 + ids.length) % ids.length];
    if (key === 'Home') return ids[0];
    if (key === 'End') return ids[ids.length - 1];
    return null;
}

/** "99+" past two digits, like every other badge. */
export const badgeText = (n: number): string => (n > 99 ? '99+' : String(Math.max(0, Math.trunc(n))));

/** The server header's shield: its accessible name carries the waiting count and the lockdown, which the eye gets from the badge and ring. */
export function shieldLabel(waiting: number, lockedDown: boolean): string {
    const parts = ['Moderation'];
    if (waiting > 0) parts.push(`${badgeText(waiting)} waiting`);
    if (lockedDown) parts.push('server locked down');
    return parts.join(', ');
}

export function shieldTitle(lockedDown: boolean): string {
    return lockedDown ? i18n.t('Moderation: this server is locked down (Ctrl+Shift+M)') : i18n.t('Moderation (Ctrl+Shift+M)');
}

/** "Lockdown extended by 30 minutes" / "by 1 hour" / "by 6 hours". */
export function extendedText(minutes: number): string {
    if (minutes >= 60 && minutes % 60 === 0) {
        const h = minutes / 60;
        return i18n.t('{h, plural, one {Lockdown extended by # hour} other {Lockdown extended by # hours}}', { h });
    }
    return i18n.t('{minutes, plural, one {Lockdown extended by # minute} other {Lockdown extended by # minutes}}', { minutes });
}

/** What a refused extend means, in plain words (the API's codes: 409 NOT_IN_LOCKDOWN, 403, 429). */
export function extendErrorText(status: number | undefined, code: string | undefined): string {
    if (code === 'NOT_IN_LOCKDOWN' || status === 409) return i18n.t('The lockdown already ended.');
    if (status === 403) return i18n.t('You can’t extend this lockdown.');
    if (status === 429) return i18n.t('Slow down a moment, then try again.');
    return i18n.t('Could not extend the lockdown. Try again.');
}
