/**
 * Bridge protocol v1 (contract §6): envelopes, every method's params and result schema, every host event's schema,
 * the capability each method needs, and the M1 helpers (key-like field names, `#k=` stripping).
 *
 * Hosts call `parseRequest` then `validate(BRIDGE_METHODS[m].params, p)`; the SDK calls `validate(result)` on replies.
 */
import { MINIAPP_BRIDGE_VERSION, MiniappLimits } from './limits';
import { APP_BOX_RE, APP_CHECK_WHYS, APP_DOOR_RE, APP_TRIGGER_ONS } from '../app-automations';
import {
    ACTION_ID_RE, APP_USER_ID_RE, CLIENT_EVENT_ID_RE, EVENT_TYPE_RE, INBOX_BOX_RE, OPAQUE_ID_RE, SETTING_ID_RE, UUID_RE, YOUTUBE_ID_RE,
} from './ids';
import { MiniappErrorCode, isMiniappErrorCode } from './errors';
import type { Capability, Layout } from './manifest';
import { Schema, jsonSize, s, validate } from './schema';
import { MENTION_TOKEN_EXACT_RE } from './mentions';
import { SAVE_FILE_KINDS } from './savefile';
import { VERIFY_METHODS } from './verify-bridge';
import { INBOX_LABEL_CHARS, INBOX_LABEL_COUNT, INBOX_LABEL_KEY_RE } from './inboxsheet';
import { WebLimits } from './web';

// ---------------------------------------------------------------- envelope types

export type Req = { v: 1; id: number; m: string; p?: unknown };
export type Res =
    | { v: 1; id: number; ok: true; r?: unknown }
    | { v: 1; id: number; ok: false; e: { code: MiniappErrorCode; message: string } };
export type Evt = { v: 1; ev: string; p?: unknown };

export type HostHello = { cl: 'hello'; v: number[] };
export type AppHelloAck = { cl: 'hello_ack'; v: 1; sdk: string };

export const isHostHello = (x: unknown): x is HostHello => {
    const o = x as HostHello;
    return !!o && typeof o === 'object' && o.cl === 'hello' && Array.isArray(o.v) && o.v.every((n) => Number.isInteger(n));
};
export const isAppHelloAck = (x: unknown): x is AppHelloAck => {
    const o = x as AppHelloAck;
    return !!o && typeof o === 'object' && o.cl === 'hello_ack' && o.v === MINIAPP_BRIDGE_VERSION && typeof o.sdk === 'string' && o.sdk.length <= 32;
};

export type ParsedRequest = { ok: true; req: Req } | { ok: false; id: number | null; code: MiniappErrorCode; message: string };

/** Validate an incoming envelope from the frame. Never throws. Size is checked on the serialised JSON part. */
export function parseRequest(raw: unknown, methods: Record<string, MethodSpec> = BRIDGE_METHODS): ParsedRequest {
    const fail = (id: number | null, code: MiniappErrorCode, message: string): ParsedRequest => ({ ok: false, id, code, message });
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail(null, 'MINIAPP_BAD_REQUEST', 'request must be an object');
    const o = raw as Record<string, unknown>;
    const id = Number.isInteger(o.id) && (o.id as number) >= 0 ? (o.id as number) : null;
    for (const k of Object.keys(o)) if (!['v', 'id', 'm', 'p'].includes(k)) return fail(id, 'MINIAPP_BAD_REQUEST', `unknown field "${k}"`);
    if (o.v !== MINIAPP_BRIDGE_VERSION) return fail(id, 'MINIAPP_UNSUPPORTED', 'unsupported bridge version');
    if (id === null) return fail(null, 'MINIAPP_BAD_REQUEST', 'id must be a non-negative integer');
    if (typeof o.m !== 'string' || o.m.length > 64) return fail(id, 'MINIAPP_BAD_REQUEST', 'm must be a string');
    if (!Object.prototype.hasOwnProperty.call(methods, o.m)) return fail(id, 'MINIAPP_UNSUPPORTED', `unknown method "${o.m.slice(0, 40)}"`);
    const size = envelopeSizes(o.p);
    if (!size) return fail(id, 'MINIAPP_BAD_REQUEST', 'p must be plain JSON (plus ArrayBuffer fields)');
    if (size.json > (methods[o.m].paramBytes ?? MiniappLimits.BRIDGE_MESSAGE_BYTES)) return fail(id, 'MINIAPP_TOO_LARGE', 'message too large');
    if (size.binary > MiniappLimits.BRIDGE_BINARY_BYTES) return fail(id, 'MINIAPP_TOO_LARGE', 'binary data too large');
    return { ok: true, req: o as unknown as Req };
}

/**
 * Sizes of a payload: `json` = the serialised JSON part (binary fields count as 0 there), `binary` = the byte length of all
 * ArrayBuffer/typed-array fields. Binary fields travel as transfers, so they are capped on their own (BRIDGE_BINARY_BYTES)
 * and per method by the schema (e.g. files.upload). null = not plain data.
 */
export function envelopeSizes(v: unknown): { json: number; binary: number } | null {
    let binary = 0;
    const walk = (x: unknown, depth: number): number => {
        if (x === undefined) return 0;
        if (depth > 16) return -1;
        if (x instanceof ArrayBuffer) { binary += x.byteLength; return 0; }
        if (ArrayBuffer.isView(x)) { binary += x.byteLength; return 0; }
        if (x === null || typeof x !== 'object') return jsonSize(x);
        if (Array.isArray(x)) {
            let n = 2;
            for (const y of x) { const k = walk(y, depth + 1); if (k < 0) return -1; n += k + 1; }
            return n;
        }
        const proto = Object.getPrototypeOf(x);
        if (proto !== Object.prototype && proto !== null) return -1;
        let n = 2;
        for (const [k, y] of Object.entries(x as object)) {
            const sz = walk(y, depth + 1);
            if (sz < 0) return -1;
            n += k.length + 3 + sz + 1;
        }
        return n;
    };
    const json = walk(v, 0);
    return json < 0 ? null : { json, binary };
}

