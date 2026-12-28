/**
 * Bot platform T8: the renderer half of talking to bots (plan sections 5 and 9, contract 5, 8.1, 8.2, 9.2).
 *
 * One module-level client, started by `AppsHost` (Dashboard) and read by the UI through `useApps*` hooks. It owns:
 *  - ACCESS: `GET /v1/apps/me`. A 404 (BOTS_ENABLED off), `use: false` (staff-only today) or a host without the crypto
 *    bridge (`window.electronAPI.apps`, e.g. the Next host until its Rust half lands) hides every bot surface.
 *  - BOT KEYS: each app's root key is PINNED in main on first use; a changed root is refused (nothing is sealed to or
 *    opened from that app) until the member accepts the change in the warning.
 *  - INBOX KEY (contract 8.2): before an invocation, and whenever a channel with apps is opened, this device makes sure
 *    the channel's current epoch has a published drop box, publishing its own derivation when none is there, and checks
 *    a published one against its own (a mismatch is logged and the box is not used).
 *  - INVOCATIONS: sealed in main (`apps.sealInvocation`: `#k=` stripping, reply key kept in main), then
 *    `POST /v1/interactions`. A 3-second timer shows "didn't respond" when nothing comes back (Discord's limit).
 *  - REPLIES: `app:interaction_reply` (and `GET /interactions/pending` on connect) opened in main; ephemeral messages
 *    live in memory only (they survive scroll, not restart), modals open the modal renderer, autocomplete resolves the
 *    palette's waiter. Every handled reply is ACKed so the server forgets it.
 *  - APP ROWS: `kind = 'app'` channel posts from history (`include_app=1`) and `channel:app_message*` events, opened and
 *    verified in main (`apps.openPost`), then turned into a render model. Nothing is persisted: rows are re-opened from
 *    the server's ciphertext each session.
 *
 * Privacy: nothing here logs content; console lines carry codes and ids only.
 */
import { onChannelKeyStored } from '../channelKeyEvents';
import { Bots } from '@cipherline/shared';
import { appsApi, AppsApiError, type AppsAccess } from './appsApi';
import { buildRenderBody, safeAppName, type RenderBody } from './appMessageModel';
import { applyBotReaction, handOffPlain, isReactionBody, parseReactionBody, validBotEmoji, type ReactionAction } from './botReactions';
import { parseChoices, parsePalette, type PaletteApp } from './commandModel';
import { parseAppImage, type AppImage } from './appImageCore';

// ── tiny store ─────────────────────────────────────────────────────────────

type Listener = () => void;
const listeners = new Set<Listener>();
let version = 0;
function emit(): void {
    version++;
    for (const l of [...listeners]) {
        try { l(); } catch { /* a listener never breaks the client */ }
    }
}
export function subscribeApps(l: Listener): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
}
export const appsVersion = (): number => version;

// ── state ──────────────────────────────────────────────────────────────────

interface Session { token: string; userId: string; deviceId: string }
let session: Session | null = null;
let access: AppsAccess | null = null;

export type RootWarning = { appId: string; appName: string; offeredRoot: string; pinnedFingerprint: string; offeredFingerprint: string };
const rootWarnings = new Map<string, RootWarning>();

interface DeviceCache { at: number; devices: AppsBotDeviceBundle[]; root: string | null }
const deviceCache = new Map<string, DeviceCache>();
const DEVICE_TTL_MS = 5 * 60_000;

const paletteCache = new Map<string, { at: number; apps: PaletteApp[] }>();
const PALETTE_TTL_MS = 60_000;

/** channelId:epoch → published (ours or verified) */
const inboxOk = new Map<string, { scope: 'server' | 'channel'; epoch: number }>();

export type PendingStatus = 'waiting' | 'thinking' | 'no_response' | 'failed' | 'done';
export interface PendingInteraction {
    id: string;
    appId: string;
    appName: string;
    channelId: string;
    type: number;
    label: string | null;
    messageId: string | null;
    /** The clicked message is a private reply (contract 9.5.d). */
    messageEphemeral?: boolean;
    status: PendingStatus;
    error: string | null;
    startedAt: number;
}
const pending = new Map<string, PendingInteraction>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

export interface EphemeralMessage {
    /**
     * The private message's id (contract 9.5.d): the server's id when it sent one, else `ix:<interaction id>` (an API
     * from before private-reply components). Only a real id can be clicked.
     */
    id: string;
    /** The interaction whose reply or follow-up created it. */
    interactionId: string;
    guildId: string | null;
    appId: string;
    appName: string;
    channelId: string;
    label: string | null;
    body: RenderBody | null;
    at: number;
    /** 'thinking' = a deferred ephemeral reply still coming. */
    state: 'shown' | 'thinking' | 'failed';
    /** The server no longer knows it (older than 15 minutes since its last change): its controls are off. */
    expired?: boolean;
}
const ephemerals = new Map<string, EphemeralMessage>();

export interface ModalRequest { interactionId: string; appId: string; appName: string; channelId: string; guildId: string | null; messageId: string | null; messageEphemeral?: boolean; modal: Record<string, unknown> }
let modal: ModalRequest | null = null;

const autocompleteWaiters = new Map<string, (choices: { name: string; value: string | number }[]) => void>();

// App rows
export interface AppRowRaw {
    message_id: string;
    channel_id: string;
    server_id: string;
    created_at: string;
    sealed_post: Record<string, unknown> | null;
    declared: Record<string, unknown>;
    /** `icon`: the bot's encrypted picture (contract 9.5.e), null when unset or malformed. */
    app: { id: string; name: string; avatar: string | null; verified: boolean; bot_user_id: string; icon?: AppImage | null } | null;
    webhook_id: string | null;
    webhook?: { id: string; name: string; avatar: string | null; cl_avatar_key_b64?: string; cl_avatar_nonce_b64?: string; cl_kind: 'plain' | 'sealed'; cl_delivered_through_cipherline?: boolean; deleted?: boolean } | null;
    interaction_id: string | null;
    invoker_user_id: string | null;
    edited_at: string | null;
    deleted: boolean;
    franking_commitment_b64: string | null;
    edit_of: string | null;
    reply_to_id?: string | null;
}
export interface AppRowView {
    raw: AppRowRaw;
    state: 'opening' | 'ok' | 'failed';
    body: RenderBody | null;
    error: string | null;
    /** True when the franking commitment did not match (shown as a quiet note; the row still renders). */
    frankingMismatch: boolean;
    iat: number | null;
    /** A bot's reaction marker (contract 9.5.b): folded into botReactions, never drawn as a row. */
    reaction?: boolean;
}
const rows = new Map<string, Map<string, AppRowView>>();
const channelEpochAtArrival = new Map<string, number>();

// ── accessors ──────────────────────────────────────────────────────────────

