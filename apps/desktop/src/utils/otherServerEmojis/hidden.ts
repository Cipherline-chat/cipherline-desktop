/**
 * Servers whose emojis this person has HIDDEN from the emoji picker's
 * "Other servers" sections (owner 2026-12-12: people join servers whose
 * emojis they would never use). A list of server ids, nothing else.
 *
 * Encrypted at rest like every renderer setting (secureLocalStore),
 * account-scoped, in the encrypted backup and the device history transfer
 * (backupRegistry: included). Never sent to the API: which servers someone
 * ignores is nobody else's business. Hiding only affects the picker; emojis
 * other people send still show.
 */
import { useSyncExternalStore } from 'react';
import secureLocalStore from '../secureLocalStore';

export const hiddenEmojiServersKey = (uid: string) => `cipherline_hidden_emoji_servers_${uid}`;
/** More than anyone is in; bounds a damaged or hostile restore. */
export const HIDDEN_EMOJI_SERVERS_MAX = 500;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uid = () => { try { return secureLocalStore.getItem('cipherline_user_id') || null; } catch { return null; } };

/** Pure: a stored value -> a clean, de-duplicated id list. */
export function parseHiddenServers(raw: string | null | undefined): string[] {
    if (!raw) return [];
    try {
        const v: unknown = JSON.parse(raw);
        if (!Array.isArray(v)) return [];
        return [...new Set(v.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))].slice(0, HIDDEN_EMOJI_SERVERS_MAX);
    } catch { return []; }
}

/** Pure: the list with `serverId` hidden (true) or shown (false). Newest hidden first. */
export function withHidden(list: readonly string[], serverId: string, hidden: boolean): string[] {
    const rest = list.filter(id => id !== serverId);
    return (hidden ? [serverId, ...rest] : rest).slice(0, HIDDEN_EMOJI_SERVERS_MAX);
}

const listeners = new Set<() => void>();
let cache: { uid: string | null; list: string[] } | null = null;

function read(): string[] {
    const u = uid();
    if (cache && cache.uid === u) return cache.list;
    const list = u ? parseHiddenServers(secureLocalStore.getItem(hiddenEmojiServersKey(u))) : [];
    cache = { uid: u, list };
    return list;
}

export function hiddenEmojiServers(): string[] { return read(); }

export function setEmojiServerHidden(serverId: string, hidden: boolean): void {
    const u = uid();
    if (!u || !UUID_RE.test(serverId)) return;
    const next = withHidden(read(), serverId, hidden);
    try { secureLocalStore.setItem(hiddenEmojiServersKey(u), JSON.stringify(next)); } catch { /* keep the in-memory answer */ }
    cache = { uid: u, list: next };
    for (const cb of [...listeners]) cb();
}

function subscribe(cb: () => void): () => void {
    listeners.add(cb);
    return () => { listeners.delete(cb); };
}

/** The hidden list, live. */
export function useHiddenEmojiServers(): string[] {
    return useSyncExternalStore(subscribe, read);
}
