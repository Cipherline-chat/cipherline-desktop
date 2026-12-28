/**
 * DMs with a bot (plan 5.6, protocol spec 11, contract 9.2): the renderer half.
 *
 * A bot DM is ordinary device-to-device E2EE: the engine's v:3 envelope (`encryptMessageV2` / `decryptMessage` in
 * main), sealed to the bot's devices that its PINNED root key certifies plus this member's other devices. The server
 * stores opaque envelopes for 30 days and never learns what they say.
 *
 *  - OPEN: only the member opens a DM (the server refuses cold DMs from bots), from a bot's profile or Server settings
 *    → Apps. Adults only: `/apps/me` says `dm`, and the server checks again on every open and every message.
 *  - READ: every envelope is opened once (the engine's replay guard refuses a second pass), checked, and the plaintext
 *    is kept in this account's encrypted local store, like any other DM. A bot message must come from a device its
 *    pinned root certifies, with that device's key, sealed for THIS conversation; a copy from the member's other
 *    device must carry one of the member's own identity keys. Anything else shows as "could not be checked".
 *  - BLOCK: blocking a bot is blocking its account (`/friends/block`), exactly as for a member; the server then stops
 *    DMs both ways and the composer says so.
 *
 * Privacy: nothing here logs content; console lines carry codes only.
 */
import { appsApi, AppsApiError } from './appsApi';
import { appsAccess, appsSession, appsUsable, botDevices, bridge, settleAnswered, subscribeApps } from './appsClient';
import { buildRenderBody, safeAppName, type RenderBody } from './appMessageModel';
import { secureLocalStore } from '../secureLocalStore';
import { parseAppImage, type AppImage } from './appImages';
import { t } from '../../i18n';
import { requestAgePrompt } from '../ageDeclare';

// ── store ──────────────────────────────────────────────────────────────────

type Listener = () => void;
const listeners = new Set<Listener>();
let version = 0;
function emit(): void {
    version++;
    for (const l of [...listeners]) {
        try { l(); } catch { /* a listener never breaks the store */ }
    }
}
export function subscribeAppDms(l: Listener): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
}
export const appDmsVersion = (): number => version;

export type AppDmState = 'ok' | 'sending' | 'failed' | 'unreadable';

export interface AppDmMessage {
    id: string;
    mine: boolean;
    at: string;
    state: AppDmState;
    /** Member text (theirs or from one of their devices). */
    text?: string;
    /** A bot message, as sent (re-rendered on load). */
    raw?: Record<string, unknown>;
    /** Which envelope of a bot message was opened: a different one under the same id is the bot's edit. */
    rev?: string;
    /** Why it failed or could not be read (a code). */
    error?: string;
}

export interface AppDmThread {
    appId: string;
    dmId: string | null;
    name: string;
    verified: boolean;
    botUserId: string | null;
    icon?: AppImage | null;
    banner?: AppImage | null;
    description?: string | null;
    messages: AppDmMessage[];
    loading: boolean;
    error: string | null;
    /** null until known. true = this member blocked the bot. */
    blocked: boolean | null;
    unread: number;
    /** From the server: when the member opened the DM, and its newest stored message (times only). */
    openedAt?: string | null;
    lastMessageAt?: string | null;
}

const threads = new Map<string, AppDmThread>();
const MAX_KEPT = 300;
interface BotProfile { name: string; verified: boolean; botUserId: string | null; icon: AppImage | null; banner: AppImage | null; description: string | null }
const profileCache = new Map<string, BotProfile>();

export const listAppDmThreads = (): AppDmThread[] =>
    [...threads.values()].filter((t) => t.dmId).sort((a, b) => appDmActivityAt(b) - appDmActivityAt(a));
export const appDmThread = (appId: string): AppDmThread | null => threads.get(appId) ?? null;
export const appDmsUsable = (): boolean => appsUsable() && !!appsAccess()?.dm;
export const appDmUnreadTotal = (): number => [...threads.values()].reduce((n, t) => n + t.unread, 0);

/**
 * Where the DM sorts in the list: its newest message, on this device or on the server (one that arrived while the app
 * was closed is not opened yet). A DM with no message sorts by when it was opened, like a person's by when it was made.
 * Never "now": that pinned every bot DM without a local message to the top.
 */