/** Serialised size of a payload counting ArrayBuffer/typed-array fields at their byte length. -1 = not plain data. */
export function envelopeBytes(v: unknown, depth = 0): number {
    if (v === undefined) return 0;
    if (depth > 16) return -1;
    if (v instanceof ArrayBuffer) return v.byteLength;
    if (ArrayBuffer.isView(v)) return v.byteLength;
    if (v === null || typeof v !== 'object') return jsonSize(v);
    if (Array.isArray(v)) {
        let n = 2;
        for (const x of v) { const k = envelopeBytes(x, depth + 1); if (k < 0) return -1; n += k + 1; }
        return n;
    }
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return -1;
    let n = 2;
    for (const [k, x] of Object.entries(v as object)) {
        const sz = envelopeBytes(x, depth + 1);
        if (sz < 0) return -1;
        n += k.length + 3 + sz + 1;
    }
    return n;
}

export const okRes = (id: number, r?: unknown): Res => (r === undefined ? { v: 1, id, ok: true } : { v: 1, id, ok: true, r });
export const errRes = (id: number, code: MiniappErrorCode, message: string): Res => ({ v: 1, id, ok: false, e: { code, message } });

export function parseResponse(raw: unknown): Res | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const o = raw as Record<string, unknown>;
    if (o.v !== 1 || !Number.isInteger(o.id)) return null;
    if (o.ok === true) return { v: 1, id: o.id as number, ok: true, r: o.r };
    if (o.ok === false && typeof o.e === 'object' && o.e !== null) {
        const e = o.e as { code?: unknown; message?: unknown };
        if (isMiniappErrorCode(e.code) && typeof e.message === 'string') return { v: 1, id: o.id as number, ok: false, e: { code: e.code, message: e.message } };
    }
    return null;
}

// ---------------------------------------------------------------- shared schemas

const appUserId = s.str({ re: APP_USER_ID_RE });
const opaqueId = s.str({ re: OPAQUE_ID_RE });
const layout: Layout[] = ['center', 'split', 'right_panel', 'call_stage'];
const jsonEvent = s.json(MiniappLimits.EVENT_PLAINTEXT_BYTES, true);
const jsonSnapshot = s.json(MiniappLimits.SNAPSHOT_BYTES, true);

export const SessionInfoSchema = s.obj({
    id: opaqueId,
    mode: s.str({ oneOf: ['shared', 'private'] }),
    title: s.str({ max: 64 }),
    players: s.arr(appUserId, { max: 64 }),
    spectators: s.bool,
    created_by: appUserId,
}, ['title']);

/**
 * A row of `session.list`. `head_seq` (the newest event's number, which the host knows without reading it) only when the app asked with
 * `heads: true`: an app built before it existed checks results strictly and would refuse the whole list.
 */
export const SessionRowSchema = s.obj({
    id: opaqueId,
    mode: s.str({ oneOf: ['shared', 'private'] }),
    title: s.str({ max: 64 }),
    players: s.arr(appUserId, { max: 64 }),
    spectators: s.bool,
    created_by: appUserId,
    head_seq: s.int(0),
}, ['title', 'head_seq']);

/**
 * Additions to session methods that an app finds in `AppContext.features` before it uses them (contract §14, 2026-12-14): a host without the
 * word refuses the extra field.
 */
export const SESSION_FEATURES = ['session.list.heads', 'session.create.spectators'] as const;

export const StateEventSchema = s.obj({
    seq: s.int(1),
    type: s.str({ re: EVENT_TYPE_RE }),
    body: jsonEvent,
    author: appUserId,
    client_event_id: s.str({ re: CLIENT_EVENT_ID_RE }),
});

export const StateLoadSchema = s.obj({
    snapshot: s.obj({ seq: s.int(0), state: jsonSnapshot }),
    events: s.arr(StateEventSchema, { max: MiniappLimits.SESSION_LIVE_EVENTS }),
    head_seq: s.int(0),
}, ['snapshot']);

export const FileInfoSchema = s.obj({
    id: opaqueId,
    name: s.str({ min: 1, max: MiniappLimits.FILE_NAME_MAX }),
    labels: s.arr(s.str({ min: 1, max: MiniappLimits.FILE_LABEL_MAX }), { max: MiniappLimits.FILE_LABELS_MAX }),
    class: s.str({ oneOf: ['audio', 'image'] }),
    bytes: s.int(0),
    seconds: s.num({ min: 0, max: 600 }),
    uploader: appUserId,
    created: s.str({ max: 40 }),
}, ['seconds']);

export const ThemeSchema = s.obj({
    mode: s.str({ oneOf: ['dark', 'light'] }),
    tokens: s.rec(s.str({ max: 200 }), { max: 200, keyRe: /^--[a-z0-9-]{1,48}$/ }),
});

export const AppContextSchema = s.obj({
    app: s.obj({ id: s.str({ max: 64 }), version: s.str({ max: 20 }), release_id: opaqueId }),
    install_id: opaqueId,
    session: SessionInfoSchema,
    // can_manage and surface (§5.5) are sent only to apps whose manifest has `settings_page`: older bundles check
    // the context strictly and would refuse a field they do not know.
    me: s.obj({ id: appUserId, actions: s.arr(s.str({ re: ACTION_ID_RE }), { max: 32 }), can_manage: s.bool }, ['can_manage']),
    platform: s.str({ oneOf: ['desktop', 'phone'] }),
    layout: s.str({ oneOf: layout }),
    locale: s.str({ min: 2, max: 20 }),
    theme: ThemeSchema,
    limits: s.obj({ event_bytes: s.int(1), snapshot_bytes: s.int(1), file_bytes: s.int(0) }),
    features: s.arr(s.str({ max: 64 }), { max: 64 }),
    surface: s.str({ oneOf: ['settings'] }),
}, ['surface']);

// ---------------------------------------------------------------- methods

export interface MethodSpec {
    /** Capability the app must hold. */
    needs?: Capability;
    params: Schema;
    result: Schema;
    /** Cap on the JSON part of the request / reply when it is not BRIDGE_MESSAGE_BYTES (contract §16.9). */
    paramBytes?: number;
    resultBytes?: number;
}

// ---------------------------------------------------------------- topics (contract §16.2)

const uuid = s.str({ re: UUID_RE });
const actionId = s.str({ re: ACTION_ID_RE });
const ms = s.int(0);
const cursor = s.str({ min: 1, max: 128 });
const nextCursor = s.any(s.nul, cursor);
const personOrGone = s.any(s.nul, appUserId);

