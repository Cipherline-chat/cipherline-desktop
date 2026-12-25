/**
 * "I have played that day's puzzle" (contract §30): the app says so while it is open, and its result cards in chat
 * then offer the results instead of the game. Kept on this device; nothing is sent anywhere.
 */
import { useSyncExternalStore } from 'react';
import secureLocalStore from '../../utils/secureLocalStore';

const KEEP = 60;
const key = (userId: string) => `cipherline_miniapps_card_done_${userId}`;
const listeners = new Set<() => void>();

function read(userId: string): string[] {
    try {
        const v = JSON.parse(secureLocalStore.getItem(key(userId)) ?? '[]') as unknown;
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-KEEP) : [];
    } catch { return []; }
}

const mark = (installId: string, day: number, lang: string) => `${installId}:${day}:${lang}`;

export function markCardDone(userId: string, installId: string, day: number, lang: string): void {
    const m = mark(installId, day, lang);
    const all = read(userId);
    if (all.includes(m)) return;
    try { secureLocalStore.setItem(key(userId), JSON.stringify([...all, m].slice(-KEEP))); } catch { return; }
    listeners.forEach(l => l());
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function useCardDone(userId: string | null, installId: string, day: number, lang: string): boolean {
    const get = () => !!userId && read(userId).includes(mark(installId, day, lang));
    return useSyncExternalStore(subscribe, get, get);
}