export function appDmActivityAt(t: AppDmThread): number {
    const m = t.messages[t.messages.length - 1];
    const newest = Math.max(m ? Date.parse(m.at) || 0 : 0, Date.parse(t.lastMessageAt ?? '') || 0);
    return newest || Date.parse(t.openedAt ?? '') || 0;
}

export function renderDmBody(m: AppDmMessage): RenderBody | null {
    return m.raw ? buildRenderBody(m.raw, { renderCardStyle: true }) : null;
}

// ── local plaintext (encrypted at rest by secureLocalStore, per account) ──

const storeKey = (userId: string, dmId: string) => `cipherline_appdm_${userId}_${dmId}`;

function loadKept(userId: string, dmId: string): AppDmMessage[] {
    try {
        const s = secureLocalStore.getItem(storeKey(userId, dmId));
        const v = s ? (JSON.parse(s) as unknown) : null;
        return Array.isArray(v) ? (v as AppDmMessage[]).filter((m) => m && typeof m.id === 'string' && m.state !== 'sending') : [];
    } catch {
        return [];
    }
}

function keep(userId: string, t: AppDmThread): void {
    if (!t.dmId) return;
    const kept = t.messages.filter((m) => m.state === 'ok' || m.state === 'unreadable').slice(-MAX_KEPT);
    try { secureLocalStore.setItem(storeKey(userId, t.dmId), JSON.stringify(kept)); } catch { /* store locked: memory only */ }
}

// Messages removed on this device (delete, retention). The server keeps envelopes for 30 days and the engine opens each
// only once, so a removed id must be remembered or the next sync brings it back as unreadable.
const goneKey = (userId: string, dmId: string) => `cipherline_appdm_gone_${userId}_${dmId}`;
function goneIds(userId: string, dmId: string): Set<string> {
    try {
        const v = JSON.parse(secureLocalStore.getItem(goneKey(userId, dmId)) ?? '[]') as unknown;
        return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    } catch {
        return new Set();
    }
}

/** Remove messages from this device's copy of a bot DM. */
export function removeAppDmMessages(appId: string, ids: readonly string[]): void {
    const s = appsSession();
    const th = threads.get(appId.toLowerCase());
    if (!s || !th?.dmId || !ids.length) return;
    const drop = new Set(ids);
    th.messages = th.messages.filter((m) => !drop.has(m.id));
    const gone = goneIds(s.userId, th.dmId);
    for (const id of drop) if (!id.startsWith('local-')) gone.add(id);
    try { secureLocalStore.setItem(goneKey(s.userId, th.dmId), JSON.stringify([...gone].slice(-2000))); } catch { /* store locked: memory only */ }
    keep(s.userId, th);
    emit();
}

/** The retention rule for a bot DM: drop what is older than `beforeMs`, keeping saved and pinned messages. */
export function pruneAppDm(appId: string, beforeMs: number, keepIds: ReadonlySet<string>): void {
    const th = threads.get(appId.toLowerCase());
    if (!th) return;
    const old = th.messages.filter((m) => m.state !== 'sending' && !keepIds.has(m.id) && (Date.parse(m.at) || Infinity) < beforeMs);
    removeAppDmMessages(appId, old.map((m) => m.id));
}

// ── helpers ────────────────────────────────────────────────────────────────

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const lower = (v: unknown): string | null => (typeof v === 'string' && v ? v.toLowerCase() : null);

function thread(appId: string): AppDmThread {
    let th = threads.get(appId);
    if (!th) {
        const p = profileCache.get(appId);
        th = { appId, dmId: null, name: p?.name ?? t('Bot'), verified: p?.verified ?? false, botUserId: p?.botUserId ?? null, icon: p?.icon ?? null, banner: p?.banner ?? null, description: p?.description ?? null, messages: [], loading: false, error: null, blocked: null, unread: 0 };
        threads.set(appId, th);
    }
    return th;
}

