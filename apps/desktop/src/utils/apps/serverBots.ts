/**
 * Bot status line + bio (contract 9.5.f, branch claude/bot-parity-status): which members of a server are bots, with
 * the profile bits the member list draws (name, icon, verified, status line, bio).
 *
 * Source: the server app list `GET /v1/servers/:sid/apps` (every member may read it; it carries `description` and
 * `cl_status` since 9.5.f). How a status change reaches members (deliberately cheap, no new WS fan-out):
 *   - this list is re-read when a server's member list is shown and the copy is older than 45 seconds (it also says
 *     whether each bot is online),
 *   - immediately on `server:app_installed` / `server:app_removed` (AppsHost calls invalidateServerBots),
 *   - a bot's profile card re-reads its public profile when opened if its copy is older than 3 minutes.
 * So a new status shows within about a minute, at once on profile open. A bot changes its status at most 10 times a minute
 * (bucket botProfile), and members never poll in the background: reads happen only while the list is on screen.
 *
 * Everything here is public developer text; it is rendered as plain text, never markup.
 */
import { Bots } from '@cipherline/shared';
import { appsApi } from './appsApi';
import { appsSession, appsUsable } from './appsClient';
import { parseAppImage, type AppImage } from './appImages';

export interface ServerBot {
    appId: string;
    botUserId: string;
    name: string;
    verified: boolean;
    icon: AppImage | null;
    status: Bots.BotStatus | null;
    bio: string;
    quarantined: boolean;
    /** False = the bot's program is not connected. An older server says nothing, which reads as online. */
    online: boolean;
    /** Cipherline runs this bot (docs/plans/apps/hosting.md §4): what is sent to it can be read there. */
    hosted: boolean;
}

/** Short, so a bot that goes offline (or comes back) shows within about a minute. */
export const SERVER_BOTS_TTL_MS = 45_000;

interface Entry { at: number; bots: Map<string, ServerBot>; loading: Promise<void> | null }
const cache = new Map<string, Entry>();
let version = 0;
const listeners = new Set<() => void>();
const bump = () => { version++; for (const l of listeners) l(); };

export const subscribeServerBots = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const serverBotsVersion = (): number => version;

/** True only for an explicit `hosted_by_cipherline: true`, on a list row or on its `application`. */
export function isHostedByCipherline(row: unknown): boolean {
    const o = row as { hosted_by_cipherline?: unknown; application?: { hosted_by_cipherline?: unknown } | null } | null | undefined;
    return o?.hosted_by_cipherline === true || o?.application?.hosted_by_cipherline === true;
}

/** Parses the server app list additively: malformed rows are skipped, unknown fields ignored. Keyed by bot user id. */
export function parseServerBots(raw: unknown): Map<string, ServerBot> {
    const out = new Map<string, ServerBot>();
    if (!Array.isArray(raw)) return out;
    for (const r of raw) {
        if (!r || typeof r !== 'object') continue;
        const o = r as Record<string, unknown>;
        if (typeof o.application_id !== 'string' || typeof o.bot_user_id !== 'string' || !o.bot_user_id) continue;
        out.set(o.bot_user_id.toLowerCase(), {
            appId: o.application_id,
            botUserId: o.bot_user_id.toLowerCase(),
            name: typeof o.name === 'string' ? o.name : '',
            verified: o.verified === true,
            icon: parseAppImage(o.icon),
            status: Bots.parseBotStatus(o.cl_status),
            bio: typeof o.description === 'string' ? Bots.cleanBotProfileText(o.description, 'block').slice(0, Bots.BOT_BIO_MAX) : '',
            quarantined: o.quarantined === true,
            online: o.online !== false,
            hosted: isHostedByCipherline(o),
        });
    }
    return out;
}

async function load(serverId: string): Promise<void> {
    const token = appsSession()?.token;
    if (!token) return;
    try {
        const bots = parseServerBots(await appsApi.serverApps(token, serverId));
        cache.set(serverId, { at: Date.now(), bots, loading: null });
    } catch {
        // Keep what we had (or an empty list) and try again after the TTL; the member list just shows no bot extras.
        const prev = cache.get(serverId);
        cache.set(serverId, { at: Date.now(), bots: prev?.bots ?? new Map(), loading: null });
    }
    bump();
}

/** The bots of a server, keyed by bot user id, or null until the first read finished. Pure (no fetch). */
export function peekServerBots(serverId: string | null | undefined): Map<string, ServerBot> | null {
    if (!serverId) return null;
    const e = cache.get(serverId);
    return e && e.at > 0 ? e.bots : null;
}

/**
 * Starts a read when there is no copy or it is older than the TTL (only while bots are usable for this account and
 * host). Call from an effect, never during render. Returns true when a read started.
 */
export function ensureServerBots(serverId: string | null | undefined, now = Date.now()): boolean {
    if (!serverId || !appsUsable()) return false;
    const e = cache.get(serverId);
    if (e?.loading || (e && now - e.at <= SERVER_BOTS_TTL_MS)) return false;
    const loading = load(serverId);
    cache.set(serverId, { at: e?.at ?? 0, bots: e?.bots ?? new Map(), loading });
    return true;
}

/** Forget one server's copy (or all), so the next read fetches it again. */
export function invalidateServerBots(serverId: string | null): void {
    if (serverId) cache.delete(serverId);
    else cache.clear();
    bump();
}

/** Look a bot up in any server already read (profile popover from a DM or a post). */
export function knownServerBotByApp(appId: string): ServerBot | null {
    for (const e of cache.values()) for (const b of e.bots.values()) if (b.appId === appId) return b;
    return null;
}

/** The same, by the bot's account id. */
export function knownServerBotByUser(botUserId: string): ServerBot | null {
    for (const e of cache.values()) { const b = e.bots.get(botUserId); if (b) return b; }
    return null;
}

/** Store a server app list fetched elsewhere (Server settings → Bots), so the member list uses it without a re-read. */
export function primeServerBots(serverId: string, raw: unknown): void {
    cache.set(serverId, { at: Date.now(), bots: parseServerBots(raw), loading: null });
    bump();
}