/** An event as an app sees it. A redacted one is `{type: 'cl.redacted', body: {}}` and keeps its frame. */
export const TopicEventSchema = s.obj({
    seq: s.int(1),
    type: s.str({ re: EVENT_TYPE_RE }),
    body: s.json(MiniappLimits.EVENT_PLAINTEXT_BYTES),
    author: appUserId,
    at: ms,
    reply: s.bool,
    as: actionId,
    replaces: s.int(1),
}, ['reply', 'as', 'replaces']);

export const TopicRowSchema = s.obj({
    topic_id: uuid,
    created_by: personOrGone,
    created: ms,
    last_seq: s.int(0),
    last_at: ms,
    last_by: personOrGone,
    replies: s.int(0),
    locked: s.bool,
    card: s.any(s.nul, TopicEventSchema),
});

const slowMode = s.int(0, MiniappLimits.TOPIC_SLOW_MODE_MAX_S);
const topicOnly = s.obj({ topic_id: uuid });
const seqList = s.arr(s.int(1), { min: 1, max: MiniappLimits.TOPIC_REDACT_SEQS });

// ---------------------------------------------------------------- inbox (contract §16.3-16.6)

const box = s.str({ re: INBOX_BOX_RE });
export const INBOX_STATUSES = ['open', 'approved', 'rejected', 'archived'] as const;
export type InboxStatus = typeof INBOX_STATUSES[number];
const inboxStatus = s.str({ oneOf: INBOX_STATUSES });
const labelMap = s.rec(s.str({ max: INBOX_LABEL_CHARS }), { max: INBOX_LABEL_COUNT, keyRe: INBOX_LABEL_KEY_RE });
const perMemberCounts = s.str({ oneOf: ['all', 'open'] });
/** Why `inbox.info` says this member cannot send now. */
export const INBOX_WHY_NOT = ['not_ready', 'closed', 'not_yet', 'over', 'full', 'limit', 'action', 'not_available'] as const;
const reasonText = s.str({ min: 1, max: 500 });
const fileName = s.str({ min: 1, max: MiniappLimits.FILE_NAME_MAX });
const inboxFileRef = s.obj({ file_id: uuid, name: fileName, mime: s.str({ max: 64 }), bytes: s.int(0) });
const itemIds = s.arr(uuid, { min: 1, max: MiniappLimits.INBOX_BULK });

const mineFields = {
    id: uuid,
    box,
    status: inboxStatus,
    created: ms,
    updated: ms,
    rev: s.int(0),
    reason: s.any(s.nul, reasonText),
    body: s.any(s.nul, s.json(MiniappLimits.INBOX_BODY_BYTES)),
    files: s.arr(inboxFileRef, { max: MiniappLimits.INBOX_FILES }),
};
export const InboxMineSchema = s.obj(mineFields);
export const InboxItemSchema = s.obj({
    ...mineFields,
    author: personOrGone,
    claimed_author: appUserId,
    verified: s.bool,
    unfamiliar: s.bool,
});

const empty = s.empty;
const fileId = opaqueId;
const settingValue = s.any(s.bool, s.num(), s.str({ max: 200 }));
/** A declared action id, or `@use` / `@manage` for the two host rows of §5.5 (they cannot clash with a declared id). */
const accessAction = s.any(actionId, s.str({ oneOf: ['@use', '@manage'] }));
const mediaSimple: MethodSpec = { needs: 'media.youtube', params: empty, result: empty };
const boxName = s.str({ re: APP_BOX_RE });
const appTriggerRef = s.obj({ on: s.str({ oneOf: APP_TRIGGER_ONS }), box: boxName, door: s.str({ re: APP_DOOR_RE }), why: s.str({ oneOf: APP_CHECK_WHYS }) }, ['box', 'door', 'why']);

const webHost = s.str({ min: 4, max: 253 });
const webAddress = s.str({ min: 12, max: WebLimits.URL_MAX });
const webInput = s.str({ oneOf: ['full', 'scroll', 'view'] });
const webZoom = s.num({ min: WebLimits.ZOOM_MIN, max: WebLimits.ZOOM_MAX });
const WebSiteSchema = s.obj({
    host: webHost, subdomains: s.bool, state: s.str({ oneOf: ['ok', 'off'] }),
    why: s.str({ oneOf: ['denied', 'adult', 'malware', 'anything', 'signin', 'payment', 'public_suffix', 'private', 'unknown_host', 'unchecked'] }),
}, ['why']);

