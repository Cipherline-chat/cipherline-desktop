/**
 * Between the API's member-id world and the frame's AppUserId world (contract §7, §11.6), for one install:
 *
 *  - id mapping: the API stores and pushes MEMBER ids (authors, players); the frame only ever sees AppUserIds. The
 *    mapping comes from `GET /installs/:id/members` and is cached per install.
 *  - opening a sealed row: the platform host (P3/P4) does the crypto. This side supplies the row's own context and
 *    the author DEVICE's identity key, looked up the same way message senders are (`/keys/identity_keys`, folded
 *    into the device directory, refused when the directory says the key is not that device's). A row that fails to
 *    open is dropped by the session log (M5), never shown.
 *  - sealing and appending: the current channel key epoch, this device's ids, the platform host's seal, then POST.
 *
 * Nothing here holds key material; `RecordCtx` and the sealed fields are the same opaque values the API stores.
 */
import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { recordFullUser, status as directoryStatus, type DirectoryEntry } from '../../utils/deviceDirectory';
import { miniappsApi, type EventRow, type InstallMember, type SessionRow } from '../api';
import { MiniappError, type AppUserId } from '../contract';
import type { MiniappsPlatformHost, RecordCtx } from '../host';
import { NOBODY, type OpenResult, type SealedEvent } from '../sync/eventReader';

// ── who am I (set by MiniappsRoot) ──────────────────────────────────────────

let identity: { userId: string; deviceId: string } | null = null;
export function setMiniappsIdentity(v: { userId: string; deviceId: string } | null): void { identity = v; }
export function miniappsIdentity(): { userId: string; deviceId: string } | null { return identity; }

// ── member id ↔ AppUserId ───────────────────────────────────────────────────

const maps = new Map<string, IdMap>();
type IdMap = { toApp: Map<string, AppUserId>; toUser: Map<AppUserId, string> };
const pair = (m: IdMap, user: string, app: AppUserId) => { if (!m.toApp.has(user) && !m.toUser.has(app)) { m.toApp.set(user, app); m.toUser.set(app, user); } };
const mapFor = (installId: string): IdMap => {
    let m = maps.get(installId);
    if (!m) { m = { toApp: new Map(), toUser: new Map() }; maps.set(installId, m); }
    return m;
};

/**
 * The pairs come from the server, so they are held to this: one member is one id and one id is one member for as long as the app runs (the
 * first answer stays), and an answer about somebody nobody asked for is ignored. The server can then not show one member's entries under
 * another name later on; that it names the right one at first is checked against what the author signed (`openRecord`).
 */
async function fill(token: string, installId: string, ids: string[]): Promise<void> {
    const m = mapFor(installId);
    const missing = [...new Set(ids)].filter(id => !m.toApp.has(id) && !m.toUser.has(id));
    for (let i = 0; i < missing.length; i += 100) {
        const { members } = await miniappsApi.members(token, installId, missing.slice(i, i + 100));
        for (const x of members) if (missing.includes(x.user_id) || missing.includes(x.app_user_id)) { pair(m, x.user_id, x.app_user_id); keepProfile(installId, x); }
    }
}

// ── names and pictures the server gives for people the roster has not loaded (contract §20.3) ──

const PROFILE_TTL_MS = 5 * 60_000;
export interface MemberProfile { name: string | null; avatar_url: string | null; at: number }
const profiles = new Map<string, MemberProfile>();
function keepProfile(installId: string, x: InstallMember): void {
    // An older API says neither, and then there is nothing to keep.
    if (x.name === undefined && x.avatar_url === undefined) return;
    profiles.set(`${installId}/${x.user_id}`, {
        name: typeof x.name === 'string' ? x.name : null, avatar_url: typeof x.avatar_url === 'string' ? x.avatar_url : null, at: Date.now(),
    });
}
export const memberProfile = (installId: string, userId: string): MemberProfile | null => profiles.get(`${installId}/${userId}`) ?? null;

/** Asks for the profiles that are missing or old, 100 at a time. */
export async function ensureProfiles(token: string, installId: string, userIds: string[]): Promise<void> {
    const old = [...new Set(userIds)].filter(u => { const p = memberProfile(installId, u); return !p || Date.now() - p.at > PROFILE_TTL_MS; });
    for (let i = 0; i < old.length; i += 100) {
        const batch = old.slice(i, i + 100);
        const { members } = await miniappsApi.members(token, installId, batch);
        for (const x of members) if (batch.includes(x.user_id)) keepProfile(installId, x);
    }
}

export async function toAppUserIds(token: string, installId: string, userIds: string[]): Promise<Map<string, AppUserId>> {
    await fill(token, installId, userIds);
    const m = mapFor(installId);
    return new Map(userIds.filter(u => m.toApp.has(u)).map(u => [u, m.toApp.get(u)!]));
}

