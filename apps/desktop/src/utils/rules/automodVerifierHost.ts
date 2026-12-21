/**
 * Automod on THIS device: the real adapters for the loop in automodVerifier.ts (axios + the automod and moderation routes, the Electron
 * channel crypto, the member list, the rules registry) and the device's own opt-in list. Wiring only; every decision is in
 * automodVerdict.ts / automodVerifier.ts and unit-tested there.
 *
 * The opt-in is per device and per server ("Run automod on this device while it's open"): the server keeps the authoritative row
 * (PUT servers/:sid/automod/verifier, which checks the moderator's right), and this device remembers which servers it said yes for, in
 * its encrypted local store, so it can start working the moment it opens. A server that answers 403 (the right was taken away, or the
 * device was revoked) is forgotten here.
 */
import axios from 'axios';
import { apiUrl } from '../apiPath';
import secureLocalStore from '../secureLocalStore';
import { peekRoster, refreshRoster } from '../serverRosterCache';
import { verifierRulesOf } from './automodVerdict';
import { AutomodVerifier, type AutomodIo, type AutomodRow } from './automodVerifier';
import type { PolicyRow } from './policyLists';
import { ensureHiddenChannelKey, getRulesSession, openRulesRuntime, policyCrypto, requestPolicyKey } from './rulesRegistry';
import { AUTOMOD_PENDING_EVENT } from './rulesEvents';
import { memberFacts } from './authorFacts';

/** This device's automod opt-ins (server ids). Per account (secureLocalStore isolates accounts); never restored from a backup. */
export const AUTOMOD_SERVERS_KEY = 'cl_automod_verifier_servers_v1';

const VIA = { 'X-Cipherline-Via': 'automod' };
const listeners = new Set<() => void>();
let verifier: AutomodVerifier | null = null;
let ownerOf: (serverId: string) => string | null = () => null;

