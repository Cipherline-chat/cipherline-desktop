/**
 * `miniapp:*` WebSocket pushes (contract §7.7, §11.5), routed to whoever is listening. The realtime hook calls
 * `dispatchMiniappWs(type, payload)` for every event whose type starts with `miniapp:`; open app views and the
 * "Running now" list subscribe here. Payloads are validated before anything acts on them.
 */
import { miniappsStore } from '../store';
import { invalidateInstall } from './installData';
import { facesChanged } from './roomFaces';
import { miniappsHost } from '../host';
import type { NewsPush } from '../marks/store';
import { Miniapps } from '@cipherline/shared';
import { setAbilitiesOff } from '../abilities/off';
import type { AbilityPush } from '../abilities/types';

import type { EventRow } from '../api';
import type { InboxPush } from './inbox';
import type { TopicPush } from './topics';

/** `miniapp:event` as P2 pushes it: `sealed` is the same row shape `GET .../events` answers (author = MEMBER id). */
export interface WsEventPush { install_id: string; session_id: string; seq: number; row: EventRow }

type EventListener = (e: WsEventPush) => void;
type SessionListener = (installId: string) => void;

const eventListeners = new Map<string, Set<EventListener>>();
const sessionListeners = new Set<SessionListener>();
const filesListeners = new Set<SessionListener>();
const noticeListeners = new Set<() => void>();
const newsListeners = new Set<(p: NewsPush) => void>();
const verifyListeners = new Set<SessionListener>();
const installListeners = new Set<SessionListener>();
const topicListeners = new Set<(installId: string, p: TopicPush) => void>();
const inboxListeners = new Set<(installId: string, p: InboxPush) => void>();
const webListeners = new Set<SessionListener>();
const abilityListeners = new Set<(p: AbilityPush) => void>();

/** `miniapp:here` (contract §20.1): who has this session open. Ids are MEMBER ids. */
export interface HerePush { install_id: string; session_id: string; users: string[]; count: number; empty_since?: string | null }
/** `miniapp:room` (contract §19.2): a room this member is in changed, or is over. */
export interface RoomPush { install_id: string; session_id: string; ended: boolean }
const hereListeners = new Set<(p: HerePush) => void>();
const roomListeners = new Set<(p: RoomPush) => void>();
const roomsListeners = new Set<SessionListener>();
const updatesListeners = new Set<(serverId: string) => void>();
/** Somebody changed automatic updates, or an app updated (contract §29): sent to the people who manage apps. */
export function onAppUpdatesChanged(l: (serverId: string) => void): () => void {
    updatesListeners.add(l);
    return () => { updatesListeners.delete(l); };
}

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;