export const bridge = (): AppsBridge | null => (typeof window !== 'undefined' ? window.electronAPI?.apps ?? null : null);
export const appsAccess = (): AppsAccess | null => access;
/** Bot UI is shown only when the server allows it for this account AND this host has the crypto bridge. */
export const appsUsable = (): boolean => !!access?.enabled && !!access.use && !!bridge() && !!session;
export const appsSession = (): Session | null => session;
export const listPending = (channelId: string): PendingInteraction[] => [...pending.values()].filter((p) => p.channelId === channelId && p.status !== 'done');
export const listEphemerals = (channelId: string): EphemeralMessage[] => [...ephemerals.values()].filter((e) => e.channelId === channelId).sort((a, b) => a.at - b.at);
export const currentModal = (): ModalRequest | null => modal;
export const listRootWarnings = (): RootWarning[] => [...rootWarnings.values()];
export const appRow = (channelId: string, rowId: string): AppRowView | null => rows.get(channelId)?.get(rowId) ?? null;
export const appRowsFor = (channelId: string): AppRowView[] => [...(rows.get(channelId)?.values() ?? [])];

// ── lifecycle ──────────────────────────────────────────────────────────────

let started: Promise<void> | null = null;

/** Called by AppsHost when signed in. Idempotent per token. */
export function startApps(s: Session, opts: { recheck?: boolean } = {}): Promise<void> {
    // recheck: what the account may do changed (the under-18 flag was answered), so ask /apps/me again.
    if (!opts.recheck && session && session.userId === s.userId && session.deviceId === s.deviceId && started) {
        session = s; // a refreshed token: same account, nothing to re-check
        return started;
    }
    session = s;
    started = (async () => {
        const b = bridge();
        try {
            access = await appsApi.access(s.token);
        } catch (e) {
            access = null;
            if (!(e instanceof AppsApiError && (e.status === 404 || e.status === 403))) console.warn('[apps] access check failed', (e as AppsApiError)?.code);
        }
        if (access?.enabled && access.use && b) {
            try { await b.setEnabled(true); } catch { access = null; }
        } else if (b) {
            try { await b.setEnabled(false); } catch { /* bridge off already */ }
        }
        emit();
        if (appsUsable()) void drainPending();
    })();
    return started;
}

export function stopApps(): void {
    session = null;
    access = null;
    started = null;
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    pending.clear();
    ephemerals.clear();
    rows.clear();
    opening.clear();
    deletedRows.clear();
    heldUpdates.clear();
    deviceCache.clear();
    wantedKeys.clear();
    deviceFetches.clear();
    paletteCache.clear();
    inboxOk.clear();
    inboxWarmAt.clear();
    rootWarnings.clear();
    modal = null;
    void bridge()?.setEnabled(false).catch(() => undefined);
    emit();
}

// ── palette ────────────────────────────────────────────────────────────────

/**
 * Item 11: the palette depends on the channel (command permissions can turn a command off in one channel).
 * No server = a bot DM, where `channelId` is the DM and the commands are that one bot's.
 */
const paletteKey = (serverId: string | null, channelId?: string | null) => `${serverId ?? 'dm'}|${channelId ?? ''}`;

export function cachedPalette(serverId: string | null, channelId?: string | null): PaletteApp[] | null {
    return paletteCache.get(paletteKey(serverId, channelId))?.apps ?? null;
}

/** An app's name from any loaded palette (a reply that arrives after a reload has no pending row to name it). */
function knownAppName(appId: string): string | null {
    for (const { apps } of paletteCache.values()) {
        const a = apps.find((x) => x.id === appId);
        if (a) return a.name;
    }
    return null;
}

/** `server:commands_updated` / an install change: the next palette open refetches. */
export function invalidatePalette(serverId: string | null): void {
    // A bot changing its commands is announced per server, so DM palettes are read again too.
    if (serverId) { for (const k of [...paletteCache.keys()]) if (k.startsWith(`${serverId}|`) || k.startsWith('dm|')) paletteCache.delete(k); } else paletteCache.clear();
    emit();
}

export async function loadPalette(serverId: string | null, force = false, channelId?: string | null): Promise<PaletteApp[]> {
    if (!appsUsable() || !session || (!serverId && !channelId)) return [];
    const key = paletteKey(serverId, channelId);
    const c = paletteCache.get(key);
    if (c && !force && Date.now() - c.at < PALETTE_TTL_MS) return c.apps;
    try {
        const apps = parsePalette(serverId ? await appsApi.palette(session.token, serverId, channelId) : await appsApi.dmPalette(session.token, channelId!));
        paletteCache.set(key, { at: Date.now(), apps });
        emit();
        return apps;
    } catch (e) {
        if (c) return c.apps;
        throw e;
    }
}

// ── keys ───────────────────────────────────────────────────────────────────

/** The app's certified devices, sealed to only under the root this device pinned. Throws ROOT_CHANGED / NO_DEVICES. */
export async function botDevices(appId: string, appName = 'This bot'): Promise<AppsBotDeviceBundle[]> {
    const b = bridge();
    if (!b || !session) throw new AppsApiError('UNAVAILABLE', null);
    const c = deviceCache.get(appId);
    if (c && Date.now() - c.at < DEVICE_TTL_MS) {
        if (rootWarnings.has(appId)) throw new AppsApiError('ROOT_CHANGED', null);
        return c.devices;
    }
    // A page of one bot's posts asks all at once: one fetch for all of them.
    let p = deviceFetches.get(appId);
    if (!p) {
        p = fetchBotDevices(b, session.token, appId, appName).finally(() => { if (deviceFetches.get(appId) === p) deviceFetches.delete(appId); });
        deviceFetches.set(appId, p);
    }
    return p;
}

const deviceFetches = new Map<string, Promise<AppsBotDeviceBundle[]>>();

async function fetchBotDevices(b: AppsBridge, token: string, appId: string, appName: string): Promise<AppsBotDeviceBundle[]> {
    const r = await appsApi.devices(token, appId);
    const root = typeof r.root_pub_b64 === 'string' ? r.root_pub_b64 : null;
    const list = (Array.isArray(r.devices) ? r.devices : []) as AppsBotDeviceBundle[];
    if (!root || !list.length) throw new AppsApiError('NO_DEVICES', null);
    const pin = await b.pinRoot(appId, root);
    if (pin.status === 'changed') {
        rootWarnings.set(appId, { appId, appName: safeAppName(appName, 'This bot'), offeredRoot: root, pinnedFingerprint: pin.fingerprint, offeredFingerprint: pin.offered_fingerprint });
        emit();
        throw new AppsApiError('ROOT_CHANGED', null);
    }
    rootWarnings.delete(appId);
    await b.noteAppDevices(list.map((d) => d.device_id));
    deviceCache.set(appId, { at: Date.now(), devices: list, root });
    return list;
}