function code(e: unknown): string {
    if (e instanceof AppsApiError) {
        // 50007 = "Cannot send messages to this user": blocked either way, age rule, closed DM or a suspended bot.
        const raw = e.message ?? '';
        if (e.code === '50007' || /Cannot send messages/i.test(raw)) return 'CANNOT_DM';
        return e.code;
    }
    const m = (e as Error)?.message ?? '';
    const b = /\[(?:E2EE|BOTP):([A-Z_]+)\]/.exec(m);
    return b ? b[1] : 'ERROR';
}

async function profile(appId: string): Promise<BotProfile> {
    const c = profileCache.get(appId);
    if (c) return c;
    const s = appsSession();
    if (!s) throw new AppsApiError('UNAVAILABLE', null);
    const p = await appsApi.publicProfile(s.token, appId);
    const v = { name: safeAppName(p.name, 'Bot'), verified: p.verified === true, botUserId: lower(rec(p.bot)?.id), icon: parseAppImage(p.icon), banner: parseAppImage(p.banner), description: str(p.description) };
    profileCache.set(appId, v);
    return v;
}

/** The app's certified device keys under the pinned root: { device id -> identity key }. Throws ROOT_CHANGED etc. */
async function certified(appId: string, name: string): Promise<{ bundles: AppsBotDeviceBundle[]; keys: Record<string, string> }> {
    const b = bridge();
    if (!b) throw new AppsApiError('UNAVAILABLE', null);
    const bundles = await botDevices(appId, name);
    const r = await b.certifiedDeviceKeys(appId, bundles);
    const keys: Record<string, string> = {};
    for (const [id, k] of Object.entries(r.keys)) keys[id.toLowerCase()] = k;
    return { bundles: bundles.filter((d) => keys[d.device_id.toLowerCase()]), keys };
}

let ownIds: { at: number; keys: Record<string, string> } | null = null;
async function ownIdentityKeys(): Promise<Record<string, string>> {
    const s = appsSession();
    if (!s) return {};
    if (ownIds && Date.now() - ownIds.at < 5 * 60_000) return ownIds.keys;
    const rows = await appsApi.ownIdentities(s.token, s.userId);
    const keys: Record<string, string> = {};
    for (const r of Array.isArray(rows) ? rows : []) {
        const o = rec(r);
        const id = lower(o?.device_id);
        const k = str(o?.identity_key_pub_b64);
        if (id && k) keys[id] = k;
    }
    ownIds = { at: Date.now(), keys };
    return keys;
}

// ── opening one envelope ───────────────────────────────────────────────────

interface Wire { id: string; direction: 'to_app' | 'to_user'; sender_device_id: string; envelope_b64: string; created_at: string }

function parseWire(v: unknown): Wire | null {
    const o = rec(v);
    const id = lower(o?.id);
    const dir = o?.direction === 'to_app' || o?.direction === 'to_user' ? o.direction : null;
    const sd = lower(o?.sender_device_id);
    const env = str(o?.envelope_b64);
    const at = str(o?.created_at) ?? new Date().toISOString();
    return id && dir && sd && env ? { id, direction: dir, sender_device_id: sd, envelope_b64: env, created_at: at } : null;
}

/** The end of an envelope carries its signature, so two seals of one message never share it. */
const revOf = (w: Wire): string => w.envelope_b64.slice(-48);

/**
 * Open and check one envelope. Exported for tests. `ctx.botKeys` are the bot devices certified by the pinned root.
 * Never throws: a message that fails a check becomes 'unreadable' (shown as such, never its text).
 */
