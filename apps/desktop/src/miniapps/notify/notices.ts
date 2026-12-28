/**
 * App notifications on this device (contract §17.1): sealing what an app sends, and opening and showing what arrives.
 * The server carries sealed bytes and knows who, to whom and in which app; the words exist only here.
 */
import { Miniapps } from '@cipherline/shared';
import { MiniappsApiError, miniappsApi, type NoticeRow } from '../api';
import { MiniappError, type AppUserId } from '../contract';
import type { MiniappsPlatformHost } from '../host';
import { askForAppKey, openRecord, sealHere, type RecordScope } from '../runtime/records';
import { firstOfTag } from './reminders';
import type { NoticeAbout, Verdict } from './looking';

// ── sending (the `notify.send` bridge method) ───────────────────────────────

export interface NotifyRequest { to: AppUserId[]; text: string; open?: unknown; direct?: boolean; tag?: string; about?: string; box?: string }

export async function sendNotice(scope: RecordScope, req: NotifyRequest): Promise<void> {
    // `at`: the room (or game) the sender is in, sealed with the rest. Somebody who has the app open elsewhere cannot see it.
    const at = scope.sessionId !== scope.installId ? { at: scope.sessionId } : {};
    const body = { text: req.text, ...at, ...(req.open !== undefined ? { open: req.open } : {}), ...(req.tag ? { tag: req.tag } : {}), ...(req.about ? { about: req.about } : {}) };
    // A notice belongs to the install, not to whichever game or session the view is in.
    const { client_event_id, ...sealed } = await sealHere({ ...scope, sessionId: scope.installId }, 'notice', 'notice', body, crypto.randomUUID());
    try {
        await miniappsApi.sendNotice(scope.token, scope.installId, { ...sealed, client_id: client_event_id, to: req.to, direct: req.direct !== false, ...(req.box ? { box: req.box } : {}) });
    } catch (e) {
        throw refusal(e, 'the notification was not sent');
    }
}

/** `notify.news` (§25.2): the app says something new came in. Nothing to seal: it carries nothing. */
export async function sendNews(scope: Pick<RecordScope, 'token' | 'installId'>, to?: string[], box?: string): Promise<void> {
    try {
        await miniappsApi.postNews(scope.token, scope.installId, crypto.randomUUID(), to, box);
    } catch (e) {
        throw refusal(e, 'the app was not marked');
    }
}

function refusal(e: unknown, what: string): MiniappError {
    const status = e instanceof MiniappsApiError ? e.status : null;
    if (status === 429) return new MiniappError('MINIAPP_RATE_LIMITED', 'too many notifications');
    if (status === 403) return new MiniappError('MINIAPP_NOT_ALLOWED', 'notifications are not allowed here', 'no_action');
    if (status === 404 || status === 503) return new MiniappError('MINIAPP_UNSUPPORTED', 'notifications are not available', 'old_version');
    // No answer at all is the network; an answer that is not one of the above is the server's trouble.
    return new MiniappError(status === null ? 'MINIAPP_OFFLINE' : status === 413 ? 'MINIAPP_TOO_LARGE' : status === 400 ? 'MINIAPP_BAD_REQUEST' : 'MINIAPP_INTERNAL', what);
}

// ── receiving ───────────────────────────────────────────────────────────────

export interface NoticeShown {
    installId: string; serverId: string; channelId: string; appName: string;
    /** For the app's own picture on the notification. */
    appId?: string;
    senderUserId: string; senderName: string; text: string; direct: boolean;
    /** More than 1: this many of the same thing within a minute (§25.4). One notification that counts, no new sound. */
    count?: number;
    /** Said inside Cipherline only, without a sound: it may be what is on screen here, or another of my devices has it open. */
    quiet?: true;
    /** Opens what it is about (added where it is shown). */
    open?: () => void;
}

/** "alicia replied in “Rules”", "alicia: Your turn in Chess": a text that goes on with a sentence follows the name directly. */
export const noticeLine = (n: Pick<NoticeShown, 'senderName' | 'text'>): string =>
    !n.senderName ? n.text : `${n.senderName}${/^\p{Ll}/u.test(n.text) ? ' ' : ': '}${n.text}`;

export interface NoticeInboxDeps {
    token: () => string | null;
    host: () => MiniappsPlatformHost | null;
    /** Raise it through the app's ordinary notification path (Do Not Disturb, preview setting and sounds apply there). */
    show: (n: NoticeShown) => void;
    /** Is it about what is on screen here (notify/looking.ts)? */
    judge: (installId: string, about: NoticeAbout) => Verdict;
    /** It was on screen: move the read cursor, so that my other devices stay quiet too. */
    lookedAt?: (channelId: string) => void;
    /** Another device of mine read this channel in the last moments. */
    readElsewhere?: (channelId: string) => boolean;
    /** How long to wait for that word before making a sound. */
    holdMs?: number;
    api?: Pick<typeof miniappsApi, 'notices' | 'noticesSeen'>;
    open?: typeof openRecord;
}

