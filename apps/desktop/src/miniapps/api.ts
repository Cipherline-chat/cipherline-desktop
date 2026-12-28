/**
 * REST calls for in-chat apps (contract §11.2, all under /v1/miniapps). Thin, like `utils/apps/appsApi.ts`: each call
 * returns the parsed body or throws a `MiniappsApiError` with a stable code the UI turns into a calm sentence.
 *
 * Shapes are the API's as built in work package P2 (apps/api/src/miniapps, branch claude/apps-p2-api). The routes
 * answer 404 MINIAPPS_NOT_AVAILABLE while MINIAPPS_ACCESS keeps this account out.
 */
import axios from 'axios';
import { apiUrl } from '../utils/apiPath';
import { noteRelease, type AppIconAnswer, type AppIconFeed } from './appIcons';
import type { Miniapps } from '@cipherline/shared';
import type { ActionDecl, AppUserId, Capability, Layout, MiniappManifest, Platform } from './contract';
import { setAbilitiesOff } from './abilities/off';

export class MiniappsApiError extends Error {
    readonly code: string;
    readonly status: number | null;
    /** The API's own sentence for a refusal it explains (e.g. why a Not reviewed app can't be added), if any. */
    readonly detail: string | null;
    /** Why a website may not be listed (web slot, contract §9.7), as the API's word for it. */
    readonly why: string | null;
    constructor(code: string, status: number | null, detail: string | null = null, why: string | null = null) { super(code); this.code = code; this.status = status; this.detail = detail; this.why = why; }
}

/** Sent on `GET /servers/:id/channels` and `/unread`: without it the API leaves app channels (kind 'app') out for old clients. */
export const MINIAPPS_FEATURE_HEADERS = { 'X-CL-Features': 'miniapps1' } as const;

const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

/** What a list page waits for: axios has no time limit of its own, so one stuck request left "Loading apps…" for good. */
export const LIST_TIMEOUT_MS = 10_000;
const listRead = (token: string) => ({ ...auth(token), timeout: LIST_TIMEOUT_MS });

function wrap(e: unknown): MiniappsApiError {
    const r = (e as { response?: { status?: number; data?: { code?: unknown; cl_code?: unknown; message?: unknown; why?: unknown } } })?.response;
    const status = r?.status ?? null;
    const code = typeof r?.data?.cl_code === 'string' ? r.data.cl_code
        : typeof r?.data?.code === 'string' ? r.data.code
        : status === 429 ? 'RATE_LIMITED' : status === 404 ? 'MINIAPPS_NOT_AVAILABLE' : status === 403 ? 'FORBIDDEN'
        : status === 410 ? 'MINIAPP_DISABLED' : status ? 'ERROR' : 'OFFLINE';
    // A refused field comes as a list of sentences (the API's validation); the first one says what was wrong.
    const said = r?.data?.message;
    const msg = Array.isArray(said) ? said[0] : said;
    const why = r?.data?.why;
    return new MiniappsApiError(code, status, typeof msg === 'string' && msg.length <= 300 ? msg : null, typeof why === 'string' && /^[a-z_]{1,32}$/.test(why) ? why : null);
}

async function call<T>(p: Promise<{ data: T }>): Promise<T> {
    try { return (await p).data; } catch (e) { throw wrap(e); }
}


/** `GET /catalog`: an app this server may add. The manifest comes from its signed release (`release()`). */
export interface CatalogEntry {
    app_id: string;
    name: string;
    release_id: string;
    version: string;
    bundle_hash: string;
    platforms: Platform[];
    capabilities: Capability[];
    description: string;
    /** Store listing (apps-store plan 2.2, S2). Absent from an API that predates the store: the store fills defaults. */
    slug?: string;
    category?: string;
    featured?: boolean;
    featured_rank?: number | null;
    trust?: 'by_cipherline' | 'reviewed';
    developer_name?: string;
    age_rating?: '0+' | '13+' | '18+';
    kind?: 'on_device' | 'connected';
    shape?: 'text' | 'full' | 'panel';
    domains?: string[];
    server_count_band?: string;
    updated_at?: string | null;
    /** Average and count of visible store reviews; absent with no reviews, or an API without them. */
    rating?: { average: number; count: number } | null;
    /** Store pictures (public). Absent from an API without them. Checked by `toPicture` before use. */
    banner?: { url: string; sha256: string; width: number; height: number } | null;
    screenshots?: Array<{ url: string; sha256: string; width: number; height: number; caption: string }>;
}
/** A catalog entry with its manifest, as Server Settings shows it. */
export interface CatalogApp extends CatalogEntry { manifest: MiniappManifest }

