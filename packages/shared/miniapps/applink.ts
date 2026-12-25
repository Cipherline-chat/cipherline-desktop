/**
 * App links (contract §9.5, 2026-12-15): `https://cipherline.chat/app/<install_id>#o=<base64url payload>&t=<base64url title>`.
 *
 * Everything that is content sits after `#`: browsers and Cloudflare never send the fragment to a server, so the
 * website (and the API behind it) only ever sees the install id. `o` is the same JSON a card button carries (a JSON
 * object, at most CARD_PAYLOAD_BYTES as UTF-8 text); `t` is plain text, 1-80 characters, no control characters.
 * A link with any part wrong is NOT an app link (callers draw it as an ordinary link). A link never opens an app by
 * itself: a client draws a chip, and only the member's click opens the app, exactly like a card button.
 */
import { OPAQUE_ID_RE } from './ids';
import { MiniappLimits } from './limits';
import { jsonSize, utf8Len } from './schema';

export const APP_LINK_ORIGIN = 'https://cipherline.chat';
export const APP_LINK_PATH = '/app/';

export interface AppLink {
    installId: string;
    title: string;
    /** The payload as JSON text, exactly what a card button holds (`miniapp_card.button.payload`). */
    payload: string;
}

// Control characters (and the two Unicode line separators) are refused in a title: it is drawn on one line.
const CTRL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const B64URL_RE = /^[A-Za-z0-9_-]*$/;
const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64urlEncode(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
        out += ALPHA[(n >> 18) & 63] + ALPHA[(n >> 12) & 63];
        if (i + 1 < bytes.length) out += ALPHA[(n >> 6) & 63];
        if (i + 2 < bytes.length) out += ALPHA[n & 63];
    }
    return out;
}

/** Strict: base64url without padding, canonical (the unused low bits of the last character are zero). */
export function base64urlDecode(text: string): Uint8Array | null {
    if (!B64URL_RE.test(text) || text.length % 4 === 1) return null;
    const out = new Uint8Array(Math.floor((text.length * 3) / 4));
    let o = 0;
    for (let i = 0; i < text.length; i += 4) {
        const c = [0, 1, 2, 3].map((k) => (i + k < text.length ? ALPHA.indexOf(text[i + k]) : -1));
        const n = (c[0] << 18) | (c[1] << 12) | (Math.max(c[2], 0) << 6) | Math.max(c[3], 0);
        out[o++] = (n >> 16) & 255;
        if (c[2] >= 0) out[o++] = (n >> 8) & 255;
        if (c[3] >= 0) out[o++] = n & 255;
        if (c[2] < 0 && (n & 0xffff) !== 0) return null;
        if (c[2] >= 0 && c[3] < 0 && (n & 0xff) !== 0) return null;
    }
    return out.subarray(0, o);
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array): string | null => { try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return null; } };

/** Why `title` cannot be an app link's title, or null. */
export function appLinkTitleProblem(title: unknown): string | null {
    if (typeof title !== 'string') return 'title must be text';
    const n = Array.from(title).length;
    if (n < 1 || n > MiniappLimits.APP_LINK_TITLE_MAX || !title.trim()) return `title must be 1-${MiniappLimits.APP_LINK_TITLE_MAX} characters`;
    if (CTRL.test(title)) return 'title must be plain text on one line';
    return null;
}

