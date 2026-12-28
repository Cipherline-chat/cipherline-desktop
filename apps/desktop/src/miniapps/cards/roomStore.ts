/**
 * The rooms behind invite cards and links in chat (contract §19.4): one shared, short-lived copy per room so twenty
 * cards for the same room ask once, and the one way to join and open a room from outside the app.
 *
 * A copy is refreshed only while a card for it is on screen (at most every `ROOM_REFRESH_MS`) and at once on
 * `miniapp:room`. Nothing here runs for a message nobody scrolled to.
 */
import { Miniapps } from '@cipherline/shared';
import { t } from '../../i18n';
import { peekRoster } from '../../utils/serverRosterCache';
import { miniappsApi, MiniappsApiError, isWithdrawn, roomOver, type RoomRow } from '../api';
import { miniappsHost } from '../host';
import { mentionsLinks } from '../mentions/host';
import { installRunsHere } from '../platforms';
import { invalidateInstall, loadInstall } from '../runtime/installData';
import { ensureProfiles, memberProfile, miniappsIdentity } from '../runtime/records';
import { openRoomCard, type RoomCard } from '../runtime/rooms';
import { onRoomPush } from '../runtime/wsBus';
import { openMiniapp } from './openMiniapp';
import { asksBefore, GAME_APPS, mayTakeTable } from '../rooms/oneTable';
import { withdrawnText } from '../ui/appErrText';

export const ROOM_REFRESH_MS = 20_000;
/** A copy older than this is not shown again before the room was read. */
const OLD_MS = 60_000;

export type RoomWhy = 'full' | 'ended' | 'removed' | 'stale' | 'noaccess' | 'off' | 'withdrawn' | 'failed';

export const roomWhyText = (why: RoomWhy): string => ({
    full: t('This room is full.'),
    ended: t('This room has closed.'),
    removed: t('You were removed from this room.'),
    stale: t('This invite no longer works. Ask for a new one.'),
    noaccess: t('You can\'t open this app in its server.'),
    off: t('This app has been turned off.'),
    withdrawn: withdrawnText(),
    failed: t('That did not work. Try again.'),
}[why]);

export interface RoomView {
    status: 'loading' | 'live' | 'ended' | 'stale' | 'noaccess' | 'off' | 'withdrawn' | 'unavailable';
    row: RoomRow | null;
    card: RoomCard | null;
    /** Learned from a refused join: the server does not say it on a read. */
    removed: boolean;
}

export interface RoomRef { token: string; installId: string; serverId: string | null; room: string; code: string }

const LOADING: RoomView = { status: 'loading', row: null, card: null, removed: false };
interface Entry { view: RoomView; at: number; /** When `view` was last known to be so; 0 = it has changed since. */ known: number; inflight: Promise<void> | null; again: boolean; listeners: Set<() => void>; ref: RoomRef }
const entries = new Map<string, Entry>();
const ENTRIES_MAX = 200;
let unsubscribe: (() => void) | null = null;

export function _resetRoomStoreForTests(): void { entries.clear(); unsubscribe?.(); unsubscribe = null; }

const keyOf = (r: RoomRef) => `${miniappsIdentity()?.userId ?? ''}/${r.installId}/${r.room}/${r.code}`;

function entry(ref: RoomRef): Entry {
    const key = keyOf(ref);
    let e = entries.get(key);
    if (!e) {
        if (entries.size >= ENTRIES_MAX) {
            for (const [k, v] of entries) { if (!v.listeners.size) { entries.delete(k); break; } }
        }
        entries.set(key, e = { view: LOADING, at: 0, known: 0, inflight: null, again: false, listeners: new Set(), ref });
    }
    e.ref = ref;
    unsubscribe ??= onRoomPush((p) => {
        for (const x of entries.values()) {
            if (x.ref.room !== p.session_id) continue;
            x.at = 0; x.known = 0;
            // A card on screen reads it now; the others when they are next seen.
            if (x.listeners.size) void refreshRoom(x.ref, 0);
        }
    });
    return e;
}

const set = (e: Entry, view: RoomView) => { e.view = view; for (const l of [...e.listeners]) l(); };

export const roomView = (ref: RoomRef): RoomView => entries.get(keyOf(ref))?.view ?? LOADING;