/**
 * Speak-only voice bots (spec 20.4): seal the bot's send key for (channel, epoch) and hand it over. Main derives the
 * key from ITS OWN channel key (nothing key-like crosses the bridge); the server only forwards. Returns the public key
 * check, compared with the bot's ACK. Throws AppsApiError (UNAVAILABLE / ROOT_CHANGED / NO_DEVICES / HTTP codes).
 */
export async function sendVoiceKey(a: { callId: string; serverId: string; channelId: string; epoch: number; botUserId: string; appId: string; appName?: string }): Promise<string> {
    const b = bridge();
    if (!b?.sealVoiceKey || !session || !appsUsable()) throw new AppsApiError('UNAVAILABLE', null);
    const devices = await botDevices(a.appId, a.appName ?? 'This bot');
    const r = await b.sealVoiceKey({
        application_id: a.appId, guild_id: a.serverId, channel_id: a.channelId, epoch: a.epoch, bot_user_id: a.botUserId,
        bot_devices: devices, user_id: session.userId, device_id: session.deviceId,
    });
    await appsApi.voiceKey(session.token, a.callId, a.botUserId, { epoch: r.epoch, key_check_b64: r.key_check_b64, sealed: r.sealed });
    return r.key_check_b64;
}

/** Moderator action on a voice bot in a call (the server checks MANAGE_CALL_MEMBERS / MODERATE_CALL_MEDIA). */
export async function moderateVoiceBot(callId: string, botUserId: string, action: 'remove' | 'voice_off' | 'voice_on'): Promise<void> {
    if (!session) throw new AppsApiError('UNAVAILABLE', null);
    await appsApi.moderateVoiceBot(session.token, callId, botUserId, action);
}

/** "Keep blocked": hide the warning; the app stays refused and the warning returns on the next use. */
export function dismissRootWarning(appId: string): void {
    if (rootWarnings.delete(appId)) emit();
}

/** The member read the warning and accepts the app's new root key. */
export async function acceptRootChange(appId: string): Promise<void> {
    const w = rootWarnings.get(appId);
    const b = bridge();
    if (!w || !b) return;
    await b.acceptRootChange(appId, w.offeredRoot);
    rootWarnings.delete(appId);
    deviceCache.delete(appId);
    emit();
}

/**
 * Contract 8.2: make sure the channel's current epoch has a drop box, publishing this device's derivation when none is
 * published, and checking a published one. Returns the inbox this device can stand behind, or null (no key held yet,
 * or a published box that does not match: never seal to a box we cannot vouch for).
 */
export async function ensureInbox(channelId: string): Promise<{ scope: 'server' | 'channel'; epoch: number } | null> {
    const b = bridge();
    if (!b || !session || !appsUsable()) return null;
    const meta = await appsApi.epoch(session.token, channelId);
    const epoch = meta?.epoch ?? 0;
    if (!epoch) return null;
    channelEpochAtArrival.set(channelId, epoch);
    const cacheKey = `${channelId}:${epoch}`;
    const cached = inboxOk.get(cacheKey);
    if (cached) return cached;
    // Before the server-key design ships every channel is scope 'channel' (bot protocol section 8).
    const scope = 'channel' as const;
    let mine: AppsInboxKey;
    try {
        mine = await b.makeInboxKey(channelId, scope, epoch);
    } catch {
        return null; // this device does not hold the key for the current epoch yet
    }
    const published = meta.inbox_pub_b64 ?? null;
    if (published) {
        if (published !== mine.inbox_pub_b64) {
            const ok = await b.verifyInboxKey({ ...mine, inbox_pub_b64: published }).catch(() => false);
            if (!ok) {
                console.warn('[apps] published inbox key does not match this device\'s derivation', { channelId, epoch });
                return null;
            }
        }
        inboxOk.set(cacheKey, { scope, epoch });
        return { scope, epoch };
    }
    if (meta.fingerprint_b64 && meta.fingerprint_b64 !== mine.key_hash) return null; // our key lost this epoch
    try {
        const r = await appsApi.publishInbox(session.token, channelId, epoch, mine.key_hash, mine.inbox_pub_b64);
        if (r.inbox_pub_b64 && r.inbox_pub_b64 !== mine.inbox_pub_b64) return null;
        if (r.inbox_pub_b64 === undefined) return null; // an API that predates contract 8.2 stored nothing
    } catch (e) {
        console.warn('[apps] inbox publish failed', (e as AppsApiError)?.code);
        return null;
    }
    inboxOk.set(cacheKey, { scope, epoch });
    return { scope, epoch };
}

/**
 * Contract 8.2 at REGISTRATION: the drop box this device publishes in the same request that registers an epoch it just
 * minted (create, rotation, recovery), so a new key has its box the moment it exists and bots / webhooks never wait for
 * someone to open the channel. Undefined (send nothing extra) unless bots are on for this account and host: an API
 * without contract 8.2 would refuse the unknown field and the key registration with it. Never throws.
 */
export async function inboxPubForRegistration(channelId: string, epoch: number, fingerprintB64: string): Promise<string | undefined> {
    const b = bridge();
    if (!b || !appsUsable()) return undefined;
    try {
        const k = await b.makeInboxKey(channelId, 'channel', epoch);
        // Only the derivation of the key being registered: a mismatch means main holds a different key for this epoch.
        return k.key_hash === fingerprintB64 ? k.inbox_pub_b64 : undefined;
    } catch {
        return undefined;
    }
}

/** Channel id -> last time `warmInbox` asked. */
const inboxWarmAt = new Map<string, number>();
const INBOX_WARM_MS = 10 * 60_000;

/**
 * Contract 8.2 BACKFILL: opening a server channel makes sure its current key has a published drop box (channels keyed
 * before bots existed, or an epoch whose minter was offline or on an older app). Fire-and-forget, at most once per
 * channel every 10 minutes; nothing happens unless bots are on here.
 */
export function warmInbox(channelId: string, now = Date.now()): void {
    if (!appsUsable()) return;
    const last = inboxWarmAt.get(channelId);
    if (last != null && now - last < INBOX_WARM_MS) return;
    inboxWarmAt.set(channelId, now);
    void ensureInbox(channelId).catch(() => undefined);
}

// ── invocations ────────────────────────────────────────────────────────────

export interface InvokeArgs {
    serverId: string | null;
    channelId: string;
    appId: string;
    appName: string;
    type: Bots.InteractionType;
    data: Record<string, unknown>;
    /** Message commands: the chosen message, sealed to the bot beside `data`. */
    sharedMessage?: object;
    commandId?: string;
    commandName?: string;
    messageId?: string;
    /** `messageId` names a private reply (sent as `message_flags: 64`, contract 9.5.d). */
    messageEphemeral?: boolean;
    componentType?: number;
    label?: string | null;
}