/** Apps that update by themselves (contract §29). */
export type AppUpdateMode = 'follow' | 'always' | 'never';
export interface AppUpdateRow {
    install_id: string;
    mode: AppUpdateMode;
    origin: 'cipherline' | 'reviewed' | 'unreviewed';
    /** A version that waits; `covered` = it installs by itself where updates are automatic. */
    waiting: { version: string; covered: boolean; why: 'not_newer' | 'needs_newer_cipherline' | 'not_reviewed' | 'asks_for_more' | null } | null;
    /** The last version that arrived by itself. */
    last: {
        from: string; version: string; at: string;
        added: { capabilities: Capability[]; actions: Array<{ id: string; label: string; risky: boolean; default: 'everyone' | 'managers' | 'nobody' }>; domains: string[]; chat?: 'added' | 'removed'; platforms?: { added: Platform[]; removed: Platform[] } };
    } | null;
}
export interface AppUpdatesView { auto_update: boolean; waiting_count: number; apps: AppUpdateRow[] }

/** One install row (`GET /servers/:id/installs`, only installs whose channel the caller can see). */
export interface InstallRow {
    /** Over the server's app limit (boosts). `remove_at` = when the app and its data are removed, if it will be. */
    boost_locked?: { remove_at: string | null } | null;
    install_id: string;
    channel_id: string;
    app_id: string;
    release_id: string;
    pending_release_id: string | null;
    capabilities: Capability[];
    /** The installed version was taken back: the server no longer hands out its release. `name` and `actions` come only then. */
    withdrawn?: boolean;
    /** Cipherline turned the app off (kill switch). Listed only for people who manage apps, so they can remove it. */
    disabled?: boolean;
    name?: string;
    actions?: ActionDecl[];
    settings: Record<string, boolean | number | string>;
    storage_cap_bytes: number | null;
    stored_bytes: number;
    /** Managers only (§8.4): bytes set aside for uploads that were removed or never arrived. */
    held_bytes?: number;
    created_at: string;
    /** App permissions (2026-12-13): may the caller open / manage it. Absent from an older API (treat as unknown). */
    can_use?: boolean;
    can_manage?: boolean;
    /** Who stands behind the app (apps-store S5). Absent from an older API: a Cipherline app. */
    trust?: InstallTrust | null;
    /** Why the CALLER cannot open it (owner switch off, adults only, key changed); null = they can. */
    blocked?: { code: string; message: string } | null;
}

/** The trust part of an install (apps-store S5): what the member is told and what the host verifies with. */
export interface InstallTrust {
    tier: 'cipherline' | 'reviewed' | 'unreviewed';
    developer_name: string | null;
    /** The developer key the HOST verifies this install's releases with (null = the Cipherline keys). */
    developer_key: string | null;
    /** "7F3A 91D0 … C21E" (from the API, so every client shows the same digits). */
    key_fingerprint: string | null;
    kind: 'on_device' | 'connected';
    /** The https hosts a connected app may reach, as the server's admin approved them. */
    approved_domains: string[];
    /** "Members under 18 can open this" (owner switch, unreviewed apps). */
    minors_can_open: boolean;
    age_rating?: string;
    /** `me` only, for the first-open warning (adults confirm once per app, everyone else per version). UX only. */
    viewer_adult?: boolean;
}

/** `GET /servers/:id/links/:token`: what an install link would add here, before an admin adds it (render 04). */
export interface LinkPreview {
    app_id: string; name: string; developer_name: string; key_fingerprint: string;
    release_id: string; version: string; description: string;
    kind: 'on_device' | 'connected'; domains: string[]; age_rating: string;
    capabilities: Capability[]; platforms: Platform[];
    tier: 'unreviewed'; can_add: boolean; refusal: string | null;
}

/** One target's row in an app's permissions (`GET|PUT /installs/:id/access`). Bits: 1 = Use, 2 = Manage. */
export interface AppAccessRow {
    target_kind: 'role' | 'member';
    target_id: string;
    allow_bits: number;
    deny_bits: number;
    allow_actions: string[];
    deny_actions: string[];
}
export interface AppAccessView {
    actions: ActionDecl[];
    overrides: AppAccessRow[];
    /** What the caller holds in this app (the editor locks the rest, like the server does). */
    me: { use: boolean; manage: boolean; actions: string[] };
}

/** An install with its manifest, grants and any waiting release, as Server Settings → Apps shows it. */
export interface InstallInfo extends InstallRow {
    version: string;
    manifest: MiniappManifest;
    /** action id → role ids (contract §5.2). */
    grants: Record<string, string[]>;
    /** A newer release that asks for more, waiting for an admin (contract §12). */
    pending: { release_id: string; version: string; added_capabilities: Capability[]; added_risky_actions: string[] } | null;
}

/** The server refused because the maker took this version back (the app itself is not turned off). */
export const isWithdrawn = (e: unknown): boolean => (e as { why?: unknown } | null)?.why === 'version_withdrawn';

/** A release, or null when it is gone for good (410). Anything else still fails: it may work on the next try. */
export function releaseUnlessGone(p: Promise<ReleaseRecord>): Promise<ReleaseRecord | null> {
    return p.catch((e: unknown) => {
        if (e instanceof MiniappsApiError && e.status === 410) return null;
        throw e;
    });
}

/** What stands in for a taken-back version's manifest, so a waiting one still lists everything new before an admin says
 *  yes: the nearest manifest we can still read, holding only the abilities and actions this install holds. */