export const BRIDGE_METHODS: Record<string, MethodSpec> = {
    'app.ready': { params: empty, result: AppContextSchema },
    'prefs.get': { params: empty, result: s.obj({ value: s.any(s.nul, s.json(MiniappLimits.PREFS_BYTES)) }) },
    'prefs.set': { params: s.obj({ value: s.json(MiniappLimits.PREFS_BYTES) }), result: empty },
    'settings.get': { params: empty, result: s.obj({ values: s.rec(settingValue, { max: 16 }) }) },
    /** Additive (announced in `features`), §5.5: per-install Manage. Declared setting ids only; the API checks again. */
    'settings.set': {
        params: s.obj({ values: s.rec(settingValue, { max: 16, keyRe: SETTING_ID_RE }) }),
        result: s.obj({ values: s.rec(settingValue, { max: 16 }) }),
    },
    /** Additive (announced in `features`), §5.5: per-install Manage. Who holds each action here (read-only). */
    'access.get': {
        params: empty,
        result: s.obj({
            actions: s.arr(s.obj({ id: actionId, label: s.str({ min: 1, max: 48 }), description: s.str({ max: 200 }) }, ['description']), { max: 32 }),
            who: s.arr(s.obj({
                action: accessAction,
                everyone: s.bool,
                roles: s.arr(s.obj({ id: opaqueId, name: s.str({ max: 100 }), color: s.any(s.nul, s.num({ int: true, min: 0, max: 0xffffff })) }), { max: 250 }),
                members: s.arr(s.obj({ id: appUserId, name: s.str({ max: 64 }) }), { max: 250 }),
            }), { max: 34 }),
        }),
    },
    'members.get': {
        needs: 'members.names',
        params: s.obj({ ids: s.arr(appUserId, { min: 1, max: 100 }) }),
        result: s.arr(s.obj({
            id: appUserId,
            name: s.str({ max: 64 }),
            avatar: s.obj({ mime: s.str({ oneOf: ['image/png', 'image/webp', 'image/jpeg'] }), bytes: s.bytes(256 * 1024) }),
        }, ['avatar']), { max: 100 }),
    },
    /** Additive (announced in `features`): everyone who can view the app channel, names only, up to 500. */
    'members.list': {
        needs: 'members.names',
        params: empty,
        result: s.arr(s.obj({ id: appUserId, name: s.str({ max: 64 }) }), { max: 500 }),
    },
    'members.actions': {
        params: s.obj({ ids: s.arr(appUserId, { min: 1, max: 100 }) }),
        result: s.arr(s.obj({ id: appUserId, actions: s.arr(s.str({ re: ACTION_ID_RE }), { max: 32 }) }), { max: 100 }),
    },
    'session.list': { params: s.obj({ heads: s.bool }, ['heads']), result: s.arr(SessionRowSchema, { max: 100 }) },
    'session.create': {
        params: s.obj({ mode: s.lit('private'), players: s.arr(appUserId, { min: 1, max: 8 }), title: s.str({ max: 64 }), spectators: s.bool }, ['title', 'spectators']),
        result: SessionInfoSchema,
    },
    'session.open': { params: s.obj({ session_id: opaqueId }), result: empty },
    'session.leave': { params: s.obj({ session_id: opaqueId }), result: empty },
    'session.invite': { needs: 'chat.post_card', params: s.obj({ session_id: opaqueId }), result: empty },
    'state.load': { params: empty, result: StateLoadSchema, resultBytes: MiniappLimits.BRIDGE_STATE_LOAD_BYTES },
    'state.append': {
        params: s.obj({ type: s.str({ re: EVENT_TYPE_RE }), body: jsonEvent, client_event_id: s.str({ re: CLIENT_EVENT_ID_RE }) }),
        result: s.obj({ seq: s.int(1) }),
    },
    'state.snapshot': { params: s.obj({ upto_seq: s.int(1), state: jsonSnapshot }), result: empty, paramBytes: MiniappLimits.BRIDGE_SNAPSHOT_MESSAGE_BYTES },
    'files.list': {
        needs: 'files',
        params: s.obj({ label: s.str({ min: 1, max: MiniappLimits.FILE_LABEL_MAX }) }, ['label']),
        result: s.arr(FileInfoSchema, { max: 1000 }),
    },
    'files.get': {
        needs: 'files',
        params: s.obj({ id: fileId }),
        result: s.obj({ mime: s.str({ max: 64 }), bytes: s.bytes(MiniappLimits.FILE_MAX_BYTES_PRO) }),
    },
    'files.upload': {
        needs: 'files',
        params: s.obj({
            bytes: s.bytes(MiniappLimits.FILE_UPLOAD_INPUT_BYTES),
            name: s.str({ min: 1, max: MiniappLimits.FILE_NAME_MAX }),
            labels: s.arr(s.str({ min: 1, max: MiniappLimits.FILE_LABEL_MAX }), { max: MiniappLimits.FILE_LABELS_MAX }),
        }, ['labels']),
        result: FileInfoSchema,
    },
    'files.rename': { needs: 'files', params: s.obj({ id: fileId, name: s.str({ min: 1, max: MiniappLimits.FILE_NAME_MAX }) }), result: empty },
    'files.label': {
        needs: 'files',
        params: s.obj({ id: fileId, labels: s.arr(s.str({ min: 1, max: MiniappLimits.FILE_LABEL_MAX }), { max: MiniappLimits.FILE_LABELS_MAX }) }),
        result: empty,
    },
    'files.delete': { needs: 'files', params: s.obj({ id: fileId }), result: empty },
    'files.report': { needs: 'files', params: s.obj({ id: fileId }), result: empty },
    /** Additive (announced in `features`), §9.5: the host copies an app link; the app never reads the clipboard. */
    'chat.copyLink': {
        needs: 'chat.post_card',
        params: s.obj({ title: s.str({ min: 1, max: MiniappLimits.APP_LINK_TITLE_MAX }), payload: s.json(MiniappLimits.CARD_PAYLOAD_BYTES) }),
        result: s.obj({ copied: s.bool }),
    },
    'chat.postCard': {
        needs: 'chat.post_card',
        params: s.obj({
            title: s.str({ min: 1, max: 80 }),
            body: s.str({ max: 500 }),
            image_file_id: fileId,
            button: s.obj({ label: s.str({ min: 1, max: 32 }), payload: s.json(MiniappLimits.CARD_PAYLOAD_BYTES) }),
        }, ['image_file_id']),
        result: empty,
    },
    'call.state': { needs: 'call.sound', params: empty, result: s.obj({ in_call: s.bool, can_speak: s.bool }) },
    'call.playSound': {
        needs: 'call.sound',
        params: s.obj({ file_id: fileId, volume: s.num({ min: 0, max: 1 }) }, ['volume']),
        result: empty,
    },
    'call.stopSound': { needs: 'call.sound', params: empty, result: empty },
    // `start` (P7): a late joiner loads straight at the party's second instead of loading at 0 and seeking.
    'media.youtube.load': { needs: 'media.youtube', params: s.obj({ video_id: s.str({ re: YOUTUBE_ID_RE }), start: s.num({ min: 0, max: 86400 }) }, ['start']), result: empty },
    // P7: title and channel for the queue, through the host's oEmbed fetch. Needs the member's YouTube consent;
    // null when unknown. The frame itself has no internet.
    'media.youtube.info': {
        needs: 'media.youtube',
        params: s.obj({ video_id: s.str({ re: YOUTUBE_ID_RE }) }),
        result: s.any(s.nul, s.obj({ title: s.str({ max: 200 }), author: s.str({ max: 100 }) })),
    },
    'media.youtube.play': mediaSimple,
    'media.youtube.pause': mediaSimple,
    'media.youtube.seek': { needs: 'media.youtube', params: s.obj({ seconds: s.num({ min: 0, max: 86400 }) }), result: empty },
    'media.youtube.rate': { needs: 'media.youtube', params: s.obj({ rate: s.num({ min: 0.25, max: 2 }) }), result: empty },
    'media.youtube.close': mediaSimple,
    // §9.6: host-resolved channel and member mentions in app text. `resolve` turns tokens into labels on the viewer's
    // device (only what they may see); `pick` is a host-drawn chooser (needs a click); `open` navigates (needs a click).
    'mentions.resolve': {
        needs: 'mentions',
        params: s.obj({ tokens: s.arr(s.str({ re: MENTION_TOKEN_EXACT_RE }), { min: 1, max: 50 }) }),
        result: s.arr(s.obj({ ref: s.str({ max: 64 }), kind: s.str({ oneOf: ['channel', 'member'] }), label: s.str({ max: 64 }), available: s.bool }), { max: 50 }),
    },
    'mentions.pick': {
        needs: 'mentions',
        params: s.obj({ kinds: s.arr(s.str({ oneOf: ['channel', 'member'] }), { min: 1, max: 2 }) }),
        result: s.any(s.nul, s.obj({ ref: s.str({ max: 64 }), kind: s.str({ oneOf: ['channel', 'member'] }), label: s.str({ max: 64 }) })),
    },
    'mentions.open': { needs: 'mentions', params: s.obj({ token: s.str({ re: MENTION_TOKEN_EXACT_RE }) }), result: empty },
    // §17.1: the host seals the text; the answer never says who got it (people choose per app, and that stays theirs).
    'notify.send': {
        needs: 'notify',
        params: s.obj({
            to: s.arr(appUserId, { min: 1, max: MiniappLimits.NOTIFY_TO_MAX }),
            text: s.str({ min: 1, max: MiniappLimits.NOTIFY_TEXT_MAX, re: /^[^\r\n\t]*$/ }),
            open: s.json(MiniappLimits.NOTIFY_OPEN_BYTES),
            direct: s.bool,
            tag: s.str({ re: /^[A-Za-z0-9_.:-]{1,64}$/ }),
        }, ['open', 'direct', 'tag']),
        result: empty,
    },
    // §17.3: the member's own "email me" choice for this app. No address ever crosses the bridge.
    'email.status': { needs: 'email', params: s.obj({ box: boxName }, ['box']), result: s.obj({ available: s.bool, on: s.bool, confirmed: s.bool }) },
    'email.set': { needs: 'email', params: s.obj({ on: s.bool }), result: s.obj({ on: s.bool, confirmed: s.bool }) },
    // §17.2: what happens after a submission or a check, set by a server manager in the host's own sheet.
    'automations.summary': { needs: 'automations', params: appTriggerRef, result: s.obj({ can_edit: s.bool, lines: s.arr(s.str({ max: 200 }), { max: 50 }) }) },
    'automations.edit': { needs: 'automations', params: appTriggerRef, result: s.obj({ saved: s.bool }) },
    'topic.create': { needs: 'topics', params: s.obj({ client_topic_id: s.str({ re: CLIENT_EVENT_ID_RE }) }), result: s.obj({ topic_id: uuid }) },
    /** Either a page (`order`, `before`, `limit`) or the named rows (`ids`). */
    'topic.list': {
        needs: 'topics',
        params: s.obj({
            order: s.str({ oneOf: ['activity', 'created'] }),
            before: cursor,
            limit: s.int(1, MiniappLimits.TOPIC_LIST_PAGE),
            ids: s.arr(uuid, { min: 1, max: MiniappLimits.TOPIC_LIST_IDS }),
        }, ['order', 'before', 'limit', 'ids']),
        result: s.obj({ topics: s.arr(TopicRowSchema, { max: MiniappLimits.TOPIC_LIST_PAGE }), next: nextCursor }),
        resultBytes: MiniappLimits.BRIDGE_PAGE_BYTES,
    },
    'topic.load': {
        needs: 'topics',
        params: s.obj({ topic_id: uuid, before_seq: s.int(1), after_seq: s.int(0), limit: s.int(1, MiniappLimits.TOPIC_EVENT_PAGE) }, ['before_seq', 'after_seq', 'limit']),
        result: s.obj({ events: s.arr(TopicEventSchema, { max: MiniappLimits.TOPIC_EVENT_PAGE }), head_seq: s.int(0), more: s.bool, locked: s.bool, first_seq: s.int(1), last_seq: s.int(1) }, ['first_seq', 'last_seq']),
        resultBytes: MiniappLimits.BRIDGE_PAGE_BYTES,
    },
    'topic.append': {
        needs: 'topics',
        params: s.obj({
            topic_id: uuid,
            type: s.str({ re: EVENT_TYPE_RE }),
            body: jsonEvent,
            client_event_id: s.str({ re: CLIENT_EVENT_ID_RE }),
            as: actionId,
            card: s.bool,
            reply: s.bool,
            replaces: s.int(1),
        }, ['as', 'card', 'reply', 'replaces']),
        result: s.obj({ seq: s.int(1) }),
    },
    'topic.lock': { needs: 'topics', params: s.obj({ topic_id: uuid, locked: s.bool }), result: empty },
    'topic.delete': { needs: 'topics', params: topicOnly, result: empty },
    'topic.redact': { needs: 'topics', params: s.obj({ topic_id: uuid, seqs: seqList }), result: s.obj({ redacted: s.arr(s.int(1), { max: MiniappLimits.TOPIC_EVENTS }) }) },
    'topic.watch': { needs: 'topics', params: topicOnly, result: empty },
    'topic.unwatch': { needs: 'topics', params: topicOnly, result: empty },
    'topic.config': { needs: 'topics', params: empty, result: s.obj({ create_every_s: slowMode, reply_every_s: slowMode }) },
    'topic.configure': { needs: 'topics', params: s.obj({ create_every_s: slowMode, reply_every_s: slowMode }), result: empty },
    'inbox.info': {
        needs: 'inbox',
        params: s.obj({ box }),
        result: s.obj({
            ready: s.bool,
            open: s.bool,
            opens_at: ms,
            closes_at: ms,
            per_member: s.int(0),
            per_member_counts: perMemberCounts,
            max_total: s.int(1),
            mine: s.int(0),
            total: s.int(0),
            can_read: s.bool,
            can_manage: s.bool,
            may_submit: s.bool,
            why_not: s.str({ oneOf: INBOX_WHY_NOT }),
            can_open_here: s.bool,
            needs_access: s.bool,
        }, ['opens_at', 'closes_at', 'max_total', 'total', 'why_not']),
    },
    'inbox.configure': {
        needs: 'inbox',
        params: s.obj({
            box,
            open: s.bool,
            opens_at: s.any(s.nul, ms),
            closes_at: s.any(s.nul, ms),
            per_member: s.int(0, MiniappLimits.INBOX_ROWS_PER_MEMBER),
            per_member_counts: perMemberCounts,
            max_total: s.any(s.nul, s.int(1, MiniappLimits.INBOX_PER_BOX)),
        }, ['opens_at', 'closes_at', 'per_member', 'per_member_counts', 'max_total']),
        result: empty,
    },
    'inbox.access': { needs: 'inbox', params: empty, result: s.obj({ ready: s.bool, changed: s.bool }) },
    'inbox.attach': {
        needs: 'inbox',
        params: s.obj({ box, bytes: s.bytes(MiniappLimits.FILE_UPLOAD_INPUT_BYTES), name: fileName }),
        result: s.obj({ file_id: uuid }),
    },
    'inbox.submit': {
        needs: 'inbox',
        params: s.obj({
            box,
            body: s.json(MiniappLimits.INBOX_BODY_BYTES),
            client_id: s.str({ re: CLIENT_EVENT_ID_RE }),
            files: s.arr(uuid, { max: MiniappLimits.INBOX_FILES }),
            /** Additive (announced as `inbox.labels`), §16.5: the app's names for its own ids, for the sheet only. */
            labels: s.obj({ fields: labelMap, values: labelMap }, ['fields', 'values']),
        }, ['files', 'labels']),
        result: s.obj({ id: uuid, created: ms }),
    },
    'inbox.mine': {
        needs: 'inbox',
        params: s.obj({ box, before: cursor, limit: s.int(1, MiniappLimits.INBOX_PAGE) }, ['box', 'before', 'limit']),
        result: s.obj({ items: s.arr(InboxMineSchema, { max: MiniappLimits.INBOX_PAGE }), next: nextCursor }),
        resultBytes: MiniappLimits.BRIDGE_PAGE_BYTES,
    },
    'inbox.list': {
        needs: 'inbox',
        params: s.obj({ box, status: inboxStatus, before: cursor, limit: s.int(1, MiniappLimits.INBOX_PAGE) }, ['status', 'before', 'limit']),
        result: s.obj({ items: s.arr(InboxItemSchema, { max: MiniappLimits.INBOX_PAGE }), next: nextCursor }),
        resultBytes: MiniappLimits.BRIDGE_PAGE_BYTES,
    },
    'inbox.get': { needs: 'inbox', params: s.obj({ id: uuid }), result: InboxItemSchema, resultBytes: MiniappLimits.BRIDGE_PAGE_BYTES },
    'inbox.counts': {
        needs: 'inbox',
        params: s.obj({ boxes: s.arr(box, { min: 1, max: MiniappLimits.INBOX_COUNT_BOXES }) }),
        result: s.obj({ counts: s.arr(s.obj({ box, open: s.int(0), approved: s.int(0), rejected: s.int(0), archived: s.int(0) }), { max: MiniappLimits.INBOX_COUNT_BOXES }) }),
    },
    'inbox.file': {
        needs: 'inbox',
        params: s.obj({ id: uuid, file_id: uuid }),
        result: s.obj({ name: fileName, mime: s.str({ max: 64 }), bytes: s.bytes(MiniappLimits.INBOX_FILE_BYTES) }),
    },
    'inbox.setStatus': {
        needs: 'inbox',
        params: s.obj({ ids: itemIds, status: inboxStatus, reason: reasonText }, ['reason']),
        result: s.obj({ changed: s.arr(uuid, { max: MiniappLimits.INBOX_BULK }) }),
    },
    'inbox.delete': { needs: 'inbox', params: s.obj({ ids: itemIds }), result: empty },
    'inbox.clear': { needs: 'inbox', params: s.obj({ box }), result: empty },
    // §9.7: the host web slot. The app names a listed address and how to show it; it never gets the page.
    'web.sites': { needs: 'web.page', params: empty, result: s.obj({ sites: s.arr(WebSiteSchema, { max: WebLimits.SITES }), may_edit: s.bool, available: s.bool }) },
    // A website that may not be listed is an answer, not an error: the app tells the admin why.
    'web.addSite': {
        needs: 'web.page', params: s.obj({ host: webHost, subdomains: s.bool }),
        result: s.any(WebSiteSchema, s.obj({ refused: s.str({ oneOf: ['denied', 'adult', 'malware', 'anything', 'signin', 'payment', 'public_suffix', 'private', 'unknown_host', 'unchecked', 'full', 'host'] }) })),
    },
    'web.removeSite': { needs: 'web.page', params: s.obj({ host: webHost }), result: empty },
    'web.open': {
        needs: 'web.page',
        params: s.obj({
            url: webAddress, within: s.str({ min: 1, max: WebLimits.WITHIN_MAX }),
            links: s.str({ oneOf: ['page', 'site', 'listed'] }), input: webInput,
            sound: s.bool, zoom: webZoom, layout: s.str({ oneOf: ['auto', 'desktop', 'mobile'] }), dark: s.bool,
            start: s.num({ min: 0, max: 100 }), refresh_min: s.int(WebLimits.REFRESH_MIN, WebLimits.REFRESH_MAX),
            idle_min: s.int(WebLimits.IDLE_MIN, WebLimits.IDLE_MAX), fresh: s.bool, present: s.bool,
        }, ['within', 'sound', 'zoom', 'layout', 'dark', 'start', 'refresh_min', 'idle_min', 'fresh', 'present']),
        result: empty,
    },
    'web.set': { needs: 'web.page', params: s.obj({ input: webInput, sound: s.bool, zoom: webZoom, dark: s.bool, present: s.bool }, ['input', 'sound', 'zoom', 'dark', 'present']), result: empty },
    'web.go': { needs: 'web.page', params: s.obj({ to: s.str({ oneOf: ['back', 'forward', 'reload', 'start'] }) }), result: empty },
    'web.close': { needs: 'web.page', params: empty, result: empty },
    'web.area': { needs: 'web.page', params: s.obj({ show: s.str({ oneOf: ['page', 'app'] }), bar: s.str({ oneOf: ['top', 'bottom'] }), px: s.int(0, WebLimits.BAR_MAX) }), result: empty },
    'web.share': { needs: 'web.page', params: empty, result: s.any(s.nul, s.obj({ url: webAddress })) },
    'time.now': { params: empty, result: s.obj({ server_ms: s.num({ int: true, min: 0 }) }) },
    'ui.setTitle': { params: s.obj({ title: s.str({ max: 64 }) }), result: empty },
    'ui.toast': { params: s.obj({ message: s.str({ min: 1, max: 140 }), kind: s.str({ oneOf: ['info', 'error'] }) }, ['kind']), result: empty },
    'ui.requestFullscreen': { needs: 'ui.fullscreen', params: empty, result: empty },
    'ui.exitFullscreen': { params: empty, result: empty },
    'ui.setBadge': { params: s.obj({ count: s.int(0, 99) }), result: empty },
    /** Additive (announced in `features`), §5.5: per-install Manage + click. App Settings on Permissions / the app's tab. */
    'ui.openPermissions': { params: s.obj({ action: accessAction }, ['action']), result: empty },
    'ui.openSettings': { params: empty, result: empty },
    /** Additive (announced in `features`), §9.8: the member picks the place in the system's own dialog. */
    'ui.saveFile': {
        params: s.obj({ name: fileName, mime: s.str({ oneOf: Object.keys(SAVE_FILE_KINDS) }), bytes: s.bytes(MiniappLimits.SAVE_FILE_BYTES) }),
        result: s.obj({ saved: s.bool }),
    },
    /** §18: server verification. `cl.verification` only. */
    ...VERIFY_METHODS,
};