export type InvokeResult = { ok: true; id: string; stripped: number } | { ok: false; code: string };

const REPLY_TIMEOUT_MS = Bots.INTERACTION_ACK_MS;

function markPending(id: string, patch: Partial<PendingInteraction>): void {
    const p = pending.get(id);
    if (!p) return;
    pending.set(id, { ...p, ...patch });
    if (patch.status && patch.status !== 'waiting') {
        const t = timers.get(id);
        if (t) { clearTimeout(t); timers.delete(id); }
    }
    if (patch.status === 'done') {
        // Keep "done" rows out of the list but remember the id for late replies (deleted with the token lifetime).
        setTimeout(() => pending.delete(id), Bots.INTERACTION_TOKEN_TTL_MS);
    }
    emit();
}

/** Seal and send one interaction. Never throws: a failure is a code the UI turns into a sentence. */
export async function invoke(a: InvokeArgs): Promise<InvokeResult> {
    const b = bridge();
    if (!b || !session || !appsUsable()) return { ok: false, code: 'UNAVAILABLE' };
    const s = session;
    let pendingId: string | null = null;
    try {
        const devices = await botDevices(a.appId, a.appName);
        // A bot DM (no server) has no channel key: the bot answers to this device's own keys, so no drop box is named.
        const inbox = a.serverId ? await ensureInbox(a.channelId) : null;
        if (a.serverId && !inbox) return { ok: false, code: 'NO_CHANNEL_KEY' };
        const sealed = await b.sealInvocation({
            application_id: a.appId,
            plain: { type: a.type, data: a.data, ...(a.sharedMessage ? { shared_message: a.sharedMessage } : {}) },
            ctx: { application_id: a.appId, guild_id: a.serverId, channel_id: a.channelId, kind: a.type, message_id: a.messageId ?? null },
            bot_devices: devices,
            // Self fan-out to this account's other devices is a follow-up (needs their bundles); the reply shows here.
            own_devices: [],
            user_id: s.userId,
            device_id: s.deviceId,
            ...(inbox ? { inbox } : {}),
        });
        pendingId = sealed.pending_id;
        if (!sealed.sealed.length) { await b.discardPending(pendingId); return { ok: false, code: 'NO_DEVICES' }; }
        const body: Record<string, unknown> = {
            application_id: a.appId,
            channel_id: a.channelId,
            type: a.type,
            sealed: sealed.sealed,
        };
        if (a.serverId) body.guild_id = a.serverId;
        if (a.commandId) body.command_id = a.commandId;
        if (a.commandName) body.command_name = a.commandName;
        if (a.messageId) body.message_id = a.messageId;
        if (a.messageId && a.messageEphemeral) body.message_flags = Bots.MessageFlags.Ephemeral;
        if (a.componentType) body.component_type = a.componentType;
        const res = a.type === Bots.InteractionType.ApplicationCommandAutocomplete
            ? await appsApi.autocomplete(s.token, body)
            : await appsApi.invoke(s.token, body);
        await b.bindInteraction(pendingId, res.id);
        pendingId = null;
        if (a.type !== Bots.InteractionType.ApplicationCommandAutocomplete) {
            pending.set(res.id, {
                id: res.id, appId: a.appId, appName: safeAppName(a.appName, 'Bot'), channelId: a.channelId, type: a.type, label: a.label ?? null,
                messageId: a.messageId ?? null, messageEphemeral: !!(a.messageId && a.messageEphemeral), status: 'waiting', error: null, startedAt: Date.now(),
            });
            timers.set(res.id, setTimeout(() => {
                timers.delete(res.id);
                const p = pending.get(res.id);
                if (p?.status === 'waiting') markPending(res.id, { status: 'no_response' });
            }, REPLY_TIMEOUT_MS));
            emit();
        }
        return { ok: true, id: res.id, stripped: sealed.stripped };
    } catch (e) {
        if (pendingId) await b.discardPending(pendingId).catch(() => undefined);
        let code = e instanceof AppsApiError ? e.code : /\[BOTP:([A-Z_]+)\]/.exec(String((e as Error)?.message))?.[1] ?? 'ERROR';
        // A private reply the server forgot (15 minutes since its last change): say so and turn its controls off.
        if (a.messageEphemeral && a.messageId && code === 'NOT_FOUND') {
            code = 'EPHEMERAL_EXPIRED';
            const eph = ephemerals.get(a.messageId);
            if (eph) { ephemerals.set(eph.id, { ...eph, expired: true }); emit(); }
        }
        console.warn('[apps] invoke failed', code);
        return { ok: false, code };
    }
}

let failSeq = 0;
/** Show a sent-but-refused (or never-sent) interaction as a row the member can read and dismiss. */
export function recordFailure(a: Pick<InvokeArgs, 'appId' | 'appName' | 'channelId' | 'type' | 'label' | 'messageId' | 'messageEphemeral'>, code: string): void {
    const id = `local-fail-${++failSeq}`;
    pending.set(id, {
        id, appId: a.appId, appName: safeAppName(a.appName, 'Bot'), channelId: a.channelId, type: a.type, label: a.label ?? null,
        messageId: a.messageId ?? null, status: 'failed', error: code, startedAt: Date.now(),
    });
    emit();
}

/**
 * A button or command was answered by a message that arrived by itself (a post, an edit, a DM): its waiting row goes.
 * `interactionId` names it; an edit also answers any press on that same message.
 */
export function settleAnswered(interactionId: string | null, editedMessageId: string | null): void {
    if (interactionId && pending.has(interactionId)) markPending(interactionId, { status: 'done' });
    if (!editedMessageId) return;
    // A button or modal answered by editing its post sends no reply of its own, and an edited row still names the
    // interaction that first made it: the edit is this press's answer.
    for (const p of pending.values()) {
        if (p.messageId !== editedMessageId || p.messageEphemeral) continue;
        if (p.type !== Bots.InteractionType.MessageComponent && p.type !== Bots.InteractionType.ModalSubmit) continue;
        if (p.status === 'waiting' || p.status === 'thinking' || p.status === 'no_response') markPending(p.id, { status: 'done' });
    }
}

export function dismissPending(id: string): void {
    if (id.startsWith('local-fail-')) { if (pending.delete(id)) emit(); return; }

    markPending(id, { status: 'done' });
}

/** Autocomplete: send, then wait up to 3 s for the bot's choices. */
export async function autocomplete(a: InvokeArgs): Promise<{ name: string; value: string | number }[]> {
    const r = await invoke({ ...a, type: Bots.InteractionType.ApplicationCommandAutocomplete });
    if (!r.ok) return [];
    return new Promise((resolve) => {
        const t = setTimeout(() => { autocompleteWaiters.delete(r.id); resolve([]); }, REPLY_TIMEOUT_MS);
        autocompleteWaiters.set(r.id, (c) => { clearTimeout(t); autocompleteWaiters.delete(r.id); resolve(c); });
    });
}