export async function toUserIds(token: string, installId: string, appIds: AppUserId[]): Promise<Map<AppUserId, string>> {
    await fill(token, installId, appIds);
    const m = mapFor(installId);
    return new Map(appIds.filter(a => m.toUser.has(a)).map(a => [a, m.toUser.get(a)!]));
}

/** Seeds the map with the member's own pair (from `/me`), so their own events never need a lookup. */
export function rememberSelf(installId: string, userId: string, appUserId: AppUserId): void { pair(mapFor(installId), userId, appUserId); }

export function _resetRecordsForTests(): void { maps.clear(); pubs.clear(); profiles.clear(); batchGone = false; identity = null; }

// ── author device keys ──────────────────────────────────────────────────────

const PUB_TTL_MS = 5 * 60_000;
const pubs = new Map<string, { at: number; devices: Record<string, string>; denied?: boolean }>();
/** An API older than the batch route (contract §20.5): asked once, then one author at a time as before. */
let batchGone = false;

function keepKeys(userId: string, rows: DirectoryEntry[]): { at: number; devices: Record<string, string> } {
    recordFullUser(userId, rows);
    const devices: Record<string, string> = {};
    for (const r of rows) {
        const pub = r.identity_key_pub_b64 ?? r.identity_pub_b64;
        if (typeof r.device_id === 'string' && typeof pub === 'string') devices[r.device_id] = pub;
    }
    const hit = { at: Date.now(), devices };
    pubs.set(userId, hit);
    return hit;
}

/** Several authors' keys in one request (`POST /keys/identity_keys/batch`), so a long log does not ask once per author. */
export async function prefetchKeys(token: string, userIds: string[]): Promise<void> {
    const need = [...new Set(userIds)].filter(u => { const h = pubs.get(u); return !h || Date.now() - h.at > PUB_TTL_MS; });
    if (need.length < 2 || batchGone) return;
    for (let i = 0; i < need.length; i += 100) {
        const batch = need.slice(i, i + 100);
        try {
            const res = await axios.post(apiUrl`/keys/identity_keys/batch`, { user_ids: batch }, { headers: { Authorization: `Bearer ${token}` } });
            const users = (res.data as { users?: Record<string, DirectoryEntry[]> })?.users;
            if (!users || typeof users !== 'object') return;
            for (const u of batch) {
                // Somebody left out is somebody this member may not look up: remembered, not asked for one at a time.
                if (Array.isArray(users[u])) keepKeys(u, users[u]);
                else pubs.set(u, { at: Date.now(), devices: {}, denied: true });
            }
        } catch (e) {
            if ((e as { response?: { status?: number } })?.response?.status === 404) batchGone = true;
            return; // the single route answers for whoever is still missing
        }
    }
}

export async function devicePub(token: string, userId: string, deviceId: string): Promise<string | null> {
    let hit = pubs.get(userId);
    if (hit?.denied && Date.now() - hit.at <= PUB_TTL_MS) return null;
    if (!hit || Date.now() - hit.at > PUB_TTL_MS || !hit.devices[deviceId]) {
        const res = await axios.get(apiUrl`/keys/identity_keys?user_id=${userId}`, { headers: { Authorization: `Bearer ${token}` } });
        hit = keepKeys(userId, (Array.isArray(res.data) ? res.data : []) as DirectoryEntry[]);
    }
    const pub = hit.devices[deviceId] ?? null;
    // The directory is the same check message attribution uses: a device listed under another account is refused.
    if (pub && directoryStatus(userId, pub, deviceId) === 'mismatch') return null;
    return pub;
}

/**
 * Whether `pub` may be taken as the key of that member's device. A device added since this computer last looked is
 * ordinary, so it looks again first; a key or device filed under somebody else is not.
 */
export async function authorKeyOk(token: string, userId: string, deviceId: string, pub: string): Promise<boolean> {
    if (directoryStatus(userId, pub, deviceId) !== 'mismatch') return true;
    try { return (await devicePub(token, userId, deviceId)) === pub; } catch { return false; }
}

// ── sessions as the frame sees them ─────────────────────────────────────────

export interface FrameSession { id: string; mode: 'shared' | 'private'; title?: string; players: AppUserId[]; spectators: boolean; created_by: AppUserId; head_seq?: number }

