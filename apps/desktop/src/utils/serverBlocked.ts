/**
 * What is stopped in a server until a person allows it again (GET servers/:id/blocked): the warning mark on the server name,
 * its menu, the Server settings pages and the fix buttons all read this one list. The server only sends what YOU can fix.
 */
import { useEffect, useSyncExternalStore } from 'react';
import axios from 'axios';
import { apiUrl } from './apiPath';
import { APPS_INSTALLS_CHANGED_EVENT } from '../components/apps/AppsHost';
import { SAFETY_ALERT_EVENT, SAFETY_CHANGED_EVENT } from './safety';
import { AUTOMATION_PAUSED_EVENT, SERVER_ROSTER_EVENT } from './modEvents';

/** Sent by useRealtime on `server:permissions_changed` (a bot paused, a moderator stopped or let go). */
export const BLOCKED_CHANGED_EVENT = 'cipherline:server-blocked-changed';

export type BlockedKind = 'bot_paused' | 'bot_timed_out' | 'bot_removed' | 'mod_frozen' | 'automation_paused';
export type BlockedTab = 'apps' | 'safety' | 'members' | 'automations';
export interface BlockedItem {
    kind: BlockedKind;
    id: string;
    name: string;
    tab: BlockedTab;
    by_staff?: boolean;
    user_id?: string;
    banned?: boolean;
}

const KINDS: readonly string[] = ['bot_paused', 'bot_timed_out', 'bot_removed', 'mod_frozen', 'automation_paused'];
const TABS: readonly string[] = ['apps', 'safety', 'members', 'automations'];
const NONE: readonly BlockedItem[] = [];

export function parseBlocked(body: unknown): readonly BlockedItem[] {
    const items = (body as { items?: unknown } | null)?.items;
    if (!Array.isArray(items)) return NONE;
    const out = items.filter((i): i is BlockedItem => !!i && typeof i.id === 'string' && typeof i.name === 'string' && KINDS.includes(i.kind) && TABS.includes(i.tab));
    return out.length ? out : NONE;
}

const cache = new Map<string, readonly BlockedItem[]>();
const listeners = new Set<() => void>();
/** One read per server at a time; a poke that lands during a read asks for one more after it. */
const inflight = new Map<string, { again: boolean }>();

export async function refreshBlocked(serverId: string, token: string): Promise<void> {
    const running = inflight.get(serverId);
    if (running) { running.again = true; return; }
    const mine = { again: false };
    inflight.set(serverId, mine);
    try {
        do {
            mine.again = false;
            try {
                const r = await axios.get(apiUrl`/servers/${serverId}/blocked`, { headers: { Authorization: `Bearer ${token}` } });
                cache.set(serverId, parseBlocked(r.data));
                for (const l of listeners) l();
            } catch { /* keep what is on screen: an older server has no such route, and the next poke tries again */ }
        } while (mine.again);
    } finally { inflight.delete(serverId); }
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** `enabled` = this person can open Server settings; nobody else is ever sent anything, so nobody else asks. */
export function useServerBlocked(serverId: string, token: string | null, enabled: boolean): readonly BlockedItem[] {
    const items = useSyncExternalStore(subscribe, () => cache.get(serverId) ?? NONE);
    useEffect(() => {
        if (!enabled || !token) return;
        void refreshBlocked(serverId, token);
        let timer: ReturnType<typeof setTimeout> | null = null;
        const poke = (ev: Event) => {
            const sid = (ev as CustomEvent<{ server_id?: string | null }>).detail?.server_id;
            if (sid && sid !== serverId) return;
            if (!timer) timer = setTimeout(() => { timer = null; void refreshBlocked(serverId, token); }, 500 + Math.random() * 1500);
        };
        const names = [BLOCKED_CHANGED_EVENT, APPS_INSTALLS_CHANGED_EVENT, SAFETY_ALERT_EVENT, SAFETY_CHANGED_EVENT, SERVER_ROSTER_EVENT, AUTOMATION_PAUSED_EVENT];
        for (const n of names) window.addEventListener(n, poke);
        return () => { if (timer) clearTimeout(timer); for (const n of names) window.removeEventListener(n, poke); };
    }, [serverId, token, enabled]);
    return enabled ? items : NONE;
}