// ── replies ────────────────────────────────────────────────────────────────

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

const seenSeq = new Map<string, number>();

// ── Private replies with components (contract 9.5.d) ──

/**
 * Which private message an `update` changes. The server names one (`message_id`), but it is only a handle: the update
 * applies only to a private message that the SAME interaction created (a bot editing its own reply or follow-up), or
 * that this device started the interaction from (a click on it, remembered locally). Anything else is ignored, so the
 * server cannot move one bot reply onto another message. Null = nothing to update here.
 */
export function updateTarget(
    list: readonly Pick<EphemeralMessage, 'id' | 'interactionId'>[],
    interactionId: string,
    messageId: string | null,
    clickedFrom: { messageId: string | null; messageEphemeral?: boolean } | null,
): string | null {
    const clicked = clickedFrom?.messageEphemeral && clickedFrom.messageId ? clickedFrom.messageId : null;
    if (messageId) {
        const m = list.find((e) => e.id === messageId);
        if (!m) return null;
        return m.interactionId === interactionId || clicked === messageId ? m.id : null;
    }
    if (clicked && list.some((e) => e.id === clicked)) return clicked;
    // An API from before message ids: the reply this interaction made.
    const own = list.filter((e) => e.interactionId === interactionId);
    return own.length ? own[own.length - 1].id : null;
}

/** One relay item from WS `app:interaction_reply` or `GET /interactions/pending`. */
export async function handleReply(raw: unknown): Promise<void> {
    const it = rec(raw);
    const b = bridge();
    if (!it || !b || !session || !appsUsable()) return;
    const id = typeof it.interaction_id === 'string' ? it.interaction_id : null;
    const appId = typeof it.application_id === 'string' ? it.application_id : null;
    const channelId = typeof it.channel_id === 'string' ? it.channel_id : null;
    const kind = typeof it.kind === 'string' ? it.kind : null;
    const seq = typeof it.seq === 'number' ? it.seq : null;
    if (!id || !appId || !channelId || !kind) return;
    if (seq !== null && (seenSeq.get(id) ?? -1) >= seq) return;
    if (seq !== null) seenSeq.set(id, seq);
    const p = pending.get(id);
    const appName = p?.appName ?? safeAppName(knownAppName(appId) ?? '', 'Bot');
    try {
        if (kind === 'deferred') {
            markPending(id, { status: 'thinking' });
            return;
        }
        if (kind === 'deferred_update') {
            markPending(id, { status: 'done' });
            return;
        }
        if (!['message', 'update', 'modal', 'autocomplete'].includes(kind) || !rec(it.sealed_reply)) return;
        const devices = await botDevices(appId, appName);
        const opened = await b.openReply({ application_id: appId, envelope: it.sealed_reply, interaction_id: id, kind: kind as 'message' | 'update' | 'modal' | 'autocomplete', bot_devices: devices });
        if (kind === 'autocomplete') {
            autocompleteWaiters.get(id)?.(parseChoices(opened.body));
            return;
        }
        if (kind === 'modal') {
            markPending(id, { status: 'done' });
            modal = { interactionId: id, appId, appName, channelId, guildId: typeof it.guild_id === 'string' ? it.guild_id : null, messageId: p?.messageId ?? null, messageEphemeral: !!p?.messageEphemeral, modal: opened.body };
            emit();
            return;
        }
        const body = buildRenderBody(opened.body, { renderCardStyle: false });
        const serverMsgId = typeof it.message_id === 'string' && UUID.test(it.message_id) ? it.message_id.toLowerCase() : null;
        const guildId = typeof it.guild_id === 'string' ? it.guild_id : null;
        // The server's clock, the one messages are timed by: the feed places this row among them.
        const serverMs = typeof it.at_ms === 'number' && Number.isFinite(it.at_ms) ? it.at_ms : Date.now();
        const target = kind === 'update'
            ? updateTarget([...ephemerals.values()].filter((e) => e.channelId === channelId && e.appId === appId), id, serverMsgId, p ?? null)
            : null;
        if (target) {
            const prev = ephemerals.get(target)!;
            ephemerals.set(target, { ...prev, body: body ?? prev.body, state: body ? 'shown' : prev.state, expired: false });
        } else if (kind === 'message' || !p?.messageEphemeral) {
            // A new private message (or an update of one this device never saw, e.g. after a reload: shown as new).
            const key = serverMsgId ?? `ix:${id}`;
            // An update naming a private message that is not ours to change (updateTarget said no) is dropped.
            if (!(kind === 'update' && ephemerals.has(key))) ephemerals.set(key, { id: key, interactionId: id, guildId, appId, appName, channelId, label: p?.label ?? null, body, at: ephemerals.get(key)?.at ?? serverMs, state: body ? 'shown' : 'failed' });
        }
        markPending(id, { status: 'done' });
        emit();
    } catch (e) {
        // A reply for another device's invocation (no reply key here) is normal: ignore. Anything else is logged by code.
        const msg = String((e as Error)?.message ?? '');
        if (!/STALE/.test(msg)) {
            console.warn('[apps] reply could not be opened', /\[BOTP:([A-Z_]+)\]/.exec(msg)?.[1] ?? 'ERROR');
            if (p) markPending(id, { status: 'failed', error: 'BAD_REPLY' });
        }
    } finally {
        if (seq !== null) void appsApi.ack(session.token, id, seq).catch(() => undefined);
    }
}

export function dismissEphemeral(id: string): void {
    if (ephemerals.delete(id) || ephemerals.delete(`ix:${id}`)) emit();
}

export function closeModal(): void {
    modal = null;
    emit();
}

/** Pick up replies held while this device was offline (15 minutes, contract 9.2). */
export async function drainPending(): Promise<void> {
    if (!session || !appsUsable()) return;
    try {
        const r = await appsApi.pending(session.token);
        for (const item of Array.isArray(r?.items) ? r.items : []) await handleReply(item);
    } catch { /* offline: the next connect retries */ }
}

// ── app rows ───────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f-]{36}$/i;