/** Returns true when the event was a miniapp event (handled or dropped as malformed). */
export function dispatchMiniappWs(type: string, payload: unknown): boolean {
    if (!type.startsWith('miniapp:')) return false;
    const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    switch (type) {
        case 'miniapp:event': {
            const sealed = (p.sealed && typeof p.sealed === 'object' ? p.sealed : {}) as Record<string, unknown>;
            if (!isId(p.install_id) || !isId(p.session_id) || typeof p.seq !== 'number' || !Number.isSafeInteger(p.seq)) return true;
            if (!isId(sealed.author_user_id) || !isId(sealed.author_device_id) || !isId(sealed.client_event_id) || typeof sealed.epoch !== 'number'
                || typeof sealed.nonce !== 'string' || typeof sealed.ct !== 'string' || typeof sealed.sig !== 'string') return true;
            const e: WsEventPush = { install_id: p.install_id, session_id: p.session_id, seq: p.seq, row: { ...(sealed as unknown as EventRow), seq: p.seq } };
            for (const l of eventListeners.get(e.session_id) ?? []) l(e);
            return true;
        }
        case 'miniapp:topic':
        case 'miniapp:topic_redacted':
        case 'miniapp:topic_removed': {
            const push = topicPush(type, p);
            if (push && isId(p.install_id)) for (const l of topicListeners) l(p.install_id, push);
            return true;
        }
        case 'miniapp:inbox': {
            const what = p.what;
            if (!isId(p.install_id) || !(what === 'new' || what === 'status' || what === 'deleted' || what === 'config' || what === 'readers')) return true;
            const push: InboxPush = { box: isId(p.box) ? p.box : null, ids: Array.isArray(p.ids) ? p.ids.filter(isId).slice(0, 100) : [], what };
            for (const l of inboxListeners) l(p.install_id, push);
            return true;
        }
        case 'miniapp:abilities':
            // Cipherline switched an ability off or on again (§31): open apps are told through the off list.
            setAbilitiesOff(p.off);
            return true;
        case 'miniapp:ability': {
            // Every server push meant for an ability comes through here (§31); what is in `data` is the ability's to check.
            const data = p.data;
            if (!isId(p.install_id) || !Miniapps.isAbilityName(p.ability) || typeof p.what !== 'string' || p.what.length > 32
                || !data || typeof data !== 'object' || Array.isArray(data)) return true;
            const push: AbilityPush = { install_id: p.install_id, ability: p.ability, what: p.what, data: data as Record<string, unknown> };
            for (const l of abilityListeners) l(push);
            return true;
        }
        case 'miniapp:here': {
            if (!isId(p.install_id) || !isId(p.session_id) || !Array.isArray(p.users) || typeof p.count !== 'number' || !Number.isSafeInteger(p.count) || p.count < 0) return true;
            const push: HerePush = {
                install_id: p.install_id, session_id: p.session_id, users: p.users.filter(isId).slice(0, 200), count: p.count,
                ...(p.empty_since === null || typeof p.empty_since === 'string' ? { empty_since: p.empty_since } : {}),
            };
            for (const l of hereListeners) l(push);
            return true;
        }
        case 'miniapp:room':
            if (isId(p.install_id) && isId(p.session_id)) for (const l of roomListeners) l({ install_id: p.install_id, session_id: p.session_id, ended: p.ended === true });
            return true;
        case 'miniapp:faces':
            if (isId(p.server_id)) facesChanged(p.server_id, typeof p.spread_ms === 'number' && Number.isFinite(p.spread_ms) ? p.spread_ms : 0);
            return true;
        case 'miniapp:rooms':
            if (isId(p.install_id)) spreadRooms(p.install_id, p.spread_ms);
            return true;
        case 'miniapp:files':
            // The shelf changed (a file was added or removed): the open apps with `files` get `files.changed`.
            if (isId(p.install_id)) for (const l of filesListeners) l(p.install_id);
            if (isId(p.install_id)) for (const l of sessionListeners) l(p.install_id);
            return true;
        case 'miniapp:web':
            // The web slot's site list changed, or Cipherline switched a site off (contract §9.7).
            if (isId(p.install_id)) for (const l of webListeners) l(p.install_id);
            return true;
        case 'miniapp:session':
        case 'miniapp:snapshot':
            if (isId(p.install_id)) for (const l of sessionListeners) l(p.install_id);
            return true;
        case 'miniapp:notice':
            // A sealed app notification is waiting; the words are fetched and opened by the listener.
            for (const l of noticeListeners) l();
            return true;
        case 'miniapp:news':
            // §25: something new in an app. Ids and a time, nothing else.
            if (isId(p.server_id) && isId(p.channel_id) && isId(p.install_id) && isId(p.news_id) && typeof p.at === 'string' && Number.isFinite(Date.parse(p.at))) {
                for (const l of newsListeners) l({ server_id: p.server_id, channel_id: p.channel_id, install_id: p.install_id, news_id: p.news_id, at: p.at });
            }
            return true;
        case 'miniapp:verify':
            // Something about this member's check, the team's lists or the settings changed (contract §18.3, §28.1). The open app asks
            // again, at a random moment within the time the server names when many were told.
            if (isId(p.install_id)) spreadVerify(p.install_id, p.spread_ms);
            return true;
        case 'miniapp:updates':
            if (isId(p.server_id)) for (const l of updatesListeners) l(p.server_id);
            return true;
        case 'miniapp:reset':
            // A manager emptied the app's data: close its open frames so the next open starts from the (now empty) log.
            if (isId(p.install_id)) { miniappsStore.close(p.install_id); invalidateInstall(p.install_id); for (const l of filesListeners) l(p.install_id); for (const l of sessionListeners) l(p.install_id); }
            return true;
        case 'miniapp:actions':
        case 'miniapp:install':
            if (isId(p.install_id)) { invalidateInstall(p.install_id); for (const l of sessionListeners) l(p.install_id); for (const l of installListeners) l(p.install_id); }
            return true;
        case 'miniapp:disabled':
            // Kill switch (M11, contract §11.5). With a release id that build is revoked: the platform host refuses it from now
            // on, even from its cache. Without one the whole app was switched off, which can be undone: close it, keep nothing.
            if (isId(p.app_id)) {
                const releaseId = isId(p.release_id) ? p.release_id : null;
                if (releaseId) void miniappsHost()?.revoke(releaseId).catch(() => { /* still closed below */ });
                const { inSmallWindow } = miniappsStore.disableApp(p.app_id, releaseId);
                for (const l of offListeners) l({ appId: p.app_id, releaseId, inSmallWindow });
            }
            invalidateInstall();
            return true;
        default:
            return true;
    }
}

export interface AppOff { appId: string; releaseId: string | null; inSmallWindow: boolean }
const offListeners = new Set<(off: AppOff) => void>();
/** An app (or one build of it) was just turned off: for what is not a view in the store (the settings page, a message). */
export function onAppOff(l: (off: AppOff) => void): () => void {
    offListeners.add(l);
    return () => { offListeners.delete(l); };
}

