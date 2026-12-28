/**
 * "Say hi" starters for someone new to a server.
 *
 * Why: of the accounts created since launch, those who never post in their first two days come back far less often.
 * A blank message box is the hard part, so a new member is offered a first line. Picking one only puts it in the box:
 * nothing is sent until they press Enter, and it goes through the normal encrypted send.
 */

import { secureLocalStore } from './secureLocalStore';

/** How long after joining a server the starters are offered. */
export const SAY_HI_DAYS = 7;

const DAY_MS = 86_400_000;
const key = (userId: string) => `cipherline_say_hi_done_${userId}`;

/** Put away for good once they have posted, picked a line or closed the row. */
export function sayHiDone(userId: string): boolean {
    try { return secureLocalStore.getItem(key(userId)) === '1'; } catch { return true; }
}

export function finishSayHi(userId: string): void {
    try { secureLocalStore.setItem(key(userId), '1'); } catch { /* storage full or blocked: offering again is harmless */ }
}

/** Joined this server within the last SAY_HI_DAYS. An unknown join date is never "new". */
export function isNewHere(joinedAt: string | number | null | undefined, now = Date.now()): boolean {
    if (joinedAt == null) return false;
    const t = typeof joinedAt === 'number' ? joinedAt : Date.parse(joinedAt);
    return Number.isFinite(t) && now - t >= 0 && now - t < SAY_HI_DAYS * DAY_MS;
}