/** `heads`: the newest event's number with each row, for an app that asked (contract §14, 2026-12-14). */
export async function frameSessions(token: string, installId: string, rows: SessionRow[], fallbackCreator?: AppUserId, heads = false): Promise<FrameSession[]> {
    const ids = rows.flatMap(r => [r.created_by, ...r.players]);
    const map = await toAppUserIds(token, installId, ids);
    return rows.flatMap(r => {
        // The shared session belongs to the install: when whoever installed the app has since left the server (or can
        // no longer see the channel) it must still be listed, so it falls back to the asking member.
        const creator = map.get(r.created_by) ?? (r.mode === 'shared' ? fallbackCreator : undefined);
        if (!creator) return [];
        return [{ id: r.session_id, mode: r.mode, players: r.players.map(p => map.get(p)).filter((x): x is AppUserId => !!x), spectators: r.spectators, created_by: creator, ...(heads ? { head_seq: Math.max(0, Number(r.head_seq) || 0) } : {}) }];
    });
}

// ── open / seal ─────────────────────────────────────────────────────────────

/** `topic:<id>` is how topics seal (contract §16.2), so no session may use a name that could be taken for one. */
const notASessionId = (sessionId: string): boolean => sessionId.includes(':');

/** `self` = this member's own AppUserId, signed into everything they write. */
export interface RecordScope { token: string; host: MiniappsPlatformHost; installId: string; channelId: string; sessionId: string; self?: AppUserId }

/** Server rows → session-log records: authors mapped to AppUserIds. A row whose author can't be mapped keeps its number (author null). */
export async function rowsToRecords(scope: RecordScope, rows: EventRow[]): Promise<SealedEvent[]> {
    const map = await toAppUserIds(scope.token, scope.installId, rows.map(r => r.author_user_id));
    await prefetchKeys(scope.token, rows.filter(r => r.ct !== '').map(r => r.author_user_id));
    return rows.map(r => ({ seq: r.seq, author: map.get(r.author_user_id) ?? null, sealed: r }));
}

type SealedRow = Omit<EventRow, 'seq'>;

/** The session log's `open`: never throws, answers why a record was refused. */
export async function openRecord(scope: RecordScope, rec: SealedEvent, kind: RecordCtx['kind'] = 'event'): Promise<OpenResult> {
    const row = rec.sealed as SealedRow;
    if (notASessionId(scope.sessionId)) return { ok: false, reason: 'malformed' };
    if (!row || typeof row !== 'object' || typeof row.author_device_id !== 'string') return { ok: false, reason: 'malformed' };
    // Emptied when its author's account was deleted (contract §7.8): there is nothing to look up or check.
    if (row.ct === '') return { ok: false, reason: 'no_author' };
    let pub: string | null;
    try { pub = await devicePub(scope.token, row.author_user_id, row.author_device_id); } catch (e) {
        // "Not somebody you can look up" (they left) will not change by asking again; anything else might.
        const status = (e as { response?: { status?: number } })?.response?.status;
        return { ok: false, reason: status === 403 || status === 404 ? 'no_author' : 'no_key' };
    }
    if (!pub) return { ok: false, reason: 'no_author' };
    const ctx: RecordCtx = {
        channel_id: scope.channelId, epoch: row.epoch, install_id: scope.installId, session_id: scope.sessionId, kind,
        author_user_id: row.author_user_id, author_device_id: row.author_device_id, client_event_id: row.client_event_id,
    };
    try {
        const out = await scope.host.open(ctx, { nonce_b64: row.nonce, ciphertext_b64: row.ct, signature_b64: row.sig }, pub);
        // The author signed their own id and, for a snapshot, the number it goes up to (contract §7.3; older records say neither).
        if (out.h?.a !== undefined && rec.author !== null && out.h.a !== rec.author) return { ok: false, reason: 'host_facts' };
        if (kind === 'snapshot' && out.h?.n !== undefined && out.h.n !== rec.seq) return { ok: false, reason: 'host_facts' };
        // The key that verified belongs to row.author_user_id's device, so the signer IS the declared author (M5).
        return { ok: true, signer: rec.author ?? NOBODY, device: row.author_device_id, type: out.type, body: out.body, client_event_id: row.client_event_id };
    } catch (e) {
        const code = (e as { code?: string })?.code ?? '';
        return { ok: false, reason: code.includes('NO_KEY') ? 'no_key' : 'bad_signature' };
    }
}

/**
 * An app channel is keyed like a text channel, but opening an app stage does not pass through the channel-select path
 * that mints/fetches its key, so a member who opens an app without ever selecting its channel holds no epoch and
 * every append answered "offline". Dashboard registers its bootstrap here; it runs once, on demand, before giving up.
 */
let ensureKey: ((channelId: string) => Promise<void>) | null = null;
export function registerAppChannelKeyEnsurer(fn: ((channelId: string) => Promise<void>) | null): void { ensureKey = fn; }