export const BRIDGE_METHOD_NAMES = Object.keys(BRIDGE_METHODS);

/** §5.5 / §9.5 (2026-12-15): methods a host announces in `features` by their own name when it answers them. */
export const SETTINGS_TAB_METHODS = ['settings.set', 'access.get', 'ui.openPermissions', 'ui.openSettings'] as const;
export const APP_LINK_METHODS = ['chat.copyLink'] as const;
/** §5.5: the methods that need per-install Manage (the host refuses them otherwise). */
export const MANAGE_METHODS: ReadonlySet<string> = new Set(SETTINGS_TAB_METHODS);

/** Capabilities a host announces in `AppContext.features` when it speaks them and the app holds them. The desktop host and the SDK's stand-in both read this list; phones leave out what they do not offer. */
export const ANNOUNCED_CAPABILITIES = ['mentions', 'topics', 'inbox', 'notify', 'email', 'automations'] as const;

/** Methods the host answers only after a person has finished with a sheet it drew: the SDK waits much longer for these. */
export const PERSON_METHODS: ReadonlySet<string> = new Set(['mentions.pick', 'inbox.submit', 'inbox.access', 'email.set', 'automations.edit', 'ui.saveFile', 'verify.setup', 'web.share']);

/** Methods that must arrive within a click (user activation) to be honoured (contract §9.4, §9.5). */
export const ACTIVATION_METHODS: Record<string, number> = {
    'chat.postCard': MiniappLimits.CARD_ACTIVATION_WINDOW_MS,
    'ui.requestFullscreen': MiniappLimits.FULLSCREEN_ACTIVATION_WINDOW_MS,
    'email.set': MiniappLimits.SHEET_ACTIVATION_WINDOW_MS,
    'automations.edit': MiniappLimits.SHEET_ACTIVATION_WINDOW_MS,
    'inbox.submit': MiniappLimits.CARD_ACTIVATION_WINDOW_MS,
    'inbox.access': MiniappLimits.CARD_ACTIVATION_WINDOW_MS,
    'ui.saveFile': MiniappLimits.SHEET_ACTIVATION_WINDOW_MS,
    'web.addSite': MiniappLimits.CARD_ACTIVATION_WINDOW_MS,
    'web.removeSite': MiniappLimits.CARD_ACTIVATION_WINDOW_MS,
    'web.share': MiniappLimits.CARD_ACTIVATION_WINDOW_MS,
    'chat.copyLink': MiniappLimits.CARD_ACTIVATION_WINDOW_MS,
    'ui.openPermissions': MiniappLimits.CARD_ACTIVATION_WINDOW_MS,
    'ui.openSettings': MiniappLimits.CARD_ACTIVATION_WINDOW_MS,
};

