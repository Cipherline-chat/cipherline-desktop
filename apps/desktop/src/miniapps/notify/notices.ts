/**
 * App notifications on this device (contract §17.1): sealing what an app sends, and opening and showing what arrives.
 * The server carries sealed bytes and knows who, to whom and in which app; the words exist only here.
 */
import { Miniapps } from '@cipherline/shared';
import { MiniappsApiError, miniappsApi, type NoticeRow } from '../api';
import { MiniappError, type AppUserId } from '../contract';
import type { MiniappsPlatformHost } from '../host';
import { askForAppKey, openRecord, sealHere, type RecordScope } from '../runtime/records';

// ── sending (the `notify.send` bridge method) ───────────────────────────────

export interface NotifyRequest { to: AppUserId[]; text: string; open?: unknown; direct?: boolean; tag?: string }

export async function sendNotice(scope: RecordScope, req: NotifyRequest): Promise<void> {
    const body = { text: req.text, ...(req.open !== undefined ? { open: req.open } : {}), ...(req.tag ? { tag: req.tag } : {}) };
    // A notice belongs to the install, not to whichever game or session the view is in.
    const { client_event_id, ...sealed } = await sealHere({ ...scope, sessionId: scope.installId }, 'notice', 'notice', body, crypto.randomUUID());
    try {
        await miniappsApi.sendNotice(scope.token, scope.installId, { ...sealed, client_id: client_event_id, to: req.to, direct: req.direct !== false });
    } catch (e) {
        const status = e instanceof MiniappsApiError ? e.status : null;
        if (status === 429) throw new MiniappError('MINIAPP_RATE_LIMITED', 'too many notifications');
        if (status === 403) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'notifications are not allowed here');
        if (status === 404 || status === 503) throw new MiniappError('MINIAPP_UNSUPPORTED', 'notifications are not available');
        throw new MiniappError('MINIAPP_OFFLINE', 'the notification was not sent');
    }
}

// ── receiving ───────────────────────────────────────────────────────────────

export interface NoticeShown {
    installId: string; serverId: string; channelId: string; appName: string;
    senderUserId: string; senderName: string; text: string; direct: boolean;
}

export interface NoticeInboxDeps {
    token: () => string | null;
    host: () => MiniappsPlatformHost | null;
    /** Raise it through the app's ordinary notification path (Do Not Disturb, preview setting and sounds apply there). */
    show: (n: NoticeShown) => void;
    /** The app is on screen in a focused window: there is nothing to tell. */
    watching: (installId: string) => boolean;
    api?: Pick<typeof miniappsApi, 'notices' | 'noticesSeen'>;
    open?: typeof openRecord;
}

/** After a restart or a long gap: the newest one of each app, this many apps at most. Live: this many at once. */
const CATCH_UP_APPS = 3;
const LIVE_BURST = 5;
// eslint-disable-next-line no-control-regex -- removing them is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

export interface NoticeInbox {
    /** Fetch and show what is waiting. `catchUp` = the first look after starting or reconnecting. */
    refresh: (catchUp?: boolean) => Promise<void>;
    /** What a click on the toast of this app channel should hand the app (its `open` event); read once. */
    takeClick: (channelId: string) => { installId: string; serverId: string; payload: string | null } | null;
}

export function createNoticeInbox(d: NoticeInboxDeps): NoticeInbox {
    const api = d.api ?? miniappsApi;
    const open = d.open ?? openRecord;
    const handled = new Set<string>();
    const clicks = new Map<string, { installId: string; serverId: string; payload: string | null }>();
    let running: Promise<void> | null = null;
    let again = false;

    /** null = never showable; 'later' = the channel's key has not arrived yet. */
    async function read(token: string, host: MiniappsPlatformHost, n: NoticeRow): Promise<{ text: string; payload: string | null } | null | 'later'> {
        const scope: RecordScope = { token, host, installId: n.install_id, channelId: n.channel_id, sessionId: n.install_id };
        const rec = { seq: 0, author: n.author_app_user_id, sealed: { ...n, client_event_id: n.client_id } };
        let o = await open(scope, rec, 'notice');
        if (!o.ok && o.reason === 'no_key') {
            await askForAppKey(n.channel_id);
            o = await open(scope, rec, 'notice');
            if (!o.ok && o.reason === 'no_key') return 'later';
        }
        if (!o.ok || o.type !== 'notice') return null;
        // Whoever sent it may run a changed client: the limits are applied again here.
        const body = (o.body ?? {}) as { text?: unknown; open?: unknown };
        if (typeof body.text !== 'string') return null;
        const text = Miniapps.sanitizeOutbound(body.text.replace(CONTROL, ' ').trim()).slice(0, Miniapps.MiniappLimits.NOTIFY_TEXT_MAX);
        if (!text) return null;
        let payload: string | null = null;
        if (body.open !== undefined) {
            const json = JSON.stringify(Miniapps.sanitizeOutbound(body.open));
            if (json && json.length <= Miniapps.MiniappLimits.NOTIFY_OPEN_BYTES) payload = json;
        }
        return { text, payload };
    }

    async function once(catchUp: boolean): Promise<void> {
        const token = d.token();
        const host = d.host();
        if (!token || !host) return;
        let rows: NoticeRow[];
        try { ({ notices: rows } = await api.notices(token)); } catch { return; }
        const fresh = rows.filter(n => !handled.has(n.notice_id));
        if (!fresh.length) return;
        // The server answers newest first.
        const show = new Set<NoticeRow>();
        const apps = new Set<string>();
        for (const n of fresh) {
            if (catchUp ? apps.has(n.install_id) || apps.size >= CATCH_UP_APPS : show.size >= LIVE_BURST) continue;
            apps.add(n.install_id);
            show.add(n);
        }
        const done: string[] = [];
        for (const n of [...fresh].reverse()) {
            if (!show.has(n) || d.watching(n.install_id)) { done.push(n.notice_id); continue; }
            const r = await read(token, host, n);
            if (r === 'later') continue;
            done.push(n.notice_id);
            if (!r) continue;
            clicks.set(n.channel_id, { installId: n.install_id, serverId: n.server_id, payload: r.payload });
            d.show({
                installId: n.install_id, serverId: n.server_id, channelId: n.channel_id, appName: n.app_name,
                senderUserId: n.author_user_id, senderName: n.author_name.replace(CONTROL, ' ').trim(), text: r.text, direct: n.direct,
            });
        }
        for (const id of done) handled.add(id);
        if (handled.size > 2000) handled.clear();
        if (done.length) await api.noticesSeen(token, done.slice(0, 100)).catch(() => { /* asked again next time; `handled` keeps them quiet */ });
    }

    return {
        refresh(catchUp = false) {
            if (running) { again = true; return running; }
            running = (async () => {
                try {
                    do { again = false; await once(catchUp); catchUp = false; } while (again);
                } finally { running = null; }
            })();
            return running;
        },
        takeClick(channelId) {
            const c = clicks.get(channelId) ?? null;
            clicks.delete(channelId);
            return c;
        },
    };
}
