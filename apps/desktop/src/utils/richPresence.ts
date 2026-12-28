/**
 * Rich Presence detail lines — the client model, wire parsing and formatting.
 *
 * Where it comes from: a game or launcher on THIS computer announces what you
 * are doing over the local Rich Presence endpoint (electron/rpc-ipc-server.ts),
 * validated in main (electron/rpc-activity.ts) and again at the bridge
 * (electron/preload.ts toBridgeGame). Your own detail is shown locally; it is
 * shared with others ONLY while both "Share what you're playing" and "Share
 * game details" are on, over `presence:game_detail` (the API validates and caps
 * it again: apps/api/src/gateway/presence.logic.ts normalizeGameDetail), and
 * reaches exactly the audience that already sees your game name.
 *
 * What is never here: images from the app (asset keys / URLs are data in main
 * and never fetched — the picture is our own game art), buttons, and secrets.
 */

/** Same caps as main and the API. */
export const DETAIL_TEXT_MAX = 128;
export const PARTY_MAX = 1_000_000;
/** Timestamps further than this from now are dropped (API: GAME_DETAIL_MAX_SKEW_MS). */
export const DETAIL_TS_SKEW_MS = 30 * 24 * 60 * 60 * 1000;

export interface GameDetail {
    details: string | null;
    state: string | null;
    partySize: number | null;
    partyMax: number | null;
    /** Epoch ms. */
    start: number | null;
    /** Epoch ms. */
    end: number | null;
    /** An app's status (apps contract §38): the app's id. Read "In <app>", not "Playing". */
    app?: string;
    /** That status's sealed part: its words and its join (miniapps/abilities/status/join.ts). */
    join?: string;
}

/** What the preload bridge delivers for `game:detected` / `getCurrentGame()`. */
export interface BridgeGame {
    name: string;
    processName: string;
    source: 'process' | 'rpc';
    detail: GameDetail | null;
}

/** The wire shape (`presence:game_detail` up, `game_detail` down). */
export interface WireGameDetail {
    details?: string | null;
    state?: string | null;
    party_size?: number | null;
    party_max?: number | null;
    start?: number | null;
    end?: number | null;
    app?: string;
    join?: string;
}

const APP_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const JOIN_RE = /^[A-Za-z0-9_-]{16,4000}$/;

const text = (v: unknown): string | null =>
    typeof v === 'string' && v.trim() && v.trim().length <= DETAIL_TEXT_MAX ? v.trim() : null;
const int = (v: unknown, lo: number, hi: number): number | null =>
    typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null;

function build(details: unknown, state: unknown, size: unknown, max: unknown, start: unknown, end: unknown, now: number): GameDetail | null {
    const partyMax = int(max, 1, PARTY_MAX);
    const partySize = partyMax !== null ? int(size, 0, partyMax) : null;
    const ts = (v: unknown) => {
        const n = int(v, 1, 8.64e15);
        return n !== null && Math.abs(n - now) <= DETAIL_TS_SKEW_MS ? n : null;
    };
    const d: GameDetail = {
        details: text(details),
        state: text(state),
        partySize,
        partyMax: partySize !== null ? partyMax : null,
        start: ts(start),
        end: ts(end),
    };
    return isEmptyDetail(d) ? null : d;
}

export function isEmptyDetail(d: GameDetail | null | undefined): boolean {
    return !d || (!d.details && !d.state && d.partyMax === null && d.start === null && d.end === null && !d.app);
}

/**
 * The game somebody is really playing, for everything that reacts to games (call titles, friends' activity, sorting by who
 * plays). An app's status (apps contract §38) arrives in the same field to be shown under the name, and is never a game.
 */
export function realGame(entry: { current_game?: string | null; current_game_detail?: { app?: string } | null } | null | undefined): string | null {
    return entry?.current_game_detail?.app ? null : entry?.current_game ?? null;
}

/**
 * What to draw under the name of somebody who may be only on a phone. A phone has no detected game (one there is a
 * leftover from a computer that went away), but an app's status can be set from a phone.
 */
export function shownGame(entry: { current_game?: string | null; current_game_detail?: { app?: string } | null; on_mobile?: boolean } | null | undefined): string | null {
    return !entry || (entry.on_mobile && !entry.current_game_detail?.app) ? null : entry.current_game ?? null;
}

/** A `game_detail` from the server (a friend's). Anything malformed → null. */
export function parseWireGameDetail(v: unknown, now: number = Date.now()): GameDetail | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    // Only the server's record carries an app's status: a local Rich Presence program cannot claim to be one. Its words are
    // sealed in `join` (miniapps/abilities/status); anything readable beside it was not written by the sender.
    if (typeof o.app !== 'string' || !APP_RE.test(o.app)) return build(o.details, o.state, o.party_size, o.party_max, o.start, o.end, now);
    return {
        details: null, state: null, partySize: null, partyMax: null, start: null, end: null,
        app: o.app,
        ...(typeof o.join === 'string' && JOIN_RE.test(o.join) ? { join: o.join } : {}),
    };
}

/** A bridge detail (own). Same rules; never trusts the shape blindly. */
export function parseBridgeDetail(v: unknown, now: number = Date.now()): GameDetail | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    return build(o.details, o.state, o.partySize, o.partyMax, o.start, o.end, now);
}

export function toWireGameDetail(d: GameDetail): WireGameDetail {
    // An app's status: the server gets the app's id and the sealed part, none of the words shown here.
    if (d.app) return { app: d.app, ...(d.join ? { join: d.join } : {}) };
    return {
        details: d.details, state: d.state,
        party_size: d.partySize, party_max: d.partyMax,
        start: d.start, end: d.end,
        ...(d.app ? { app: d.app } : {}), ...(d.join ? { join: d.join } : {}),
    };
}

export function sameWireDetail(a: WireGameDetail | null | undefined, b: WireGameDetail | null | undefined): boolean {
    if (!a || !b) return !a && !b;
    return (a.details ?? null) === (b.details ?? null) && (a.state ?? null) === (b.state ?? null)
        && (a.party_size ?? null) === (b.party_size ?? null) && (a.party_max ?? null) === (b.party_max ?? null)
        && (a.start ?? null) === (b.start ?? null) && (a.end ?? null) === (b.end ?? null)
        && a.app === b.app && a.join === b.join;
}

export function sameDetail(a: GameDetail | null | undefined, b: GameDetail | null | undefined): boolean {
    if (!a || !b) return !a && !b;
    return a.details === b.details && a.state === b.state && a.partySize === b.partySize
        && a.partyMax === b.partyMax && a.start === b.start && a.end === b.end && a.app === b.app && a.join === b.join;
}

export function clock(ms: number): string {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Does this detail need a once-a-second tick to stay right? */
export const needsTick = (d: GameDetail | null | undefined): boolean => !!d && (d.start !== null || d.end !== null);

// The DISPLAY lines ("Party 2 of 5", "3:05 left", "Playing X") are in richPresenceText.ts: this module is
// referenced from env.d.ts and must stay free of runtime imports (the website type-checks it standalone).