export function onSessionEvents(sessionId: string, l: EventListener): () => void {
    let set = eventListeners.get(sessionId);
    if (!set) { set = new Set(); eventListeners.set(sessionId, set); }
    set.add(l);
    return () => { set!.delete(l); if (!set!.size) eventListeners.delete(sessionId); };
}

export function onSessionsChanged(l: SessionListener): () => void {
    sessionListeners.add(l);
    return () => { sessionListeners.delete(l); };
}

export function onNotice(l: () => void): () => void {
    noticeListeners.add(l);
    return () => { noticeListeners.delete(l); };
}

export function onNews(l: (p: NewsPush) => void): () => void {
    newsListeners.add(l);
    return () => { newsListeners.delete(l); };
}

export function onVerifyChanged(l: SessionListener): () => void {
    verifyListeners.add(l);
    return () => { verifyListeners.delete(l); };
}
const verifyWaiting = new Set<string>();
function spreadVerify(installId: string, spread: unknown): void {
    const ms = typeof spread === 'number' && spread > 0 ? Math.random() * Math.min(spread, 30_000) : 0;
    const tell = () => { for (const l of verifyListeners) l(installId); };
    if (ms < 50) { tell(); return; }
    if (verifyWaiting.has(installId)) return; // the question already coming sees this change too
    verifyWaiting.add(installId);
    setTimeout(() => { verifyWaiting.delete(installId); tell(); }, ms);
}
/** One open app: what was pushed for it, and once after a reconnect (whatever was said meanwhile was missed). */
export function watchVerify(installId: string, changed: () => void): () => void {
    const off = onVerifyChanged((id) => { if (id === installId) changed(); });
    window.addEventListener('cipherline:ws-connected', changed);
    return () => { off(); window.removeEventListener('cipherline:ws-connected', changed); };
}

/** An admin changed the app's settings, version or who may do what: an open app re-reads `me` (contract §5.4). */
export function onInstallChanged(l: SessionListener): () => void {
    installListeners.add(l);
    return () => { installListeners.delete(l); };
}

export function onFilesChanged(l: SessionListener): () => void {
    filesListeners.add(l);
    return () => { filesListeners.delete(l); };
}

/** The shape of a topic push; what is inside is checked when it is opened (signatures, flags, redactions). */
function topicPush(type: string, p: Record<string, unknown>): TopicPush | null {
    const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
    const row = obj(p.row);
    const topicId = isId(p.topic_id) ? p.topic_id : row && isId(row.topic_id) ? row.topic_id : null;
    if (!topicId) return null;
    const kind = type === 'miniapp:topic' ? 'event' : type === 'miniapp:topic_redacted' ? 'redacted' : 'removed';
    const event = obj(p.event);
    const authors = obj(p.authors);
    return {
        kind, topic_id: topicId,
        ...(row && row.topic_id === topicId ? { row: row as unknown as TopicPush['row'] } : {}),
        ...(event && Number.isSafeInteger(event.seq) ? { event: event as unknown as TopicPush['event'] } : {}),
        ...(Array.isArray(p.seqs) ? { seqs: p.seqs.filter((x): x is number => Number.isSafeInteger(x)).slice(0, 5000) } : {}),
        ...(authors ? { authors: authors as unknown as TopicPush['authors'] } : {}),
    };
}

export function onTopicPush(l: (installId: string, p: TopicPush) => void): () => void {
    topicListeners.add(l);
    return () => { topicListeners.delete(l); };
}

export function onInboxPush(l: (installId: string, p: InboxPush) => void): () => void {
    inboxListeners.add(l);
    return () => { inboxListeners.delete(l); };
}

export function onHerePush(l: (p: HerePush) => void): () => void {
    hereListeners.add(l);
    return () => { hereListeners.delete(l); };
}

export function onRoomPush(l: (p: RoomPush) => void): () => void {
    roomListeners.add(l);
    return () => { roomListeners.delete(l); };
}

/** Everybody with the app open hears this at once: ask again at a random moment within the time the server names (contract 20.2). */
const roomsWaiting = new Set<string>();
function spreadRooms(installId: string, spread: unknown): void {
    if (roomsWaiting.has(installId)) return; // the read already coming sees this change too
    const ms = typeof spread === 'number' && spread > 0 ? Math.random() * Math.min(spread, 120_000) : 0;
    const tell = () => { roomsWaiting.delete(installId); for (const l of roomsListeners) l(installId); };
    if (ms < 50) { tell(); return; }
    roomsWaiting.add(installId);
    setTimeout(tell, ms);
}
export function onRoomsPush(l: SessionListener): () => void {
    roomsListeners.add(l);
    return () => { roomsListeners.delete(l); };
}

export function onWebSitesChanged(l: SessionListener): () => void {
    webListeners.add(l);
    return () => { webListeners.delete(l); };
}

export function onAbilityPush(l: (p: AbilityPush) => void): () => void {
    abilityListeners.add(l);
    return () => { abilityListeners.delete(l); };
}