export function parseAppRow(raw: unknown): AppRowRaw | null {
    const r = rec(raw);
    if (!r) return null;
    const id = typeof r.message_id === 'string' ? r.message_id : typeof r.id === 'string' ? r.id : null;
    const channelId = typeof r.channel_id === 'string' ? r.channel_id : null;
    if (!id || !UUID.test(id) || !channelId || !UUID.test(channelId)) return null;
    if (r.kind !== undefined && r.kind !== 'app') return null;
    const app = rec(r.app);
    const webhook = rec(r.webhook);
    return {
        message_id: id,
        channel_id: channelId,
        server_id: typeof r.server_id === 'string' ? r.server_id : '',
        created_at: typeof r.created_at === 'string' ? r.created_at : typeof r.timestamp === 'string' ? r.timestamp : new Date().toISOString(),
        sealed_post: rec(r.sealed_post),
        declared: rec(r.declared) ?? {},
        app: app && typeof app.id === 'string' ? { id: app.id, name: String(app.name ?? ''), avatar: typeof app.avatar === 'string' ? app.avatar : null, verified: app.verified === true, bot_user_id: String(app.bot_user_id ?? ''), icon: parseAppImage(app.icon) } : null,
        webhook_id: typeof r.webhook_id === 'string' ? r.webhook_id : null,
        webhook: webhook && typeof webhook.id === 'string'
            ? { id: webhook.id, name: String(webhook.name ?? ''), avatar: typeof webhook.avatar === 'string' ? webhook.avatar : null, ...webhookAvatarKey(webhook), cl_kind: webhook.cl_kind === 'sealed' ? 'sealed' : 'plain', cl_delivered_through_cipherline: webhook.cl_delivered_through_cipherline === true, deleted: webhook.deleted === true }
            : null,
        interaction_id: typeof r.interaction_id === 'string' ? r.interaction_id : null,
        invoker_user_id: typeof r.invoker_user_id === 'string' ? r.invoker_user_id : null,
        edited_at: typeof r.edited_at === 'string' ? r.edited_at : null,
        deleted: r.deleted === true,
        franking_commitment_b64: typeof r.franking_commitment_b64 === 'string' ? r.franking_commitment_b64 : null,
        edit_of: typeof r.edit_of === 'string' ? r.edit_of : null,
        reply_to_id: typeof r.reply_to_id === 'string' ? r.reply_to_id : null,
    };
}

function setRow(v: AppRowView): void {
    let m = rows.get(v.raw.channel_id);
    if (!m) { m = new Map(); rows.set(v.raw.channel_id, m); }
    m.set(v.raw.message_id, v);
}

/**
 * A history page's posts open one after another. Telling the chat about each makes it grow (and move) once per post,
 * so while others are still opening their changes are shown together, at most HISTORY_HOLD_MS late. Live posts and
 * the last one to open are shown at once.
 */
const HISTORY_HOLD_MS = 400;
let held: ReturnType<typeof setTimeout> | null = null;
function publish(live: boolean): void {
    if (!live && opening.size > 1) {
        held ??= setTimeout(() => { held = null; emit(); }, HISTORY_HOLD_MS);
        return;
    }
    if (held) { clearTimeout(held); held = null; }
    emit();
}

/** A webhook avatar's key and nonce (role-icon style), only when both are short base64 strings. */
function webhookAvatarKey(w: Record<string, unknown>): { cl_avatar_key_b64?: string; cl_avatar_nonce_b64?: string } {
    const ok = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64 && /^[A-Za-z0-9+/=_-]+$/.test(v);
    return typeof w.avatar === 'string' && ok(w.cl_avatar_key_b64) && ok(w.cl_avatar_nonce_b64)
        ? { cl_avatar_key_b64: w.cl_avatar_key_b64, cl_avatar_nonce_b64: w.cl_avatar_nonce_b64 }
        : {};
}

const webhookKeys = new Map<string, string>();
const webhookFetches = new Map<string, Promise<string>>();
function fetchWebhookKey(token: string, serverId: string, hookId: string): Promise<string> {
    let p = webhookFetches.get(hookId);
    if (!p) {
        p = appsApi.webhookKey(token, serverId, hookId)
            .then((k) => { webhookKeys.set(hookId, k.signing_pub_b64); return k.signing_pub_b64; })
            .finally(() => webhookFetches.delete(hookId));
        webhookFetches.set(hookId, p);
    }
    return p;
}

// ── edits: ordering, coalescing, deletes ─────────────────────────────────
// A bot may edit one post over and over (a live status card). Every version is a complete row, so only the NEWEST
// matters: versions are ordered by the server's `edited_at` (null = the original), a row is opened by one task at a
// time (a burst collapses to the one in flight plus the newest waiting), an older version never replaces a newer one,
// and a post deleted while it was opening stays deleted.