export async function openDmEnvelope(w: Wire, ctx: { dmId: string; me: { userId: string; deviceId: string }; botUserId: string | null; botKeys: Record<string, string>; ownKeys: () => Promise<Record<string, string>> }): Promise<AppDmMessage> {
    const base = { id: w.id, at: w.created_at };
    const api = window.electronAPI;
    if (w.sender_device_id === ctx.me.deviceId.toLowerCase()) {
        // Sent from this device: the server never wraps it back to us; the text lives only in the local store.
        return { ...base, mine: true, state: 'unreadable', error: 'NOT_KEPT' };
    }
    if (!api?.decryptMessage) return { ...base, mine: w.direction === 'to_app', state: 'unreadable', error: 'UNAVAILABLE' };
    try {
        const d = await api.decryptMessage(w.envelope_b64, ctx.me.deviceId);
        const sd = lower(d.senderDeviceId);
        const su = lower(d.senderUserId);
        if (lower(d.boundConversationId) !== ctx.dmId.toLowerCase()) throw new Error('[E2EE:WRONG_CONVERSATION]');
        if (!sd || sd !== w.sender_device_id) throw new Error('[E2EE:SENDER_MISMATCH]');
        const c = rec(JSON.parse(d.contentJson));
        if (w.direction === 'to_user') {
            if (!ctx.botKeys[sd] || ctx.botKeys[sd] !== d.senderPub) throw new Error('[BOTP:BAD_SIGNATURE]');
            if (ctx.botUserId && su !== ctx.botUserId) throw new Error('[E2EE:SENDER_MISMATCH]');
            if (!c) throw new Error('[E2EE:MALFORMED]');
            return { ...base, mine: false, state: 'ok', raw: c, rev: revOf(w) };
        }
        // A copy from one of this member's other devices.
        const own = await ctx.ownKeys();
        if (su !== ctx.me.userId.toLowerCase() || !own[sd] || own[sd] !== d.senderPub) throw new Error('[E2EE:SENDER_MISMATCH]');
        const text = typeof c?.content === 'string' ? c.content : '';
        return { ...base, mine: true, state: 'ok', text };
    } catch (e) {
        const m = (e as Error)?.message ?? '';
        const c = /\[(?:E2EE|BOTP):([A-Z_]+)\]/.exec(m)?.[1] ?? 'ERROR';
        console.warn('[apps] DM message not shown', c);
        return { ...base, mine: w.direction === 'to_app', state: 'unreadable', error: c };
    }
}

async function openFor(t: AppDmThread, w: Wire): Promise<AppDmMessage> {
    const s = appsSession();
    if (!s || !t.dmId) return { id: w.id, at: w.created_at, mine: false, state: 'unreadable', error: 'UNAVAILABLE' };
    let botKeys: Record<string, string> = {};
    if (w.direction === 'to_user') {
        try { botKeys = (await certified(t.appId, t.name)).keys; } catch (e) { return { id: w.id, at: w.created_at, mine: false, state: 'unreadable', error: code(e) }; }
    }
    return openDmEnvelope(w, { dmId: t.dmId, me: { userId: s.userId, deviceId: s.deviceId }, botUserId: t.botUserId, botKeys, ownKeys: ownIdentityKeys });
}

function merge(t: AppDmThread, m: AppDmMessage): void {
    const i = t.messages.findIndex((x) => x.id === m.id);
    if (i >= 0) t.messages[i] = m; else t.messages.push(m);
    t.messages.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
}

// ── public API ─────────────────────────────────────────────────────────────

// ── alerts and the read cursor (a bot DM alerts and counts like a member's DM) ──

/** Fires the sound / toast for a new bot message and says whether it counts as unread (Dashboard owns the rules). */
type ArrivalHandler = (t: AppDmThread, m: AppDmMessage) => boolean;
let onArrival: ArrivalHandler | null = null;
export function setAppDmArrivalHandler(h: ArrivalHandler | null): void { onArrival = h; }

const onScreen = (appId: string): boolean => activeAppDm === appId && typeof document !== 'undefined' && document.hasFocus();

/** DMs whose read cursor is still to be sent. A burst of messages costs one request (the route is rate limited). */
const pendingRead = new Map<string, ReturnType<typeof setTimeout>>();
function sendRead(t: AppDmThread): void {
    const dmId = t.dmId;
    if (!dmId || pendingRead.has(dmId)) return;
    pendingRead.set(dmId, setTimeout(() => {
        pendingRead.delete(dmId);
        const s = appsSession();
        if (s) void appsApi.readDm(s.token, dmId, s.deviceId).catch((e) => console.warn('[apps] DM read not saved', code(e)));
    }, 1000));
}

// Coming back to the window with a bot chat open reads it.
if (typeof window !== 'undefined') window.addEventListener('focus', () => { if (activeAppDm) markAppDmRead(activeAppDm); });