export function subscribeRoom(ref: RoomRef, listener: () => void): () => void {
    const e = entry(ref);
    // Coming back to a card: what it said before is not shown as if it were still so ("not started yet" over a finished game).
    if (!e.listeners.size && e.view.status === 'live' && Date.now() - e.known > OLD_MS) e.view = { ...LOADING, removed: e.view.removed };
    e.listeners.add(listener);
    return () => { e.listeners.delete(listener); };
}

/** The app's channel, which sealing and opening a room card are bound to. */
async function channelOf(token: string, installId: string): Promise<string> {
    return mentionsLinks()?.findApp?.(installId)?.channelId ?? (await loadInstall(token, installId)).me.channel_id;
}

/** The key for the app's own card can come seconds later (just after Cipherline started): looked at again soon, not only at the next refresh. */
const CARD_AGAIN_MS = [1_500, 3_000, 6_000];
async function openLater(e: Entry, r: RoomRow, again: () => Promise<RoomCard | null>): Promise<void> {
    for (const ms of CARD_AGAIN_MS) {
        await new Promise(res => setTimeout(res, ms));
        if (e.view.row !== r || !e.listeners.size) return; // read again since, or nobody is looking
        const card = await again();
        if (e.view.row !== r) return;
        if (card) { set(e, { ...e.view, card }); return; }
    }
}

/**
 * What a room's card says under its name. The message was written when the invite was sent ("needs one more"): once the
 * room can be read, only what the room says now is shown, and nothing until that can be opened.
 */
export function roomLine(view: RoomView, inMessage: string, canOpen: boolean): string {
    if (view.status !== 'live' && view.status !== 'loading' && view.status !== 'unavailable') return '';
    if (view.card) return view.card.subtitle ?? '';
    return view.status === 'unavailable' || !canOpen ? inMessage : '';
}

const codeOf = (e: unknown) => (e instanceof MiniappsApiError ? e.code : '');
const statusOf = (e: unknown) => (e instanceof MiniappsApiError ? e.status : null);

/**
 * What stands in the way when the app itself is asked, fresh: the server answers a room somebody may not see and a room that
 * is not there alike, so "no longer works" is only said once the app is known to be this member's to open. Null = it is.
 */
async function appRefusal(token: string, installId: string): Promise<'noaccess' | 'off' | 'withdrawn' | 'failed' | null> {
    invalidateInstall(installId);
    try { await loadInstall(token, installId); return null; } catch (err) {
        const status = statusOf(err);
        return isWithdrawn(err) ? 'withdrawn' : codeOf(err) === 'MINIAPP_DISABLED' || status === 410 ? 'off' : status === 403 || status === 404 ? 'noaccess' : 'failed';
    }
}

async function read(e: Entry): Promise<void> {
    const { token, installId, serverId, room, code } = e.ref;
    try {
        const r = await miniappsApi.room(token, room, code);
        if (roomOver(r)) { set(e, { ...e.view, status: 'ended', row: null }); return; }
        if (r.install_id !== installId) { set(e, { ...e.view, status: 'stale', row: null }); return; }
        const host = miniappsHost(); // null in a build that cannot open apps: the card shows its first picture
        // Who is there and the button at once: opening the app's own card may have to wait for a key.
        e.known = Date.now();
        set(e, { status: 'live', row: r, card: e.view.card, removed: e.view.removed && r.me === 'none' });
        if (host && r.card) {
            const scope = { token, host, installId, channelId: await channelOf(token, installId), sessionId: room };
            const card = await openRoomCard(scope, r.card);
            if (card) set(e, { ...e.view, card });
            else void openLater(e, r, () => openRoomCard(scope, r.card));
        }
        const roster = peekRoster(serverId);
        const unknown = r.faces.filter(u => !roster?.members.some(m => m.user_id === u));
        if (unknown.length) {
            await ensureProfiles(token, installId, unknown).catch(() => { /* drawn without a picture */ });
            set(e, { ...e.view });
        }
    } catch (err) {
        const status = statusOf(err);
        // 410 is the app being turned off; a room that is over answers in the body, or with its own code.
        if (codeOf(err) === 'MINIAPP_ROOM_ENDED') { set(e, { ...e.view, status: 'ended', row: null }); return; }
        const app = status === 404 || status === 403 || status === 410 ? await appRefusal(token, installId) : 'failed';
        if (app === 'noaccess' || app === 'off' || app === 'withdrawn') set(e, { ...e.view, status: app, row: null });
        else if (app === null && status !== 410) set(e, { ...e.view, status: 'stale', row: null });
        // A passing failure keeps what was already shown.
        else if (e.view.status !== 'live') set(e, { ...e.view, status: 'unavailable' });
    }
}