/** Ask for this channel's key now (an app is waiting for a record it cannot read yet). Never throws. */
export async function askForAppKey(channelId: string): Promise<void> {
    try { await ensureKey?.(channelId); } catch { /* the next try asks again */ }
}

export async function latestEpoch(channelId: string): Promise<number> {
    const api = (globalThis as unknown as { electronAPI?: { getLatestChannelEpoch?: (c: string) => Promise<number | null> } }).electronAPI;
    let e = await api?.getLatestChannelEpoch?.(channelId);
    if (typeof e !== 'number' && ensureKey) {
        try { await ensureKey(channelId); } catch { /* fall through to the offline answer */ }
        e = await api?.getLatestChannelEpoch?.(channelId);
    }
    if (typeof e !== 'number') throw new MiniappError('MINIAPP_OFFLINE', 'this channel\'s key has not arrived yet');
    return e;
}

export async function sealHere(scope: RecordScope, kind: RecordCtx['kind'], type: string, body: unknown, clientEventId: string, upto?: number) {
    if (!identity) throw new MiniappError('MINIAPP_INTERNAL', 'not signed in');
    const ctx: RecordCtx = {
        channel_id: scope.channelId, epoch: await latestEpoch(scope.channelId), install_id: scope.installId, session_id: scope.sessionId,
        kind, author_user_id: identity.userId, author_device_id: identity.deviceId, client_event_id: clientEventId,
    };
    const h = { ...(scope.self ? { a: scope.self } : {}), ...(upto !== undefined ? { n: upto } : {}) };
    const sealed = await scope.host.seal(ctx, type, body, Object.keys(h).length ? h : undefined);
    return {
        author_device_id: identity.deviceId, client_event_id: clientEventId, epoch: ctx.epoch,
        nonce: sealed.nonce_b64, ct: sealed.ciphertext_b64, sig: sealed.signature_b64,
    };
}

/** Seal one event on this device and append it. Answers the server-assigned seq. */
export async function sealAndAppend(scope: RecordScope, type: string, body: unknown, clientEventId: string, rules?: string[]): Promise<number> {
    if (notASessionId(scope.sessionId)) throw new MiniappError('MINIAPP_BAD_REQUEST', 'not a session');
    const sealed = await sealHere(scope, 'event', type, body, clientEventId);
    // §41: beside the sealed record, not inside it: the server says which of these the author meets.
    const res = await miniappsApi.append(scope.token, scope.sessionId, { ...sealed, ...(rules?.length ? { rules } : {}) });
    return res.seq;
}

/** Seal the app's state up to `uptoSeq` and store it as the session's snapshot (contract §7.4). */
export async function sealSnapshot(scope: RecordScope, uptoSeq: number, state: unknown, clientEventId: string): Promise<void> {
    if (notASessionId(scope.sessionId)) throw new MiniappError('MINIAPP_BAD_REQUEST', 'not a session');
    await miniappsApi.putSnapshot(scope.token, scope.sessionId, { ...(await sealHere(scope, 'snapshot', 'snapshot', state, clientEventId, uptoSeq)), upto_seq: uptoSeq });
}

/**
 * Read the whole log after `after` (the API pages at 200): one record per number, in order. A number the server has nothing for becomes an
 * empty record, so the app is not left waiting for it. Numbers before the first record are only filled in when `after` says where the log goes
 * on (a log that simply starts later was cleared, see `state.load`).
 */
export async function readAll(scope: RecordScope, after: number): Promise<{ records: SealedEvent[]; head_seq: number }> {
    const got = new Map<number, SealedEvent>();
    let cursor = after;
    for (let i = 0; i < 100; i++) {
        const r = await miniappsApi.events(scope.token, scope.sessionId, cursor);
        for (const x of await rowsToRecords(scope, r.events)) if (Number.isSafeInteger(x.seq) && x.seq > after && !got.has(x.seq)) got.set(x.seq, x);
        const last = r.events.reduce((m, e) => Math.max(m, e.seq), cursor);
        if (last <= cursor || last >= r.head_seq) return { records: withoutHoles(got, after, Math.max(last, r.head_seq)), head_seq: Math.max(last, r.head_seq) };
        cursor = last;
    }
    throw new MiniappError('MINIAPP_TOO_LARGE', 'session log too long');
}

function withoutHoles(got: Map<number, SealedEvent>, after: number, head: number): SealedEvent[] {
    const from = after > 0 ? after + 1 : got.size ? Math.min(...got.keys()) : head + 1;
    if (head - from >= 20_000) throw new MiniappError('MINIAPP_TOO_LARGE', 'session log too long');
    const out: SealedEvent[] = [];
    for (let seq = from; seq <= head; seq++) out.push(got.get(seq) ?? { seq, author: null, sealed: null });
    return out;
}