export function withdrawnManifest(row: Pick<InstallRow, 'app_id' | 'name' | 'capabilities' | 'actions'>, near: MiniappManifest | null | undefined): MiniappManifest {
    const base = near ?? ({ description: '', platforms: ['desktop'], kind: 'on_device' } as unknown as MiniappManifest);
    return { ...base, name: near?.name ?? row.name ?? row.app_id, capabilities: row.capabilities ?? [], actions: row.actions ?? [] };
}

/** The catalog with each app's manifest (Discover → Apps). Releases are fetched once each. */
export async function loadServerAppsCatalog(token: string): Promise<CatalogApp[]> {
    const c = await miniappsApi.catalog(token);
    const apps = await Promise.all(c.apps.map(async a => {
        const r = await releaseUnlessGone(miniappsApi.release(token, a.release_id));
        return r ? { ...a, manifest: r.manifest } : null;
    }));
    return apps.filter((a): a is Awaited<CatalogApp> => !!a);
}

/** Catalog + installs with their manifests, grants and waiting releases, for Server Settings → Apps. */
export async function loadServerApps(token: string, serverId: string): Promise<{ catalog: CatalogApp[]; installs: InstallInfo[] }> {
    // One quiet second try when a request got no answer at all (a connection that died under it).
    try { return await readServerApps(token, serverId); }
    catch (e) {
        if (!(e instanceof MiniappsApiError) || e.code !== 'OFFLINE') throw e;
        return readServerApps(token, serverId);
    }
}

async function readServerApps(token: string, serverId: string): Promise<{ catalog: CatalogApp[]; installs: InstallInfo[] }> {
    const [c, i] = await Promise.all([miniappsApi.catalog(token), miniappsApi.installs(token, serverId)]);
    const releases = new Map<string, Promise<ReleaseRecord | null>>();
    const rel = (id: string) => { let r = releases.get(id); if (!r) { r = releaseUnlessGone(miniappsApi.release(token, id)); releases.set(id, r); } return r; };
    // One version taken back must never take the whole page with it.
    const catalog = (await Promise.all(c.apps.map(async a => {
        const r = await rel(a.release_id);
        return r ? { ...a, manifest: r.manifest } : null;
    }))).filter((a): a is CatalogApp => !!a);
    const installs = await Promise.all(i.installs.map(async (row): Promise<InstallInfo> => {
        const [r, g, pend] = await Promise.all([
            rel(row.release_id),
            miniappsApi.grants(token, row.install_id).catch(() => ({ grants: {} as Record<string, string[]> })),
            row.pending_release_id ? rel(row.pending_release_id) : Promise.resolve(null),
        ]);
        const manifest = r ? r.manifest : withdrawnManifest(row, pend?.manifest ?? catalog.find(a => a.app_id === row.app_id)?.manifest);
        let pending: InstallInfo['pending'] = null;
        if (pend) {
            const had = new Set(manifest.capabilities);
            const hadRisky = new Set(manifest.actions.filter(a => a.risky).map(a => a.id));
            pending = {
                release_id: pend.release_id, version: pend.version,
                added_capabilities: pend.manifest.capabilities.filter(x => !had.has(x)),
                added_risky_actions: pend.manifest.actions.filter(a => a.risky && !hadRisky.has(a.id)).map(a => a.id),
            };
        }
        return { ...row, version: r?.version ?? '', manifest, grants: g.grants, pending, ...(r ? {} : { withdrawn: true }) };
    }));
    return { catalog, installs };
}

/** `GET /installs/:id/me`: everything a member needs to open the app (any member who can view the app channel). */
export interface InstallMe {
    install_id: string;
    app_id: string;
    release_id: string;
    pending_release_id: string | null;
    channel_id: string;
    capabilities: Capability[];
    settings: Record<string, boolean | number | string>;
    actions: string[];
    can_manage: boolean;
    app_user_id: AppUserId;
    storage: { stored_bytes: number; cap_bytes: number | null };
    /** The admin's default layout, once the API stores one (design render "Admins pick the default"); absent in v1. */
    layout_default?: Layout | null;
    /** Apps-store S5; absent from an older API (a Cipherline app). */
    trust?: InstallTrust | null;
    /** Contract §19: the server can keep rooms (its SQL is applied). Absent from an older API. */
    rooms?: boolean;
    /** §31: abilities Cipherline has switched off. Absent from an older API. */
    abilities_off?: string[];
    /** §31.6: abilities this member may not use in this app (under 18 or unknown age, in an app that is not reviewed). */
    abilities_blocked?: string[];
    /** §35: abilities this server has no configuration for (also in `abilities_blocked`). Absent from an older API. */
    abilities_unconfigured?: string[];
    /** §19.5: the server can be told a room is for a game played over days. */
    rooms_keep?: boolean;
    /** §22: the server takes `faces.set`. */
    faces?: boolean;
}