/** Validate a request's params for a known method. Returns errors (empty = fine). Absent `p` counts as `{}` for no-arg methods. */
export function validateParams(method: string, p: unknown): string[] {
    const spec = BRIDGE_METHODS[method];
    if (!spec) return [`unknown method "${method}"`];
    // A request without `p` is one with no fields: right for `session.list`, still refused where a field is required.
    return validate(spec.params, p === undefined ? {} : p);
}
export function validateResult(method: string, r: unknown): string[] {
    const spec = BRIDGE_METHODS[method];
    if (!spec) return [`unknown method "${method}"`];
    return validate(spec.result, r === undefined ? {} : r);
}

// ---------------------------------------------------------------- events host -> app

// P7 additions (all optional, contract §9.2): `closed` (no video in the slot) and `error` states, the loaded
// `video_id`, the member's YouTube `consent` (the app reloads when it turns to granted) and why a video failed.
const mediaState = s.obj({
    state: s.str({ oneOf: ['unstarted', 'ended', 'playing', 'paused', 'buffering', 'cued', 'closed', 'error'] }),
    seconds: s.num({ min: 0 }),
    rate: s.num({ min: 0.25, max: 2 }),
    duration: s.num({ min: 0 }),
    video_id: s.any(s.nul, s.str({ re: YOUTUBE_ID_RE })),
    consent: s.str({ oneOf: ['unknown', 'granted', 'declined'] }),
    error: s.str({ oneOf: ['not_found', 'not_embeddable', 'failed'] }),
}, ['video_id', 'consent', 'error']);