function readServers(): string[] {
    try {
        const raw = secureLocalStore.getItem(AUTOMOD_SERVERS_KEY);
        const v = raw ? JSON.parse(raw) as unknown : [];
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch { return []; }
}

function writeServers(ids: string[]): void {
    try { secureLocalStore.setItem(AUTOMOD_SERVERS_KEY, JSON.stringify([...new Set(ids)])); } catch { /* best effort: the server row is authoritative */ }
    verifier?.setServers(ids);
    for (const l of listeners) { try { l(); } catch { /* a listener never breaks the host */ } }
}

/** Is automod switched on for `serverId` on this device (as far as this device knows)? */
export function automodOnHere(serverId: string): boolean { return readServers().includes(serverId); }
export function onAutomodServersChanged(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }

const auth = () => {
    const s = getRulesSession();
    return { headers: { Authorization: `Bearer ${s?.token ?? ''}`, 'x-device-id': s?.deviceId ?? '' } };
};
const statusOf = (e: unknown): number | undefined => (e as { response?: { status?: number } })?.response?.status;

export interface AutomodStatus {
    available: boolean;
    enabled_here: boolean;
    my_devices: number;
    verifier_devices: number;
    waiting: number;
    settings: { allow_kick_ban: boolean; bypass_action: string; bypass_timeout_s: number };
}

export async function fetchAutomodStatus(serverId: string): Promise<AutomodStatus> {
    const deviceId = getRulesSession()?.deviceId;
    const r = await axios.get(apiUrl`/servers/${serverId}/automod/verifier`, { ...auth(), params: deviceId ? { device_id: deviceId } : {} });
    return r.data as AutomodStatus;
}

/** Switch automod on or off for this device in one server. The server checks the right and audits it. */
export async function setAutomodOnThisDevice(serverId: string, enabled: boolean): Promise<void> {
    const deviceId = getRulesSession()?.deviceId;
    if (!deviceId) throw new Error('not signed in');
    await axios.put(apiUrl`/servers/${serverId}/automod/verifier`, { device_id: deviceId, enabled }, auth());
    const cur = readServers().filter(s => s !== serverId);
    writeServers(enabled ? [...cur, serverId] : cur);
}

function forget(serverId: string): void {
    if (readServers().includes(serverId)) writeServers(readServers().filter(s => s !== serverId));
}

/**
 * Bring this device's list in line with what the server says (`enabled_here` from the status call): the server row is authoritative, so a
 * switch turned off elsewhere (the device was revoked, the right taken away) stops here, and one this device forgot starts again.
 */
export function syncAutomodHere(serverId: string, enabledOnServer: boolean): void {
    const here = readServers().includes(serverId);
    if (here === enabledOnServer) return;
    writeServers(enabledOnServer ? [...readServers(), serverId] : readServers().filter(s => s !== serverId));
}

function realIo(): AutomodIo {
    return {
        async claim(serverId) {
            const deviceId = getRulesSession()?.deviceId ?? '';
            try {
                return (await axios.post(apiUrl`/servers/${serverId}/automod/claim`, { device_id: deviceId }, auth())).data;
            } catch (e) {
                if (statusOf(e) === 403) forget(serverId);
                throw e;
            }
        },
        async fetchRow(channelId, messageId) {
            const r = await axios.get(apiUrl`/channels/${channelId}/messages`, { ...auth(), params: { ids: messageId, limit: 1 } });
            const rows = Array.isArray(r.data) ? r.data as AutomodRow[] : [];
            return rows.find(x => x.id === messageId) ?? null;
        },
        async decrypt(serverId, channelId, row) {
            // The bridge checks the sender's signature before it returns anything.
            const open = async () => JSON.parse(await policyCrypto.decrypt(row as unknown as PolicyRow, channelId)) as unknown;
            try { return await open(); } catch { /* most likely this device does not hold the channel's key yet */ }
            try { await ensureHiddenChannelKey(serverId, channelId); return await open(); } catch { return null; }
        },
        async rules(serverId) {
            const rt = await openRulesRuntime(serverId);
            if (!rt) return null;
            const p = rt.getState().phase;
            if (p === 'idle' || p === 'loading') await rt.refresh().catch(() => undefined);
            const st = rt.getState();
            if (st.phase !== 'ready' && st.phase !== 'none') return null;
            // A rule over a custom list cannot run until its list is readable: judging without it would wave a real hit through.
            if (st.listsPending) { void requestPolicyKey(serverId).then(() => rt.retryLists()).catch(() => undefined); return null; }
            return verifierRulesOf(rt);
        },
        async author(serverId, userId) {
            const token = getRulesSession()?.token ?? null;
            const roster = await refreshRoster(serverId, token).catch(() => peekRoster(serverId));
            const m = roster?.members.find(x => x.user_id === userId);
            return { roles: m && Array.isArray(m.role_ids) ? m.role_ids : null, isOwner: ownerOf(serverId) === userId, ...(memberFacts(m).member_joined_at !== undefined ? { joinedAt: memberFacts(m).member_joined_at } : {}) };
        },
        async report(serverId, alertId, body) {
            const deviceId = getRulesSession()?.deviceId ?? '';
            try {
                await axios.post(apiUrl`/servers/${serverId}/automod/alerts/${alertId}/result`, { device_id: deviceId, ...body }, { headers: { ...auth().headers, ...VIA } });
                return 'ok';
            } catch (e) {
                if (statusOf(e) === 409) return 'lease_lost';
                throw e;
            }
        },
        async act(serverId, userId, action, reason) {
            const opts = { headers: { ...auth().headers, ...VIA } };
            switch (action.kind) {
                case 'timeout': await axios.post(apiUrl`/servers/${serverId}/members/${userId}/mute`, { duration_seconds: action.secs, reason }, opts); break;
                case 'warn': await axios.post(apiUrl`/servers/${serverId}/members/${userId}/warn`, { reason }, opts); break;
                case 'kick': await axios.post(apiUrl`/servers/${serverId}/members/${userId}/kick`, { reason }, opts); break;
                case 'ban': await axios.post(apiUrl`/servers/${serverId}/members/${userId}/ban`, { reason }, opts); break;
            }
        },
        schedule: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
        now: () => Date.now(),
        random: () => Math.random(),
        log: (event, detail) => { console.info(`[automod] ${event}`, detail ?? {}); },
    };
}

/**
 * Start the loop for the signed-in account (RulesHost calls this once the rules session is bound). Returns the stop function.
 * `owner` names each server's owner so the owner is never punished (the moderation routes refuse it anyway).
 */
export function startAutomodVerifier(owner: (serverId: string) => string | null): () => void {
    verifier?.stop();
    ownerOf = owner;
    const v = new AutomodVerifier(realIo());
    verifier = v;
    let alive = true;
    void secureLocalStore.whenAccountReady().catch(() => undefined).then(() => { if (alive) v.setServers(readServers()); });
    const onPending = (e: Event) => {
        const sid = (e as CustomEvent<{ server_id?: string }>).detail?.server_id;
        if (typeof sid === 'string') v.poke(sid);
    };
    const onOnline = () => { for (const s of readServers()) v.poke(s); };
    window.addEventListener(AUTOMOD_PENDING_EVENT, onPending);
    window.addEventListener('online', onOnline);
    return () => {
        alive = false;
        window.removeEventListener(AUTOMOD_PENDING_EVENT, onPending);
        window.removeEventListener('online', onOnline);
        v.stop();
        if (verifier === v) verifier = null;
    };
}