/** Reads the room unless the copy is younger than `maxAgeMs`. Concurrent callers share one request. */
export function refreshRoom(ref: RoomRef, maxAgeMs = ROOM_REFRESH_MS): Promise<void> {
    const e = entry(ref);
    if (e.inflight) {
        // A forced read (a push) may have raced the one in flight: read once more after it.
        if (maxAgeMs === 0) e.again = true;
        return e.inflight;
    }
    if (e.at && Date.now() - e.at < maxAgeMs) return Promise.resolve();
    e.inflight = (async () => {
        do { e.again = false; e.at = Date.now(); await read(e); } while (e.again);
    })().finally(() => { e.inflight = null; });
    return e.inflight;
}

/** The picture id of one of a room's faces, from what this device already holds. */
export function faceAvatar(serverId: string | null, installId: string, userId: string): string | null {
    return peekRoster(serverId)?.members.find(m => m.user_id === userId)?.avatar_url
        ?? mentionsLinks()?.friends?.().find(f => f.userId === userId)?.avatarId
        ?? memberProfile(installId, userId)?.avatar_url
        ?? null;
}

/** One table per person across the games (rooms/oneTable.ts): asked before a card or link walks me into one. */
async function mayJoinAsPlayer(ref: RoomRef, serverId: string, appId: string | undefined, row: RoomRow): Promise<boolean> {
    const { token, installId } = ref;
    if (!appId || !GAME_APPS.has(appId)) return true;
    const host = miniappsHost();
    const card = host && row.card ? await openRoomCard({ token, host, installId, channelId: await channelOf(token, installId), sessionId: ref.room }, row.card) : null;
    return !asksBefore('join', card?.data) || mayTakeTable({ token, serverId, installId, how: 'join' });
}

/**
 * Joins (when not already in it) and opens the app in that room. Null = opened; otherwise why not. Only a click gets
 * here.
 */
export async function joinAndOpenRoom(ref: RoomRef): Promise<RoomWhy | null> {
    const { token, installId, room, code } = ref;
    const serverId = mentionsLinks()?.findApp?.(installId)?.serverId ?? ref.serverId;
    if (!serverId) return 'failed';
    // A phone app: no place is taken for this computer. It opens on the screen that says so.
    if (!installRunsHere(installId)) { openMiniapp(serverId, installId, null); return null; }
    const fail = (why: RoomWhy): RoomWhy => {
        const e = entry(ref);
        if (why === 'removed') set(e, { ...e.view, removed: true });
        e.at = 0;
        if (why !== 'failed') void refreshRoom(ref, 0);
        return why;
    };
    // May this member open the app at all.
    let appId: string | undefined;
    try { appId = (await loadInstall(token, installId))?.me.app_id; } catch (err) {
        const status = statusOf(err);
        return fail(isWithdrawn(err) ? 'withdrawn' : codeOf(err) === 'MINIAPP_DISABLED' || status === 410 ? 'off' : status === 403 || status === 404 ? 'noaccess' : 'failed');
    }
    try {
        const r = await miniappsApi.room(token, room, code);
        if (roomOver(r)) return fail('ended');
        if (r.install_id !== installId) return fail('stale');
        if (r.me === 'none') {
            if (!await mayJoinAsPlayer(ref, serverId, appId, r)) return null; // the member chose to stay: nothing to say
            await miniappsApi.joinRoom(token, room, code);
        }
    } catch (err) {
        const status = statusOf(err);
        if (codeOf(err) === 'MINIAPP_ROOM_FULL') return fail('full');
        if (codeOf(err) === 'MINIAPP_ROOM_ENDED') return fail('ended');
        if (codeOf(err) === 'MINIAPP_ROOM_CLOSED') {
            // Refused with a code the read accepted: removed from the room. A code the read now refuses: replaced.
            const still = await miniappsApi.room(token, room, code).then(() => true, () => false);
            return fail(still ? 'removed' : 'stale');
        }
        if (status !== 404 && status !== 403 && status !== 410) return fail('failed');
        return fail(await appRefusal(token, installId) ?? (status === 404 ? 'stale' : 'failed'));
    }
    if (!openMiniapp(serverId, installId, null, room)) return 'failed';
    void refreshRoom(ref, 0);
    return null;
}

/** The room invite a card, link or notification payload carries, or null. */
export const roomInviteOf = (payload: unknown): Miniapps.RoomInvite | null => Miniapps.parseRoomInvite(payload);