/** The DMs this member has open (the sidebar list). Profiles are fetched once per app. */
export async function refreshAppDms(): Promise<void> {
    const s = appsSession();
    if (!s || !appDmsUsable()) return;
    let rows: unknown[] = [];
    try { rows = await appsApi.listDms(s.token); } catch (e) { console.warn('[apps] DM list failed', code(e)); return; }
    const seen = new Set<string>();
    for (const r of rows) {
        const o = rec(r);
        const appId = lower(o?.application_id);
        const dmId = lower(o?.id);
        if (!appId || !dmId) continue;
        seen.add(appId);
        const t = thread(appId);
        t.dmId = dmId;
        t.openedAt = str(o?.opened_at);
        t.lastMessageAt = str(o?.last_message_at);
        if (!t.messages.length) t.messages = loadKept(s.userId, dmId);
        // The server's count, so messages that arrived while this app was closed (or were read elsewhere) show right.
        if (typeof o?.unread_count === 'number') t.unread = onScreen(appId) || pendingRead.has(dmId) ? 0 : o.unread_count;
        try { Object.assign(t, await profile(appId)); } catch { /* a suspended app: keep the old name */ }
    }
    for (const [appId, t] of threads) if (!seen.has(appId) && !t.loading) t.dmId = null;
    emit();
}

/** Open (or reopen) the DM with a bot, load its messages and whether this member blocked it. */
export async function openAppDm(appId: string, hint?: { name?: string }): Promise<AppDmThread> {
    const s = appsSession();
    const id = appId.toLowerCase();
    const t = thread(id);
    if (hint?.name && t.name === 'Bot') t.name = safeAppName(hint.name, 'Bot');
    // Say why honestly: an account that uses apps but may not message bots is under 18 (or has not said its age).
    if (!s || !appDmsUsable()) {
        t.error = s && appsUsable() ? 'AGE_ADULT_REQUIRED' : 'UNAVAILABLE';
        if (t.error === 'AGE_ADULT_REQUIRED') requestAgePrompt(); // asks for the date of birth if it was never given
        emit();
        return t;
    }
    t.loading = true;
    t.error = null;
    t.unread = 0;
    emit();
    try {
        Object.assign(t, await profile(id));
        if (t.botUserId) {
            try { t.blocked = (await appsApi.friendStatus(s.token, t.botUserId)).status === 'blocked'; } catch { t.blocked = null; }
        }
        if (t.blocked) { t.loading = false; emit(); return t; }
        const ch = rec(await appsApi.openDm(s.token, id));
        t.dmId = lower(ch?.id);
        if (!t.dmId) throw new AppsApiError('ERROR', null);
        t.openedAt = str(ch?.opened_at) ?? t.openedAt;
        if (!t.messages.length) t.messages = loadKept(s.userId, t.dmId);
        sendRead(t);
        await syncHistory(t);
    } catch (e) {
        t.error = code(e);
    } finally {
        t.loading = false;
        emit();
    }
    return t;
}

async function syncHistory(t: AppDmThread): Promise<void> {
    const s = appsSession();
    if (!s || !t.dmId) return;
    // Only what was already here can be called deleted: a message arriving while the page loads is not in it.
    const before = new Set(t.messages.map((m) => m.id));
    const page = await appsApi.dmMessages(s.token, t.dmId);
    const gone = goneIds(s.userId, t.dmId);
    const wires = (Array.isArray(page.messages) ? page.messages : []).map(parseWire).filter((w): w is Wire => !!w);
    for (const w of wires) {
        if (gone.has(w.id)) continue;
        const have = t.messages.find((m) => m.id === w.id);
        // Edited while this device was away: the same id, a new envelope.
        if (have && !(w.direction === 'to_user' && have.rev && have.rev !== revOf(w))) continue;
        await takeIn(t, w, !!have);
    }
    // A bot's message missing from inside the span the server just sent was deleted by the bot.
    const sent = new Set(wires.map((w) => w.id));
    const from = Math.min(...wires.map((w) => Date.parse(w.created_at)).filter(Number.isFinite));
    t.messages = t.messages.filter((m) => m.mine || !m.rev || !before.has(m.id) || sent.has(m.id) || !(Date.parse(m.at) > from));
    keep(s.userId, t);
}

/** Open a message and keep it. An edit that cannot be checked leaves the version already shown in place. */
async function takeIn(t: AppDmThread, w: Wire, edit: boolean): Promise<void> {
    const m = await openFor(t, w);
    if (edit && m.state !== 'ok') return;
    merge(t, m);
}