/** Why `payload` (a value, or JSON text when `isText`) cannot be an app link's payload, or null. */
export function appLinkPayloadProblem(payload: unknown, isText = false): string | null {
    let v = payload;
    if (isText) {
        if (typeof payload !== 'string' || utf8Len(payload) > MiniappLimits.CARD_PAYLOAD_BYTES) return 'payload is too long';
        try { v = JSON.parse(payload); } catch { return 'payload must be JSON'; }
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return 'payload must be a JSON object';
    const size = jsonSize(v);
    if (size < 0) return 'payload must be JSON';
    if (size > MiniappLimits.CARD_PAYLOAD_BYTES) return 'payload is too long';
    return null;
}

/** Build an app link. Throws on anything the parser would refuse, so a built link always parses back. */
export function buildAppLink(installId: string, title: string, payload: unknown): string {
    if (!OPAQUE_ID_RE.test(installId)) throw new Error('install id is not an id');
    const tp = appLinkTitleProblem(title);
    if (tp) throw new Error(tp);
    const pp = appLinkPayloadProblem(payload);
    if (pp) throw new Error(pp);
    const json = JSON.stringify(payload);
    if (utf8Len(json) > MiniappLimits.CARD_PAYLOAD_BYTES) throw new Error('payload is too long');
    return `${APP_LINK_ORIGIN}${APP_LINK_PATH}${installId}#o=${base64urlEncode(enc(json))}&t=${base64urlEncode(enc(title))}`;
}

/** Read an app link. Null for anything that is not exactly a well-formed app link. */
export function parseAppLink(url: string): AppLink | null {
    if (typeof url !== 'string' || url.length > MiniappLimits.APP_LINK_URL_MAX) return null;
    const prefix = APP_LINK_ORIGIN + APP_LINK_PATH;
    if (!url.startsWith(prefix)) return null;
    const hash = url.indexOf('#');
    if (hash < 0) return null;
    const installId = url.slice(prefix.length, hash);
    if (!OPAQUE_ID_RE.test(installId)) return null;
    const parts = url.slice(hash + 1).split('&');
    if (parts.length !== 2) return null;
    const got: Record<string, string> = {};
    for (const p of parts) {
        const eq = p.indexOf('=');
        if (eq < 0) return null;
        const k = p.slice(0, eq);
        if ((k !== 'o' && k !== 't') || k in got) return null;
        got[k] = p.slice(eq + 1);
    }
    if (got.o === undefined || got.t === undefined) return null;
    const ob = base64urlDecode(got.o), tb = base64urlDecode(got.t);
    if (!ob || !tb) return null;
    const payload = dec(ob), title = dec(tb);
    if (payload === null || title === null) return null;
    if (appLinkTitleProblem(title) || appLinkPayloadProblem(payload, true)) return null;
    return { installId, title, payload };
}

/** Every app link in a piece of text (at most `max`), in order. Links are separated by whitespace. */
export function findAppLinks(text: string, max = 5): AppLink[] {
    const out: AppLink[] = [];
    if (typeof text !== 'string' || !text.includes(APP_LINK_ORIGIN + APP_LINK_PATH)) return out;
    for (const m of text.matchAll(/https:\/\/cipherline\.chat\/app\/[^\s<>"'`]+/g)) {
        const link = parseAppLink(m[0].replace(/[).,!?]+$/, ''));
        if (link) out.push(link);
        if (out.length >= max) break;
    }
    return out;
}

// ---------------------------------------------------------------- §19 room invites

/**
 * An invite to a room is an ordinary app link (or card button) whose payload is `{"$room": <room id>, "c": <its code>}`.
 * A client from before rooms still reads it as an app link and opens the app at its lobby. The code sits after the `#`
 * with the rest, so no web server ever sees it. Keys starting with `$` belong to Cipherline: an app cannot send them.
 */
export interface RoomInvite { room: string; code: string }

export const ROOM_CODE_RE = /^[A-Za-z0-9_-]{16,64}$/;

export const roomInvitePayload = (i: RoomInvite): { $room: string; c: string } => ({ $room: i.room, c: i.code });

/** The room a payload (JSON text or value) invites to, or null when it is an app's own payload. */
export function parseRoomInvite(payload: unknown): RoomInvite | null {
    let v = payload;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (typeof o.$room !== 'string' || typeof o.c !== 'string' || !OPAQUE_ID_RE.test(o.$room) || !ROOM_CODE_RE.test(o.c)) return null;
    return { room: o.$room, code: o.c };
}

/** A payload an app made may not use the host's own keys (`$…`) at its top level. */
export const usesHostKey = (payload: unknown): boolean =>
    !!payload && typeof payload === 'object' && !Array.isArray(payload) && Object.keys(payload).some((k) => k.startsWith('$'));
