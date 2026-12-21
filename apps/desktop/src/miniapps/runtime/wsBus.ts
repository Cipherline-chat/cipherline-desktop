/**
 * `miniapp:*` WebSocket pushes (contract §7.7, §11.5), routed to whoever is listening. The realtime hook calls
 * `dispatchMiniappWs(type, payload)` for every event whose type starts with `miniapp:`; open app views and the
 * "Running now" list subscribe here. Payloads are validated before anything acts on them.
 */
import { miniappsStore } from '../store';
import { invalidateInstall } from './installData';
import { miniappsHost } from '../host';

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
const verifyListeners = new Set<SessionListener>();
const installListeners = new Set<SessionListener>();
const topicListeners = new Set<(installId: string, p: TopicPush) => void>();
const inboxListeners = new Set<(installId: string, p: InboxPush) => void>();
const webListeners = new Set<SessionListener>();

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
        case 'miniapp:verify':
            // Something about this member's check changed, or the team's list did (contract §18.3). The open app asks again.
            if (isId(p.install_id)) for (const l of verifyListeners) l(p.install_id);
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
            // Kill switch (M11): close every frame of the app (or of the release's app) at once.
            if (isId(p.app_id)) {
                // The platform host refuses the release from now on, even from its cache (contract §11.5).
                const host = miniappsHost();
                for (const v of Object.values(miniappsStore.get().views)) if (v.appId === p.app_id) void host?.revoke(v.releaseId).catch(() => { /* still closed below */ });
                miniappsStore.disableApp(p.app_id);
            }
            invalidateInstall();
            return true;
        default:
            return true;
    }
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

export function onVerifyChanged(l: SessionListener): () => void {
    verifyListeners.add(l);
    return () => { verifyListeners.delete(l); };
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

export function onWebSitesChanged(l: SessionListener): () => void {
    webListeners.add(l);
    return () => { webListeners.delete(l); };
}