/** After a restart or a long gap: the newest one of each app, this many apps at most. Live: this many at once. */
const CATCH_UP_APPS = 3;
const LIVE_BURST = 5;
/** Notices with one tag this soon after the first are counted onto it. */
const BURST_MS = 60_000;
// eslint-disable-next-line no-control-regex -- removing them is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

export interface NoticeInbox {
    /** Fetch and show what is waiting. `catchUp` = the first look after starting or reconnecting. */
    refresh: (catchUp?: boolean) => Promise<void>;
    /** What a click on the toast of this app channel should hand the app (its `open` event); read once. */
    takeClick: (channelId: string) => { installId: string; serverId: string; payload: string | null } | null;
    /** The same for something shown from elsewhere (a member's own reminder). */
    onClick: (channelId: string, c: { installId: string; serverId: string; payload: string | null }) => void;
}

export function createNoticeInbox(d: NoticeInboxDeps): NoticeInbox {
    const api = d.api ?? miniappsApi;
    const open = d.open ?? openRecord;
    const handled = new Set<string>();
    const clicks = new Map<string, { installId: string; serverId: string; payload: string | null }>();
    let running: Promise<void> | null = null;
    let again = false;
    /** app + tag → the burst going on. */
    const bursts = new Map<string, { at: number; count: number; direct: boolean }>();
    function countBurst(installId: string, tag: string | undefined, direct: boolean): number {
        if (!tag) return 1;
        const key = `${installId} ${tag}`;
        const now = Date.now();
        const b = bursts.get(key);
        // Something aimed at me after only follow-ups is heard on its own.
        if (!b || now - b.at >= BURST_MS || (direct && !b.direct)) {
            if (bursts.size > 500) bursts.clear();
            bursts.set(key, { at: now, count: 1, direct });
            return 1;
        }
        return ++b.count;
    }

    /** null = never showable; 'later' = the channel's key has not arrived yet. */
    async function read(token: string, host: MiniappsPlatformHost, n: NoticeRow): Promise<{ text: string; payload: string | null; tag?: string; at?: string; about?: string; open?: unknown } | null | 'later'> {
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
        const body = (o.body ?? {}) as { text?: unknown; open?: unknown; tag?: unknown; at?: unknown; about?: unknown };
        if (typeof body.text !== 'string') return null;
        const text = Miniapps.sanitizeOutbound(body.text.replace(CONTROL, ' ').trim()).slice(0, Miniapps.MiniappLimits.NOTIFY_TEXT_MAX);
        if (!text) return null;
        let payload: string | null = null;
        if (body.open !== undefined) {
            const json = JSON.stringify(Miniapps.sanitizeOutbound(body.open));
            if (json && json.length <= Miniapps.MiniappLimits.NOTIFY_OPEN_BYTES) payload = json;
        }
        return { text, payload, ...(typeof body.tag === 'string' ? { tag: body.tag.slice(0, 64) } : {}), ...(typeof body.at === 'string' ? { at: body.at.slice(0, 64) } : {}),
            ...(typeof body.about === 'string' ? { about: body.about.slice(0, 64) } : {}), ...(body.open !== undefined ? { open: body.open } : {}) };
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
        const waiting: Array<{ n: NoticeRow; r: { text: string; payload: string | null; tag?: string; at?: string; about?: string; open?: unknown } }> = [];
        for (const n of [...fresh].reverse()) {
            if (!show.has(n)) { done.push(n.notice_id); continue; }
            const r = await read(token, host, n);
            if (r === 'later') continue;
            done.push(n.notice_id);
            // My own reminder of the same thing came a moment ago.
            if (!r || !firstOfTag(n.install_id, r.tag, false)) continue;
            waiting.push({ n, r });
        }
        const loud = waiting.filter(w => d.judge(w.n.install_id, w.r) === 'tell');
        // Only what would make a sound waits for word from my other devices.
        if (loud.length && d.holdMs) await new Promise(done => setTimeout(done, d.holdMs));
        for (const { n, r } of waiting) {
            const is = d.judge(n.install_id, r);
            if (is === 'seen') { d.lookedAt?.(n.channel_id); continue; }
            clicks.set(n.channel_id, { installId: n.install_id, serverId: n.server_id, payload: r.payload });
            const count = countBurst(n.install_id, r.tag, n.direct);
            d.show({
                ...(count > 1 ? { count } : {}),
                ...(is === 'quiet' || d.readElsewhere?.(n.channel_id) ? { quiet: true as const } : {}),
                installId: n.install_id, serverId: n.server_id, channelId: n.channel_id, appName: n.app_name, appId: n.app_id,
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
        onClick(channelId, c) { clicks.set(channelId, c); },
    };
}