/** Send text to the bot. Sealed in main to the bot's certified devices and this member's other devices. */
export async function sendAppDm(appId: string, text: string): Promise<boolean> {
    const s = appsSession();
    const t = threads.get(appId.toLowerCase());
    const api = window.electronAPI;
    const body = text.trim();
    if (!s || !t?.dmId || !body || !api?.encryptMessageV2) return false;
    if (t.blocked) return false;
    const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const msg: AppDmMessage = { id: localId, mine: true, at: new Date().toISOString(), state: 'sending', text: body.slice(0, 4000) };
    merge(t, msg);
    emit();
    try {
        const { bundles } = await certified(t.appId, t.name);
        if (!bundles.length) throw new AppsApiError('NO_DEVICES', null);
        const devices: { device_id: string; spk_pub_b64: string; sig_b64?: string; identity_pub_b64?: string; otp_pub_b64?: string | null; otp_id?: number | null }[] =
            bundles.map((d) => ({ device_id: d.device_id.toLowerCase(), spk_pub_b64: d.prekey_pub_b64, sig_b64: d.prekey_sig_b64, identity_pub_b64: d.identity_pub_b64 }));
        try {
            for (const r of await appsApi.ownBundles(s.token, s.userId)) {
                const o = rec(r);
                const did = lower(o?.device_id);
                const spk = rec(o?.signed_prekey);
                const otp = rec(o?.one_time_prekey);
                if (!did || did === s.deviceId.toLowerCase() || !str(spk?.pub_b64)) continue;
                devices.push({ device_id: did, spk_pub_b64: String(spk!.pub_b64), sig_b64: str(spk?.sig_b64) ?? undefined, identity_pub_b64: str(o?.identity_key_pub_b64) ?? undefined, otp_pub_b64: str(otp?.prekey_pub_b64), otp_id: typeof otp?.prekey_id === 'number' ? otp.prekey_id : null });
            }
        } catch { /* no self copies this time: the bot still gets it */ }
        const env = await api.encryptMessageV2(JSON.stringify({ content: msg.text }), s.userId, devices, s.deviceId, t.dmId);
        const botIds = new Set(bundles.map((d) => d.device_id.toLowerCase()));
        if (!env.wrapped_device_ids.some((id) => botIds.has(id.toLowerCase()))) throw new AppsApiError('NO_DEVICES', null);
        const res = await appsApi.sendDm(s.token, t.dmId, { sender_device_id: s.deviceId, envelope_b64: env.envelope_b64 });
        const sentId = lower(res.id) ?? localId;
        t.messages = t.messages.filter((m) => m.id !== localId);
        merge(t, { ...msg, id: sentId, at: str(res.created_at) ?? msg.at, state: 'ok' });
        keep(s.userId, t);
        return true;
    } catch (e) {
        const c = code(e);
        if (c === 'CANNOT_DM') t.error = c;
        merge(t, { ...msg, state: 'failed', error: c });
        return false;
    } finally {
        emit();
    }
}

export function discardFailed(appId: string, id: string): void {
    const t = threads.get(appId.toLowerCase());
    if (!t) return;
    t.messages = t.messages.filter((m) => m.id !== id);
    emit();
}

/** Close the DM (it leaves the list; the bot can no longer write until the member opens it again). */
export async function closeAppDm(appId: string): Promise<void> {
    const s = appsSession();
    const t = threads.get(appId.toLowerCase());
    if (!s || !t) return;
    try { await appsApi.closeDm(s.token, t.appId); } catch (e) { console.warn('[apps] DM close failed', code(e)); }
    t.dmId = null;
    emit();
}

/** Block / unblock the bot's account: the same rule as for a member, enforced by the server both ways. */
export async function setAppDmBlocked(appId: string, blocked: boolean): Promise<boolean> {
    const s = appsSession();
    const t = threads.get(appId.toLowerCase());
    if (!s || !t?.botUserId) return false;
    try {
        if (blocked) await appsApi.block(s.token, t.botUserId); else await appsApi.unblock(s.token, t.botUserId);
        t.blocked = blocked;
        t.error = null;
        emit();
        if (!blocked) void openAppDm(t.appId);
        return true;
    } catch (e) {
        console.warn('[apps] block change failed', code(e));
        return false;
    }
}