/** `GET /installs/:id/account/:provider` (§36). `needs`: what a yes would give now (1 = the app, 2 = its helper). */
export interface AccountView { state: 'allowed' | 'not_allowed' | 'not_linked' | 'unavailable'; needs: number; words?: number; hidden?: boolean; id?: string }
/** `GET /member-yes`: what this account allowed that follows it to every device (§31.5). */
export interface ServerYes { install_id: string; what: string; words: number; hidden: boolean; gives?: number; granted_at?: string; app_id: string; server_id: string; app_name: string; server_name: string | null }

/** `GET /releases/:release_id` (contract §3.2), as far as the renderer reads it. */
export interface ReleaseRecord {
    release_id: string; app_id: string; version: string; bundle_hash: string; manifest: MiniappManifest;
    /** Set when the app's maker serves its files (hosting.md section 1); absent or null when Cipherline does. */
    host_url?: string | null;
}

/** A session row (`GET /installs/:id/sessions`). Ids are MEMBER ids here; the frame only ever gets AppUserIds. */
export interface SessionRow {
    session_id: string;
    install_id: string;
    mode: 'shared' | 'private';
    created_by: string;
    spectators: boolean;
    head_seq: number;
    players: string[];
    created_at?: string;
}

/** One sealed event row (`GET /sessions/:sid/events`, the `miniapp:event` push's `sealed`). */
export interface EventRow {
    seq: number;
    author_user_id: string;
    author_device_id: string;
    client_event_id: string;
    epoch: number;
    nonce: string;
    ct: string;
    sig: string;
}

/** One shelf file (`GET /installs/:id/files`): the server knows only class, sealed size and who uploaded it. */
export interface ShelfRow {
    file_id: string;
    uploader_user_id: string;
    /** `any` (§32) is stored as it is, without converting. */
    class: 'audio' | 'image' | 'any';
    bytes: number;
    created_at: string;
    meta: { author_user_id: string; author_device_id: string; epoch: number; nonce: string; ct: string; sig: string };
}

/** A sealed record as the API stores it beside something else (a room's card, contract §19.1): an event row without a number. */
export type SealedRow = Omit<EventRow, 'seq'>;

/** One room as the API answers it (contract §19.2). Ids are MEMBER ids; `code` only for people in the room. */
export interface RoomRow {
    session_id: string;
    install_id: string;
    created_by: string;
    /** Who runs it now: the opener, later the longest-standing member. */
    owner?: string;
    join: 'open' | 'invite';
    max_members: number;
    members: number;
    here: number;
    faces: string[];
    me: 'owner' | 'member' | 'none';
    can_manage: boolean;
    code: string | null;
    card: SealedRow | null;
    created_at: string;
    active_at: string;
}
/** A room that is over, as `GET rooms/:sid` answers it to whoever could have seen it. */
export interface RoomOver { session_id: string; install_id: string; ended: true }
export type RoomAnswer = RoomRow | RoomOver;
/** `GET /me/rooms` (contract §19.2): one of my open rooms, on whatever server it is. */
export interface MyRoom {
    server_id: string; channel_id: string; install_id: string; app_id: string; app_user_id: AppUserId; session_id: string;
    me: 'owner' | 'member'; can_manage: boolean; members: number; card: SealedRow | null;
}
export const roomOver = (r: RoomAnswer): r is RoomOver => (r as RoomOver).ended === true;

/** `GET /installs/:id/members` (contract §11.2, §20.3). `name` and `avatar_url` are absent from an older API. */
export interface InstallMember { user_id: string; app_user_id: AppUserId; name?: string | null; avatar_url?: string | null }

/** `POST /sessions/:sid/events` body. */
export interface SealedBody { author_device_id: string; client_event_id: string; epoch: number; nonce: string; ct: string; sig: string; /** §41, appends only. */ rules?: string[] }

/** `GET /miniapps/me` (the miniapps-owned probe; independent of the bot platform and BOTS_ENABLED). */
export interface MiniappsMe { enabled: boolean; can_install?: boolean }

/** One member's effective actions in an install, as `GET /installs/:id/grants` answers it for member-level reads. */
export interface MemberGrantRow { user_id: string; actions: string[] }

/** One app notification as `GET /notices` answers it (contract §17.1): sealed; the server knows who, where and when. */
export interface NoticeRow {
    notice_id: string; install_id: string; server_id: string; channel_id: string; app_id: string; app_name: string; direct: boolean;
    author_user_id: string; author_app_user_id: string; author_name: string; author_device_id: string;
    client_id: string; epoch: number; nonce: string; ct: string; sig: string; created_at: string;
}
export interface NoticeSend {
    author_device_id: string; client_id: string; epoch: number; nonce: string; ct: string; sig: string; to: AppUserId[]; direct?: boolean;
    /** The form it is about (§25.8). */
    box?: string;
}
export type NotifyLevel = 'all' | 'direct' | 'none';
import type { AppMark } from './marks/store';

/** One rule as the API lists it (contract §41). */
export interface RuleRow { id: string; roles: number; people: number; mine: boolean; role_ids?: string[]; user_ids?: string[] }