/** §9.7. `host` is the listed rule that matched, never the name of a site that is not listed. */
const webState = s.obj({
    state: s.str({ oneOf: ['closed', 'asking', 'loading', 'ready', 'stopped'] }),
    why: s.str({ oneOf: ['declined', 'not_listed', 'switched_off', 'signin', 'payment', 'adult', 'refused', 'missing', 'broken', 'offline', 'heavy'] }),
    can_back: s.bool, can_forward: s.bool, at_start: s.bool, used: s.bool,
    host: webHost, url: webAddress,
}, ['why', 'host', 'url']);

export const BRIDGE_EVENTS: Record<string, Schema> = {
    'state.event': s.obj({ event: StateEventSchema }),
    'state.reset': StateLoadSchema,
    'members.changed': s.obj({ ids: s.arr(appUserId, { max: 200 }) }),
    'actions.changed': s.obj({ at_seq: s.int(0), changes: s.arr(s.obj({ id: appUserId, actions: s.arr(s.str({ re: ACTION_ID_RE }), { max: 32 }) }), { max: 200 }) }),
    'settings.changed': s.obj({ values: s.rec(s.any(s.bool, s.num(), s.str({ max: 200 })), { max: 16 }) }),
    'session.changed': s.obj({ session: SessionInfoSchema }),
    'files.changed': empty,
    'call.changed': s.obj({ in_call: s.bool, can_speak: s.bool }),
    'media.state': mediaState,
    'web.state': webState,
    /** §9.7: the site list changed (someone added or removed one, or a check switched one off). */
    'web.sites': empty,
    'visibility': s.obj({ visible: s.bool }),
    'theme.changed': s.obj({ theme: ThemeSchema }),
    'fullscreen.changed': s.obj({ on: s.bool }),
    'host.closing': s.obj({ reason: s.str({ max: 80 }) }, ['reason']),
    /** §16.2: an event of a watched topic; every other change arrives as `topic.changed` with the list row. */
    'topic.event': s.obj({ topic_id: uuid, event: TopicEventSchema }),
    'topic.changed': s.obj({ topic: TopicRowSchema }),
    'topic.redacted': s.obj({ topic_id: uuid, seqs: s.arr(s.int(1), { max: MiniappLimits.TOPIC_EVENTS }) }),
    'topic.removed': topicOnly,
    'inbox.changed': s.obj({
        box,
        ids: s.arr(uuid, { max: MiniappLimits.INBOX_BULK }),
        what: s.str({ oneOf: ['new', 'status', 'deleted', 'config', 'readers'] }),
    }),
    /** §9.5: a chat card's button was pressed; the app is open at the card's session and gets its payload once. */
    'open': s.obj({ payload: s.json(MiniappLimits.CARD_PAYLOAD_BYTES) }),
    /** §18: something about this member's check changed; ask `verify.get` again. Says nothing itself. */
    'verify.changed': empty,
};