/** `app:dm_message` (a bot wrote, or this member wrote from another device). */
export async function handleAppDmEvent(data: unknown, activeAppId: string | null): Promise<void> {
    const s = appsSession();
    const o = rec(data);
    const appId = lower(o?.application_id);
    const w = parseWire(data);
    if (!s || !appId || !w || !appDmsUsable()) return;
    if (w.sender_device_id === s.deviceId.toLowerCase()) return; // our own send, already shown
    const t = thread(appId);
    if (!t.dmId) t.dmId = lower(o?.channel_id);
    if (!t.messages.length && t.dmId) t.messages = loadKept(s.userId, t.dmId);
    settleAnswered(lower(o?.interaction_id), null);
    if (t.messages.some((m) => m.id === w.id) || (t.dmId && goneIds(s.userId, t.dmId).has(w.id))) return;
    try { Object.assign(t, await profile(appId)); } catch { /* keep what we have */ }
    const msg = await openFor(t, w);
    merge(t, msg);
    if (w.direction === 'to_user') {
        // The judge also fires the sound and the toast; muted and already-on-screen messages do not count.
        const counts = onArrival ? onArrival(t, msg) : activeAppId !== appId;
        if (counts) t.unread++;
        else if (onScreen(appId)) sendRead(t);
    }
    keep(s.userId, t);
    emit();
}

/** `app:dm_message_update`: the bot changed one of its messages (a button's answer, an edited reply). */
export async function handleAppDmUpdate(data: unknown): Promise<void> {
    const s = appsSession();
    const o = rec(data);
    const appId = lower(o?.application_id);
    const w = parseWire(data);
    if (!s || !appId || !w || w.direction !== 'to_user' || !appDmsUsable()) return;
    settleAnswered(lower(o?.interaction_id), w.id);
    const t = thread(appId);
    if (!t.dmId) t.dmId = lower(o?.channel_id);
    if (!t.messages.length && t.dmId) t.messages = loadKept(s.userId, t.dmId);
    const have = t.messages.find((m) => m.id === w.id);
    if (have?.rev === revOf(w) || (t.dmId && goneIds(s.userId, t.dmId).has(w.id))) return;
    try { Object.assign(t, await profile(appId)); } catch { /* keep what we have */ }
    await takeIn(t, w, !!have);
    keep(s.userId, t);
    emit();
}

/** `app:dm_message_delete`: the bot removed one of its messages. */
export function handleAppDmDelete(data: unknown): void {
    const o = rec(data);
    const appId = lower(o?.application_id);
    const id = lower(o?.id);
    if (appId && id) removeAppDmMessages(appId, [id]);
}

export function markAppDmRead(appId: string): void {
    const t = threads.get(appId.toLowerCase());
    if (t && t.unread) { t.unread = 0; sendRead(t); emit(); }
}

export function resetAppDms(): void {
    for (const h of pendingRead.values()) clearTimeout(h);
    pendingRead.clear();
    threads.clear();
    profileCache.clear();
    ownIds = null;
    activeAppDm = null;
    emit();
}

// Signing out / bots switched off clears everything held in memory.
subscribeApps(() => { if (!appsSession()) resetAppDms(); });

export function __resetAppDmsForTests(): void {
    resetAppDms();
}

// ── which bot DM is on screen (Dashboard shows that chat) ─────────────

export const OPEN_APP_DM_EVENT = 'cipherline:open-app-dm';
let activeAppDm: string | null = null;
export const activeAppDmId = (): string | null => activeAppDm;
export function setActiveAppDm(appId: string | null): void {
    const v = appId ? appId.toLowerCase() : null;
    if (v === activeAppDm) return;
    activeAppDm = v;
    if (v) markAppDmRead(v);
    emit();
}
/** Any surface (a bot's name, Server settings → Apps) asks the Dashboard to show the DM with a bot. */
export function requestOpenAppDm(appId: string, name?: string): void {
    window.dispatchEvent(new CustomEvent(OPEN_APP_DM_EVENT, { detail: { appId, name } }));
}