export const miniappsApi = {
    /** Rules per item (contract §41). Which roles and members a rule holds comes back only to somebody who may change it. */
    rules: (token: string, installId: string) =>
        call<{ rules: RuleRow[] }>(axios.get(apiUrl`/miniapps/installs/${installId}/rules`, auth(token))),
    createRule: (token: string, installId: string, body: { role_ids: string[]; user_ids: string[] }) =>
        call<RuleRow>(axios.post(apiUrl`/miniapps/installs/${installId}/rules`, body, auth(token))),
    updateRule: (token: string, installId: string, ruleId: string, body: { role_ids: string[]; user_ids: string[] }) =>
        call<RuleRow>(axios.put(apiUrl`/miniapps/installs/${installId}/rules/${ruleId}`, body, auth(token))),
    removeRule: (token: string, installId: string, ruleId: string) =>
        call<unknown>(axios.delete(apiUrl`/miniapps/installs/${installId}/rules/${ruleId}`, auth(token))),
    /** The channel read cursor, for an app that was on screen when a notice about it came (contract §25.4). */
    readChannel: (token: string, channelId: string, deviceId: string | null) =>
        call<unknown>(axios.post(apiUrl`/channels/${channelId}/read`, {}, { headers: { ...auth(token).headers, ...(deviceId ? { 'x-device-id': deviceId } : {}) } })),
    /** §25: the app said something new came in. */
    postNews: (token: string, installId: string, clientId: string, to?: string[], box?: string) =>
        call<Record<string, never>>(axios.post(apiUrl`/miniapps/installs/${installId}/news`, { client_id: clientId, ...(to ? { to } : {}), ...(box ? { box } : {}) }, auth(token))),
    /** §25: every app of mine with something I have not looked at. */
    marks: (token: string) => call<{ marks: AppMark[] }>(axios.get(apiUrl`/miniapps/marks`, auth(token))),
    sendNotice: (token: string, installId: string, body: NoticeSend) =>
        call<Record<string, never>>(axios.post(apiUrl`/miniapps/installs/${installId}/notices`, body, auth(token))),
    notices: (token: string) => call<{ notices: NoticeRow[] }>(axios.get(apiUrl`/miniapps/notices`, auth(token))),
    noticesSeen: (token: string, ids: string[]) => call<{ seen: number }>(axios.post(apiUrl`/miniapps/notices/seen`, { ids }, auth(token))),
    notifyPrefs: (token: string) => call<{ prefs: Array<{ install_id: string; level: NotifyLevel }> }>(axios.get(apiUrl`/miniapps/notify-prefs`, auth(token))),
    setNotifyPref: (token: string, installId: string, level: NotifyLevel) =>
        call<{ level: NotifyLevel }>(axios.put(apiUrl`/miniapps/installs/${installId}/notify-pref`, { level }, auth(token))),
    /** The caller's own "email me" choice for an app (contract §17.3). No address crosses either way. */
    emailStatus: (token: string, installId: string, box?: string) =>
        call<{ available: boolean; on: boolean; confirmed: boolean; why_not?: 'cipherline_off' | 'no_permission' | 'server' | 'no_automation' }>(axios.get(apiUrl`/miniapps/installs/${installId}/email`, box ? { ...auth(token), params: { box } } : auth(token))),
    setEmail: (token: string, installId: string, on: boolean) =>
        call<{ on: boolean; confirmed: boolean }>(axios.put(apiUrl`/miniapps/installs/${installId}/email`, { on }, auth(token))),
    /** The account's access to in-chat apps. 404 means the account is outside MINIAPPS_ACCESS (or an older API: see `probeMiniapps`). */
    probe: (token: string) => call<MiniappsMe>(axios.get(apiUrl`/miniapps/me`, auth(token))),
    /** Every member's effective actions (contract §5.2). The role table of the same path is `grants` above; an API that
     *  answers an array of { user_id, actions } serves this, anything else is "not served yet". `users` (≤ 100) asks for
     *  exactly those members, which a large server needs once the full table says `truncated` (§20.4). */
    memberGrants: async (token: string, installId: string, users?: string[]): Promise<{ grants: MemberGrantRow[]; truncated: boolean } | null> => {
        const r = await call<{ grants?: unknown; truncated?: unknown }>(axios.get(apiUrl`/miniapps/installs/${installId}/member-grants`,
            users ? { ...auth(token), params: { users: users.join(',') } } : auth(token)));
        if (!Array.isArray(r.grants)) return null;
        const out: MemberGrantRow[] = [];
        for (const g of r.grants as Array<{ user_id?: unknown; actions?: unknown }>) {
            if (typeof g?.user_id === 'string' && Array.isArray(g.actions)) out.push({ user_id: g.user_id, actions: g.actions.filter((a): a is string => typeof a === 'string') });
        }
        return { grants: out, truncated: r.truncated === true };
    },
    catalog: (token: string) => call<{ apps: CatalogEntry[] }>(axios.get(apiUrl`/miniapps/catalog`, listRead(token))),
    release: (token: string, releaseId: string) => call<ReleaseRecord>(axios.get(apiUrl`/miniapps/releases/${releaseId}`, listRead(token))).then(r => {
        // The app's tile is its own icon, out of this release.
        void noteRelease(r, async (hash, path) => new Uint8Array(await call<ArrayBuffer>(axios.get(apiUrl`/miniapps/bundles/${hash}/` + path.split('/').map(encodeURIComponent).join('/'), { ...auth(token), responseType: 'arraybuffer' }))));
        return r;
    }),
    /** The maker's picture from the developer portal. Absent from an older API (404). */
    appIcon: (token: string, appId: string) => call<AppIconAnswer>(axios.get(apiUrl`/miniapps/apps/${appId}/icon`, listRead(token))),
    installs: (token: string, serverId: string) =>
        call<{ installs: InstallRow[] }>(axios.get(apiUrl`/miniapps/servers/${serverId}/installs`, listRead(token))),
    install: (token: string, serverId: string, body: { app_id: string; capabilities: Capability[]; settings?: Record<string, boolean | number | string> }) =>
        call<{ install_id: string; channel_id: string; app_id: string; release_id: string }>(axios.post(apiUrl`/miniapps/servers/${serverId}/installs`, body, auth(token))),
    update: (token: string, installId: string, body: {
        settings?: Record<string, boolean | number | string>;
        approve_release_id?: string;
        /** A connected app's update that reaches new websites: the exact new list, echoed (S5). */
        approve_domains?: string[];
        storage_cap_mb?: number | null;
        /** Owner only, Not reviewed apps only. */
        minors_can_open?: boolean;
    }) => call<{ ok: true }>(axios.patch(apiUrl`/miniapps/installs/${installId}`, body, auth(token))),
    /** The owner switch "Apps Cipherline hasn't reviewed" (S5). Anyone who manages apps may read it; only the owner sets it. */
    appsPolicy: (token: string, serverId: string) =>
        call<{ allow_unreviewed: boolean; is_owner: boolean }>(axios.get(apiUrl`/miniapps/servers/${serverId}/apps-policy`, auth(token))),
    setAppsPolicy: (token: string, serverId: string, allow: boolean) =>
        call<{ allow_unreviewed: boolean; is_owner: boolean }>(axios.put(apiUrl`/miniapps/servers/${serverId}/apps-policy`, { allow_unreviewed: allow }, auth(token))),
    /** "Update apps automatically" (contract §29). Manage Apps; 404 / MIGRATION_PENDING = not there yet. */
    appsUpdates: (token: string, serverId: string) =>
        call<AppUpdatesView>(axios.get(apiUrl`/miniapps/servers/${serverId}/apps-updates`, auth(token))),
    setAppsUpdates: (token: string, serverId: string, on: boolean) =>
        call<AppUpdatesView & { updated: number }>(axios.put(apiUrl`/miniapps/servers/${serverId}/apps-updates`, { auto_update: on }, auth(token))),
    setUpdateMode: (token: string, installId: string, mode: AppUpdateMode) =>
        call<{ mode: AppUpdateMode; updated: boolean }>(axios.put(apiUrl`/miniapps/installs/${installId}/auto-update`, { mode }, auth(token))),
    previewLink: (token: string, serverId: string, linkToken: string) =>
        call<LinkPreview>(axios.get(apiUrl`/miniapps/servers/${serverId}/links/${linkToken}`, auth(token))),
    /** `understood` = the "I understand" box; `domains` = a connected app's list, echoed exactly. */
    installFromLink: (token: string, serverId: string, linkToken: string, body: { capabilities: Capability[]; domains?: string[]; understood: true }) =>
        call<{ install_id: string; channel_id: string; app_id: string; release_id: string }>(axios.post(apiUrl`/miniapps/servers/${serverId}/links/${linkToken}/install`, body, auth(token))),
    grants: (token: string, installId: string) =>
        call<{ grants: Record<string, string[]> }>(axios.get(apiUrl`/miniapps/installs/${installId}/grants`, listRead(token))),
    /** App settings → Permissions (manage this app). */
    access: (token: string, installId: string) =>
        call<AppAccessView>(axios.get(apiUrl`/miniapps/installs/${installId}/access`, auth(token))),
    setAccess: (token: string, installId: string, row: AppAccessRow) =>
        call<{ ok: true }>(axios.put(apiUrl`/miniapps/installs/${installId}/access`, row, auth(token))),
    setGrants: (token: string, installId: string, grants: Record<string, string[]>) =>
        call<{ ok: true }>(axios.put(apiUrl`/miniapps/installs/${installId}/grants`, { grants }, auth(token))),
    uninstall: (token: string, installId: string) => call<unknown>(axios.delete(apiUrl`/miniapps/installs/${installId}`, auth(token))),
    /** Empties the app (events, snapshots, private sessions, files) and keeps the install, its channel, settings and grants. */
    freeUploads: (token: string, installId: string) => call<{ ok: true }>(axios.delete(apiUrl`/miniapps/installs/${installId}/upload-holds`, auth(token))),
    clearData: (token: string, installId: string) => call<{ ok: true }>(axios.delete(apiUrl`/miniapps/installs/${installId}/data`, auth(token))),
    // Also how this device hears which abilities are switched off (§31).
    me: (token: string, installId: string) => call<InstallMe>(axios.get(apiUrl`/miniapps/installs/${installId}/me`, auth(token)))
        .then((me) => { setAbilitiesOff(me?.abilities_off); return me; }),
    // ── §35 identity pass, §36 linked accounts ──
    identityToken: (token: string, installId: string, forHost: string) =>
        call<{ jwt: string; expires_ms: number }>(axios.post(apiUrl`/miniapps/installs/${installId}/identity`, { for: forHost }, auth(token))),
    accountStatus: (token: string, installId: string, provider: Miniapps.AccountProvider) =>
        call<AccountView>(axios.get(apiUrl`/miniapps/installs/${installId}/account/${provider}`, auth(token))),
    /** The member's own yeses (§31.5), with where each was given. */
    memberYes: (token: string) => call<{ grants: ServerYes[] }>(axios.get(apiUrl`/miniapps/member-yes`, auth(token))),
    giveMemberYes: (token: string, installId: string, what: string, body: { words: number; hidden: boolean; gives: number }) =>
        call<unknown>(axios.put(apiUrl`/miniapps/installs/${installId}/member-yes/${what}`, body, auth(token))),
    hideMemberYes: (token: string, installId: string, what: string, hidden: boolean) =>
        call<unknown>(axios.patch(apiUrl`/miniapps/installs/${installId}/member-yes/${what}`, { hidden }, auth(token))),
    withdrawMemberYes: (token: string, installId: string, what: string) =>
        call<unknown>(axios.delete(apiUrl`/miniapps/installs/${installId}/member-yes/${what}`, auth(token))),
    /** §39: which of these people said yes themselves (and can still open the app). Only for a member who said yes. */
    proximityAgreed: (token: string, installId: string, userIds: string[], words: number, roomId: string) =>
        call<{ user_ids: string[] }>(axios.post(apiUrl`/miniapps/installs/${installId}/proximity/agreed`, { user_ids: userIds, words, room_id: roomId }, auth(token))),
    /** Accepts member ids and/or AppUserIds (≤ 100), answers both sides for people who can view the app channel. */
    members: (token: string, installId: string, ids: string[]) =>
        call<{ members: InstallMember[] }>(axios.get(apiUrl`/miniapps/installs/${installId}/members`, { ...auth(token), params: { ids: ids.join(',') } })),
    sessions: (token: string, installId: string) =>
        call<{ sessions: SessionRow[] }>(axios.get(apiUrl`/miniapps/installs/${installId}/sessions`, auth(token))),
    /** Players are MEMBER ids (the host maps the app's AppUserIds first). */
    createSession: (token: string, installId: string, body: { players: string[]; spectators?: boolean }) =>
        call<SessionRow>(axios.post(apiUrl`/miniapps/installs/${installId}/sessions`, body, auth(token))),
    leaveSession: (token: string, sessionId: string) => call<unknown>(axios.post(apiUrl`/miniapps/sessions/${sessionId}/leave`, {}, auth(token))),
    // ── rooms (contract §19.2) ──
    rooms: (token: string, installId: string, q: { before?: string; limit?: number; mine?: boolean } = {}) =>
        call<{ rooms: RoomRow[]; next: string | null }>(axios.get(apiUrl`/miniapps/installs/${installId}/rooms`,
            { ...auth(token), params: { ...(q.before ? { before: q.before } : {}), ...(q.limit ? { limit: q.limit } : {}), ...(q.mine ? { mine: 1 } : {}) } })),
    /** My open rooms on every server. An API from before the route answers 404. */
    myRooms: (token: string, timeout?: number) => call<{ rooms: MyRoom[] }>(axios.get(apiUrl`/miniapps/me/rooms`, { ...auth(token), ...(timeout ? { timeout } : {}) })),
    /** `session_id` is made here (the card is sealed for that session before the room exists). */
    createRoom: (token: string, installId: string, body: { session_id: string; join: 'open' | 'invite'; max_members?: number; card: SealedBody; keep?: boolean }) =>
        call<RoomRow>(axios.post(apiUrl`/miniapps/installs/${installId}/rooms`, body, auth(token))),
    room: (token: string, sessionId: string, code?: string) =>
        // An invite's code is a secret: in the body, never in a URL.
        call<RoomAnswer>(code ? axios.post(apiUrl`/miniapps/rooms/${sessionId}/lookup`, { code }, auth(token)) : axios.get(apiUrl`/miniapps/rooms/${sessionId}`, auth(token))),
    roomMembers: (token: string, sessionId: string, before?: string) =>
        call<{ user_ids: string[]; next: string | null }>(axios.get(apiUrl`/miniapps/rooms/${sessionId}/members`, before ? { ...auth(token), params: { before } } : auth(token))),
    joinRoom: (token: string, sessionId: string, code?: string) =>
        call<RoomRow>(axios.post(apiUrl`/miniapps/rooms/${sessionId}/join`, code ? { code } : {}, auth(token))),
    updateRoom: (token: string, sessionId: string, body: { join?: 'open' | 'invite'; max_members?: number; new_code?: true; card?: SealedBody; keep?: boolean }) =>
        call<RoomRow>(axios.patch(apiUrl`/miniapps/rooms/${sessionId}`, body, auth(token))),
    leaveRoom: (token: string, sessionId: string) => call<unknown>(axios.post(apiUrl`/miniapps/rooms/${sessionId}/leave`, {}, auth(token))),
    endRoom: (token: string, sessionId: string) => call<unknown>(axios.post(apiUrl`/miniapps/rooms/${sessionId}/end`, {}, auth(token))),
    kickFromRoom: (token: string, sessionId: string, userId: string) =>
        call<unknown>(axios.post(apiUrl`/miniapps/rooms/${sessionId}/kick`, { user_id: userId }, auth(token))),
    events: (token: string, sessionId: string, after: number) =>
        call<{ events: EventRow[]; head_seq: number }>(axios.get(apiUrl`/miniapps/sessions/${sessionId}/events`, { ...auth(token), params: { after } })),
    append: (token: string, sessionId: string, body: SealedBody) =>
        call<{ seq: number; duplicate?: boolean }>(axios.post(apiUrl`/miniapps/sessions/${sessionId}/events`, body, auth(token))),
    fileSlot: (token: string, installId: string, body: { class: 'audio' | 'image' | 'any'; bytes: number }) =>
        call<{ file_id: string; upload_url: string; expires_in: number }>(axios.post(apiUrl`/miniapps/installs/${installId}/files`, body, auth(token))),
    fileMeta: (token: string, installId: string, fileId: string, body: Omit<SealedBody, 'client_event_id'>) =>
        call<{ ok: true }>(axios.put(apiUrl`/miniapps/installs/${installId}/files/${fileId}/meta`, body, auth(token))),
    files: (token: string, installId: string) =>
        call<{ files: ShelfRow[] }>(axios.get(apiUrl`/miniapps/installs/${installId}/files`, auth(token))),
    fileBlob: (token: string, installId: string, fileId: string) =>
        call<{ url: string; expires_in: number; bytes: number }>(axios.get(apiUrl`/miniapps/installs/${installId}/files/${fileId}/blob`, auth(token))),
    deleteFile: (token: string, installId: string, fileId: string) =>
        call<{ ok: true }>(axios.delete(apiUrl`/miniapps/installs/${installId}/files/${fileId}`, auth(token))),
    // ── web slot (contract §9.7) ──
    webSites: (token: string, installId: string) => call<{ sites: Miniapps.WebSite[]; may_edit: boolean; on: 'off' | 'desktop' | 'all' }>(axios.get(apiUrl`/miniapps/installs/${installId}/web/sites`, auth(token))),
    addWebSite: (token: string, installId: string, body: Miniapps.WebSiteRule) => call<Miniapps.WebSite>(axios.post(apiUrl`/miniapps/installs/${installId}/web/sites`, body, auth(token))),
    removeWebSite: (token: string, installId: string, host: string) => call<unknown>(axios.delete(apiUrl`/miniapps/installs/${installId}/web/sites/${host}`, auth(token))),
    /** Tells Cipherline a listed website should not be there. The name and the reason; the API keeps no sender. */
    /** Report the app itself: the body of a file report, `report_type` one of the usual report types (REPORT_CATEGORIES). */
    reportApp: (token: string, installId: string, reportType: string, description?: string) => call<unknown>(axios.post(apiUrl`/miniapps/installs/${installId}/report`, { report_type: reportType, ...(description ? { description } : {}) }, auth(token))),
    reportWebSite: (token: string, installId: string, host: string, reason: string) => call<unknown>(axios.post(apiUrl`/miniapps/installs/${installId}/web/report`, { host, reason }, auth(token))),
    snapshot: (token: string, sessionId: string) =>
        call<{ head_seq: number; snapshot: (Omit<EventRow, 'seq'> & { upto_seq: number }) | null }>(axios.get(apiUrl`/miniapps/sessions/${sessionId}/snapshot`, auth(token))),
    putSnapshot: (token: string, sessionId: string, body: SealedBody & { upto_seq: number }) =>
        call<{ ok: true }>(axios.post(apiUrl`/miniapps/sessions/${sessionId}/snapshots`, body, auth(token))),
};

/** The platforms an app channel row says the app runs on (contract §10). Absent = desktop only (v1 built-ins). */
export function channelPlatforms(raw: unknown): Platform[] {
    if (!Array.isArray(raw)) return ['desktop'];
    const out = raw.filter((p): p is Platform => p === 'desktop' || p === 'phone');
    return out.length ? out : ['desktop'];
}

export const appIconFeed = (token: string): AppIconFeed => ({
    icon: appId => miniappsApi.appIcon(token, appId),
    release: releaseId => miniappsApi.release(token, releaseId),
});