/** Events whose JSON part may be larger than BRIDGE_MESSAGE_BYTES (§16.9). */
export const BRIDGE_EVENT_BYTES: Record<string, number> = { 'state.reset': MiniappLimits.BRIDGE_STATE_LOAD_BYTES };

export const paramByteLimit = (method: string): number => BRIDGE_METHODS[method]?.paramBytes ?? MiniappLimits.BRIDGE_MESSAGE_BYTES;
export const resultByteLimit = (method: string): number => BRIDGE_METHODS[method]?.resultBytes ?? MiniappLimits.BRIDGE_MESSAGE_BYTES;
export const eventByteLimit = (ev: string): number => BRIDGE_EVENT_BYTES[ev] ?? MiniappLimits.BRIDGE_MESSAGE_BYTES;

export function validateEvent(ev: string, p: unknown): string[] {
    const sc = BRIDGE_EVENTS[ev];
    if (!sc) return [`unknown event "${ev}"`];
    return validate(sc, p === undefined ? {} : p);
}

// ---------------------------------------------------------------- M1: no key material crosses the bridge

const FORBIDDEN_TOKENS = new Set([
    'key', 'keys', 'secret', 'secrets', 'token', 'tokens', 'nonce', 'ct', 'sig', 'signature', 'device', 'devices',
    'password', 'passphrase', 'cipher', 'ciphertext', 'sealed', 'epoch',
]);

/** Split a field name into lowercase word tokens: `deviceId`, `device_id`, `Device-Key` -> [device, id] ... */
export function fieldTokens(name: string): string[] {
    return name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
}
export const isForbiddenFieldName = (name: string): boolean => fieldTokens(name).some((t) => FORBIDDEN_TOKENS.has(t));

/** Field paths that contain a forbidden word but are not key material (CSS design tokens). Reviewed, keep tiny. */
const ALLOWED_FIELD_PATHS = new Set(['theme.tokens']);

function walkFields(sc: Schema, path: string, out: string[], where: string): void {
    switch (sc.t) {
        case 'obj':
            for (const [k, sub] of Object.entries(sc.f)) {
                const p = path ? `${path}.${k}` : k;
                if (isForbiddenFieldName(k) && !ALLOWED_FIELD_PATHS.has(p)) out.push(`${where}: ${p}`);
                walkFields(sub, p, out, where);
            }
            break;
        case 'arr': case 'rec': walkFields(sc.of, path, out, where); break;
        case 'any': sc.of.forEach((a) => walkFields(a, path, out, where)); break;
    }
}

/** Every field in a response or event schema that looks like key material. Must be empty (M1 test). */
export function forbiddenFieldsInBridge(): string[] {
    const found: string[] = [];
    for (const [m, spec] of Object.entries(BRIDGE_METHODS)) walkFields(spec.result, '', found, `${m} result`);
    for (const [ev, sc] of Object.entries(BRIDGE_EVENTS)) walkFields(sc, '', found, `event ${ev}`);
    return found;
}

/** `#k=...` invite fragments (contract T17). Removes the fragment's key part from any string. */
const KEY_FRAGMENT_RE = /#k=[A-Za-z0-9_\-+/=%.]*/g;
export const stripKeyFragments = (str: string): string => str.replace(KEY_FRAGMENT_RE, '');

/** Deep copy of a bridge value with `#k=` fragments removed from every string (and keys). ArrayBuffers pass through. */
export function sanitizeOutbound<T>(v: T): T {
    if (typeof v === 'string') return stripKeyFragments(v) as unknown as T;
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return v;
    if (Array.isArray(v)) return v.map(sanitizeOutbound) as unknown as T;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as object)) out[stripKeyFragments(k)] = sanitizeOutbound(x);
    return out as T;
}

// ---------------------------------------------------------------- helpers for hosts and SDK

export const requiredCapability = (method: string): Capability | undefined => BRIDGE_METHODS[method]?.needs;

/** Events an app may be sent for the capabilities it holds. */
export function eventAllowed(ev: string, caps: readonly Capability[]): boolean {
    if (!(ev in BRIDGE_EVENTS)) return false;
    if (ev === 'media.state') return caps.includes('media.youtube');
    if (ev === 'web.state' || ev === 'web.sites') return caps.includes('web.page');
    if (ev === 'call.changed') return caps.includes('call.sound');
    if (ev === 'files.changed') return caps.includes('files');
    if (ev === 'members.changed') return caps.includes('members.names');
    if (ev === 'verify.changed') return caps.includes('verify');
    if (ev.startsWith('topic.')) return caps.includes('topics');
    if (ev === 'inbox.changed') return caps.includes('inbox');
    return true;
}