/** -1 / 0 / 1: how `a` (an `edited_at`) orders against `b`; null = never edited = the oldest. Unparseable = newer (never drop on doubt). */
export function compareEditedAt(a: string | null | undefined, b: string | null | undefined): number {
    if (!a && !b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    const x = Date.parse(a);
    const y = Date.parse(b);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 1;
    return x < y ? -1 : x > y ? 1 : 0;
}

const rowKey = (channelId: string, id: string): string => `${channelId}|${id.toLowerCase()}`;
interface OpenTask { current: AppRowRaw; queued: { raw: AppRowRaw; live: boolean } | null }
const opening = new Map<string, OpenTask>();
const MAX_TOMBSTONES = 500;
const deletedRows = new Set<string>();
const MAX_HELD = 100;
/** The newest update seen for a post this client has not opened (not in the store): kept as ciphertext, never decrypted unless the post is loaded. */
const heldUpdates = new Map<string, AppRowRaw>();

function tombstone(channelId: string, id: string): void {
    const k = rowKey(channelId, id);
    deletedRows.delete(k);
    deletedRows.add(k);
    if (deletedRows.size > MAX_TOMBSTONES) deletedRows.delete(deletedRows.values().next().value!);
    heldUpdates.delete(k);
}

/** Schedule opening `raw`: ignores a version older than what is shown or already being opened, and coalesces a burst. */
function openRow(raw: AppRowRaw, live: boolean): Promise<void> {
    if (!bridge() || !session) return Promise.resolve();
    const key = rowKey(raw.channel_id, raw.message_id);
    if (deletedRows.has(key)) return Promise.resolve();
    const shown = appRow(raw.channel_id, raw.message_id);
    if (shown) {
        const c = compareEditedAt(raw.edited_at, shown.raw.edited_at);
        if (c < 0 || (c === 0 && shown.state !== 'failed')) return Promise.resolve();
    }
    const task = opening.get(key);
    if (task) {
        const vs = compareEditedAt(raw.edited_at, task.current.edited_at);
        if (vs < 0) return Promise.resolve();
        if (vs === 0 && !task.queued) return Promise.resolve();
        if (!task.queued || compareEditedAt(raw.edited_at, task.queued.raw.edited_at) >= 0) task.queued = { raw, live };
        return Promise.resolve();
    }
    const t: OpenTask = { current: raw, queued: null };
    opening.set(key, t);
    return (async () => {
        try {
            let next: { raw: AppRowRaw; live: boolean } | null = { raw, live };
            while (next) {
                t.current = next.raw;
                t.queued = null;
                await openRowNow(next.raw, next.live);
                next = t.queued;
            }
        } finally {
            if (opening.get(key) === t) opening.delete(key);
        }
    })();
}

async function openRowNow(raw: AppRowRaw, live: boolean): Promise<void> {
    const b = bridge();
    const s = session;
    if (!b || !s) return;
    const key = rowKey(raw.channel_id, raw.message_id);
    /** Commit only while this account is still signed in, the post was not deleted meanwhile, and nothing newer landed. */
    const commit = (v: AppRowView): void => {
        if (!session || session.userId !== s.userId || deletedRows.has(key)) return; // (a refreshed token is the same account)
        const cur = appRow(raw.channel_id, raw.message_id);
        if (cur && compareEditedAt(cur.raw.edited_at, raw.edited_at) > 0) return;
        setRow(v);
        publish(live);
    };
    const prev = appRow(raw.channel_id, raw.message_id);
    // Nothing to show yet: say it is opening. An edit of a drawn post keeps showing the old version until the new one is checked.
    if (!prev?.body) commit({ raw, state: 'opening', body: null, error: null, frankingMismatch: false, iat: prev?.iat ?? null });
    try {
        const post = raw.sealed_post;
        if (!post) throw new Error('[BOTP:MALFORMED]');
        const epoch = typeof post.epoch === 'number' ? post.epoch : 0;
        // Live rows: the channel's epoch when it arrived, minus one of grace (spec 9, review M4). History rows were
        // checked by the server when written; their own epoch is the floor.
        const now = channelEpochAtArrival.get(raw.channel_id);
        const minEpoch = live && now ? Math.max(0, now - 1) : epoch;
        let botDev: AppsBotDeviceBundle[] | undefined;
        let webhookPub: string | undefined;
        if (raw.app) {
            botDev = await botDevices(raw.app.id, raw.app.name);
        } else if (raw.webhook_id) {
            webhookPub = webhookKeys.get(raw.webhook_id);
            if (!webhookPub) webhookPub = await fetchWebhookKey((session ?? s).token, raw.server_id, raw.webhook_id);
        } else {
            throw new Error('[BOTP:MALFORMED]');
        }
        const opened = await b.openPost({
            message_id: raw.message_id,
            envelope: post,
            channel_id: raw.channel_id,
            expected_scope: 'channel',
            min_epoch: minEpoch,
            declared: raw.declared as AppsDeclared,
            edit_of: raw.edit_of,
            delivered_commitment_b64: raw.franking_commitment_b64,
            ...(prev?.iat != null && raw.edit_of ? { previous_iat: prev.iat } : {}),
            ...(botDev ? { bot_devices: botDev } : {}),
            ...(webhookPub ? { webhook_pub_b64: webhookPub } : {}),
        });
        if (isReactionBody(opened.body) && raw.edit_of) {
            // An EDIT can never turn a post into a reaction (the server's reaction checks ran on the original row): drop it.
            throw new Error('[BOTP:MALFORMED]');
        }
        if (isReactionBody(opened.body)) {
            // A bot's own reaction: shown on its target like a member's reaction, never as a message. Only a bot's
            // (webhooks cannot react); a malformed marker is dropped silently, as a malformed member marker is.
            const marker = parseReactionBody(opened.body);
            if (marker && raw.app && raw.app.bot_user_id) {
                applyBotReaction(raw.channel_id, raw.app.bot_user_id, safeAppName(raw.app.name, 'Bot'), marker, Date.parse(raw.created_at), raw.message_id);
            }
            commit({ raw, state: 'ok', body: null, error: null, frankingMismatch: false, iat: opened.iat, reaction: true });
            return;
        }
        const body = buildRenderBody(opened.body, { renderCardStyle: opened.reconciled.render_card_style });
        if (!body) console.error(`[apps] post not shown: MALFORMED (${raw.webhook_id ? 'webhook' : 'app'}, nothing to draw, message ${raw.message_id})`);
        // A new version that cannot be drawn keeps the drawn one (like a failed check below).
        if (!body && prev?.body) { commit({ ...prev, error: 'MALFORMED' }); return; }
        commit({ raw, state: body ? 'ok' : 'failed', body, error: body ? null : 'MALFORMED', frankingMismatch: opened.franking === 'mismatch', iat: opened.iat });
    } catch (e) {
        const msg = String((e as Error)?.message ?? '');
        let code = e instanceof AppsApiError ? e.code : /\[BOTP:([A-Z_]+)\]/.exec(msg)?.[1] ?? 'ERROR';
        // This device simply does not hold the key the post was sealed with (a newer device, a key still on its way).
        // Nothing is wrong with the post: ask for that epoch, as a member's message does, and open it when it lands.
        if (code === 'INBOX_MISMATCH' && msg.includes('no channel key held') && typeof raw.sealed_post?.epoch === 'number') {
            code = APP_ROW_NO_KEY;
            waitForKey(raw, raw.sealed_post.epoch);
        } else {
            // Almost every failure draws the same words, so the code is what tells them apart. console.error: the Next
            // host keeps errors in its local log. Codes and ids only, never the message of an unknown error.
            const what = code === 'ERROR' ? `ERROR ${(e as Error)?.name ?? 'unknown'}` : code;
            console.error(`[apps] post not shown: ${what} (${raw.webhook_id ? 'webhook' : 'app'}, epoch ${raw.sealed_post?.epoch ?? '?'}, message ${raw.message_id})`);
        }
        // An edit that could not be checked leaves the version already shown in place, and keeps ITS raw so the next
        // history read or update tries the new version again (it is not mistaken for "already have it").
        if (prev?.body) commit({ ...prev, error: code });
        else commit({ raw, state: 'failed', body: null, error: code, frankingMismatch: false, iat: prev?.iat ?? null });
    }
}

/** The newest version known for this row: a held update (seen while the post was not loaded) beats an older copy. */
function newestVersion(row: AppRowRaw): AppRowRaw {
    const k = rowKey(row.channel_id, row.message_id);
    const held = heldUpdates.get(k);
    if (!held) return row;
    heldUpdates.delete(k);
    return compareEditedAt(held.edited_at, row.edited_at) > 0 ? held : row;
}

// ── posts waiting for a channel key ───────────────────────────────────────
/** `AppRowView.error` of a post whose channel key has not reached this device. */
export const APP_ROW_NO_KEY = 'NO_KEY';
type KeyAsk = (serverId: string, channelId: string, epochs: number[]) => void;
let keyAsk: KeyAsk | null = null;
/** Epochs to ask for, per channel. Kept until a listener is there to take them. */
const wantedKeys = new Map<string, { serverId: string; epochs: Set<number> }>();
let askTimer: ReturnType<typeof setTimeout> | null = null;

function flushKeyAsks(): void {
    askTimer = null;
    if (!keyAsk) return;
    for (const [channelId, w] of wantedKeys) keyAsk(w.serverId, channelId, [...w.epochs]);
    wantedKeys.clear();
}

function waitForKey(raw: AppRowRaw, epoch: number): void {
    const w = wantedKeys.get(raw.channel_id) ?? { serverId: raw.server_id, epochs: new Set<number>() };
    w.epochs.add(epoch);
    wantedKeys.set(raw.channel_id, w);
    // A page of posts fails together: one ask naming every epoch.
    askTimer ??= setTimeout(flushKeyAsks, 250);
}

/** Dashboard: how to ask other members for channel key epochs. */
export function onAppRowKeyNeeded(ask: KeyAsk): () => void {
    keyAsk = ask;
    flushKeyAsks();
    return () => { if (keyAsk === ask) keyAsk = null; };
}

onChannelKeyStored((channelId) => {
    for (const v of [...(rows.get(channelId)?.values() ?? [])]) {
        if (v.state === 'failed' && v.error === APP_ROW_NO_KEY) void openRow(v.raw, false);
    }
});

/** History page rows (`include_app=1`): opened in the background. Also called for rows the list already holds (a re-read after a reconnect carries edits the live events missed). */
export function ingestAppRows(channelId: string, raws: unknown[]): void {
    if (!appsUsable()) return;
    for (const r of raws) {
        const row = parseAppRow(r);
        if (!row || row.channel_id !== channelId) continue;
        if (row.deleted) { removeRow(channelId, row.message_id, false); continue; }
        void openRow(newestVersion(row), false);
    }
}

const rowRemovedListeners = new Set<(channelId: string, messageId: string) => void>();
/** Dashboard: take a post out of the channel's message list when a live delete arrives (the store alone would leave an empty row and its date line). */
export function onAppRowRemoved(cb: (channelId: string, messageId: string) => void): () => void {
    rowRemovedListeners.add(cb);
    return () => { rowRemovedListeners.delete(cb); };
}

function removeRow(channelId: string, id: string, live: boolean): void {
    tombstone(channelId, id);
    const task = opening.get(rowKey(channelId, id));
    if (task) task.queued = null;
    if (rows.get(channelId)?.delete(id)) emit();
    if (live) for (const l of [...rowRemovedListeners]) l(channelId, id);
}

function holdUpdate(row: AppRowRaw): void {
    const k = rowKey(row.channel_id, row.message_id);
    const held = heldUpdates.get(k);
    if (held && compareEditedAt(row.edited_at, held.edited_at) < 0) return;
    heldUpdates.delete(k);
    heldUpdates.set(k, row);
    if (heldUpdates.size > MAX_HELD) heldUpdates.delete(heldUpdates.keys().next().value!);
}

const liveRowListeners = new Set<(channelId: string, raw: unknown) => void>();
/** Dashboard: put a live app post into the channel's message list (the opened body comes from this store). */
export function onLiveAppRow(cb: (channelId: string, raw: unknown) => void): () => void {
    liveRowListeners.add(cb);
    return () => { liveRowListeners.delete(cb); };
}

/** A WS app-row event. */
export function handleAppRowEvent(event: string, data: unknown): void {
    if (!appsUsable()) return;
    if (event === 'channel:app_message_delete') {
        const d = rec(data);
        if (d && typeof d.channel_id === 'string' && typeof d.message_id === 'string') removeRow(d.channel_id, d.message_id, true);
        return;
    }
    const row = parseAppRow(data);
    if (!row) return;
    if (row.deleted) { removeRow(row.channel_id, row.message_id, true); return; }
    settleAnswered(row.interaction_id, event === 'channel:app_message_update' ? row.message_id : null);
    if (event === 'channel:app_message_update') {
        // An edit of a post this client has not loaded (another channel or server, or scrolled out of the loaded window)
        // is not decrypted: a bot that edits every 30 s would cost every member a decrypt per edit. The newest copy is
        // held as ciphertext, and a later history read of that post picks it up.
        if (!appRow(row.channel_id, row.message_id) && !opening.has(rowKey(row.channel_id, row.message_id))) { holdUpdate(row); return; }
        void openRow(row, true);
        return;
    }
    void openRow(newestVersion(row), true);
    // A bot's reaction marker is opened into botReactions above and never becomes a list row.
    if (event === 'channel:app_message' && !isLiveReactionRow(data)) for (const l of [...liveRowListeners]) l(row.channel_id, data);
}

// ── bot reactions (claude/bot-parity-reactions, contract 9.5.b) ──────────────────────────────────────────────

/** The live WS copy of a bot's reaction marker (`action_type: 'reaction'`): opened into botReactions, never listed. */
export function isLiveReactionRow(data: unknown): boolean {
    return rec(data)?.action_type === 'reaction';
}

/**
 * A member's reaction on a bot's OWN post (the row is that bot's): after the reaction marker is sent, seal the emoji
 * to the bot's devices (ctx kind 'message' + this message id, no channel key, no reply expected) and hand it over.
 * Reactions on anyone else's message never come here. Never throws; false = not handed (the reaction itself stands).
 */
export async function handOffReaction(a: { channelId: string; serverId: string | null; messageId: string; emoji: string; action: ReactionAction }): Promise<boolean> {
    const b = bridge();
    if (!b || !session || !appsUsable()) return false;
    const view = appRow(a.channelId, a.messageId);
    const app = view?.raw.app;
    // Only a bot's own, drawn post; a webhook row, a reaction marker or an unknown id is never handed.
    if (!app || view.reaction || view.raw.deleted || !validBotEmoji(a.emoji)) return false;
    const s = session;
    let pendingId: string | null = null;
    try {
        const devices = await botDevices(app.id, app.name);
        const sealed = await b.sealInvocation({
            application_id: app.id,
            plain: handOffPlain({ message_id: a.messageId.toLowerCase(), emoji: a.emoji, action: a.action }),
            ctx: { application_id: app.id, guild_id: a.serverId ?? view.raw.server_id ?? null, channel_id: a.channelId, kind: 'message', message_id: a.messageId },
            bot_devices: devices,
            own_devices: [],
            user_id: s.userId,
            device_id: s.deviceId,
        });
        pendingId = sealed.pending_id;
        // No reply comes back for a reaction: drop the reply key main kept.
        await b.discardPending(pendingId).catch(() => undefined);
        pendingId = null;
        if (!sealed.sealed.length) return false;
        const r = await appsApi.reactionHandOff(s.token, { channel_id: a.channelId, message_id: a.messageId, action: a.action, sealed: sealed.sealed });
        return r.delivered === true;
    } catch (e) {
        if (pendingId) await b.discardPending(pendingId).catch(() => undefined);
        console.warn('[apps] reaction hand-off failed', e instanceof AppsApiError ? e.code : 'ERROR');
        return false;
    }
}

/** For tests only. */
export function __resetAppsForTests(): void {
    stopApps();
    seenSeq.clear();
    webhookKeys.clear();
    channelEpochAtArrival.clear();
}
