/**
 * The apps that are IN a call: an app that can play sounds, or has a video or music in its player, shows like a member
 * while anyone in the call has it open,
 * lights up while it plays, and has its own volume, mute and server mute (call/CallAppCards.tsx).
 *
 * Its sound travels on the track of whoever pressed (callsound/publisher.ts), so what the others need to know rides on
 * that member's connection as two attributes:
 *   - `cl.apps`: the sound apps of this server they have open, `[{id, n}]`,
 *   - `cl.appplay`: the app whose sound is on their track right now.
 * Server mute is the call's own (LiveKit room metadata, written by the API for a moderator): every client honours it,
 * whoever presses the sound and however late they joined.
 *
 * "Mute" and volume are mine, per app, kept on this device.
 */
import secureLocalStore from '../../utils/secureLocalStore';

export const CALL_APPS_ATTR = 'cl.apps';
export const APP_PLAYING_ATTR = 'cl.appplay';
/** How many apps one member announces (LiveKit attributes are small). */
export const CALL_APPS_MAX = 8;

/** `install`: the app as added to this server, for App Settings and Report. */
export interface CallApp { id: string; name: string; install?: string }

const APP_ID = /^[a-z][a-z0-9]{1,15}(\.[a-z0-9][a-z0-9-]{1,31}){1,2}$/;

export const encodeCallApps = (apps: readonly CallApp[]): string =>
    apps.length ? JSON.stringify(apps.slice(0, CALL_APPS_MAX).map(a => ({ id: a.id, n: a.name.slice(0, 40), i: a.install }))) : '';

/** Another member's `cl.apps`. Anything malformed is nothing. */
export function decodeCallApps(raw: string | undefined): CallApp[] {
    if (!raw) return [];
    try {
        const list: unknown = JSON.parse(raw);
        if (!Array.isArray(list)) return [];
        return list.slice(0, CALL_APPS_MAX).flatMap(e => {
            const { id, n, i } = (e ?? {}) as { id?: unknown; n?: unknown; i?: unknown };
            return typeof id === 'string' && APP_ID.test(id) && typeof n === 'string' && n.trim()
                ? [{ id, name: n.trim().slice(0, 40), ...(typeof i === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(i) ? { install: i } : {}) }] : [];
        });
    } catch { return []; }
}

/** The apps a moderator muted in this call. */
export function serverMutedApps(metadata: string | undefined): ReadonlySet<string> {
    if (!metadata) return new Set();
    try {
        const list: unknown = (JSON.parse(metadata) as { muted_apps?: unknown } | null)?.muted_apps;
        return new Set(Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : []);
    } catch { return new Set(); }
}

/** How many times each app has been disconnected from this call. A count that goes up is a disconnect to obey. */
export function appDisconnects(metadata: string | undefined): Readonly<Record<string, number>> {
    if (!metadata) return {};
    try {
        const kicks: unknown = (JSON.parse(metadata) as { app_kicks?: unknown } | null)?.app_kicks;
        return Object.fromEntries(Object.entries((kicks ?? {}) as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'));
    } catch { return {}; }
}

interface AttrHolder { attributes?: Readonly<Record<string, string>> }

/** Everybody's apps, one entry each, and which of them are playing now. */
export function appsInCall(people: Iterable<AttrHolder>): { apps: CallApp[]; playing: ReadonlySet<string> } {
    const apps = new Map<string, CallApp>();
    const playing = new Set<string>();
    for (const p of people) {
        for (const a of decodeCallApps(p.attributes?.[CALL_APPS_ATTR])) if (!apps.has(a.id)) apps.set(a.id, a);
        const on = p.attributes?.[APP_PLAYING_ATTR];
        if (on) playing.add(on);
    }
    return { apps: [...apps.values()].sort((a, b) => a.id.localeCompare(b.id)), playing };
}

const volKey = (appId: string) => `cipherline_vol_app_${appId}`;
const muteKey = (appId: string) => `cipherline_app_call_muted_${appId}`;
const listeners = new Set<() => void>();
let version = 0;
const changed = () => { version++; for (const fn of listeners) fn(); };

export const subscribeAppMix = (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const appMixVersion = () => version;

/** 0-2 like a person's volume, default 1. */
export function getAppVolume(appId: string): number {
    try {
        const raw = secureLocalStore.getItem(volKey(appId));
        const v = raw === null ? 1 : parseFloat(raw);
        return Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : 1;
    } catch { return 1; }
}

export function setAppVolume(appId: string, v: number): void {
    if (!Number.isFinite(v)) return;
    try { secureLocalStore.setItem(volKey(appId), String(Math.max(0, Math.min(2, v)))); } catch { /* a UI preference; best-effort */ }
    changed();
}

export function isAppMuted(appId: string): boolean {
    try { return secureLocalStore.getItem(muteKey(appId)) === '1'; } catch { return false; }
}

export function setAppMuted(appId: string, muted: boolean): void {
    try {
        if (muted) secureLocalStore.setItem(muteKey(appId), '1');
        else secureLocalStore.removeItem(muteKey(appId));
    } catch { /* a UI preference; best-effort */ }
    changed();
}

/** How loud this app is for me: 0 when I or a moderator muted it. No app named (an older sender) = as it is. */
export function appGain(appId: string | undefined, serverMuted: ReadonlySet<string>): number {
    if (!appId) return 1;
    return serverMuted.has(appId) || isAppMuted(appId) ? 0 : getAppVolume(appId);
}
