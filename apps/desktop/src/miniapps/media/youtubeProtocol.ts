/**
 * Talking to YouTube's embedded player without loading any Google script into Cipherline's page.
 *
 * The documented IFrame Player API is a script (`youtube.com/iframe_api`) that the embedding page
 * loads; it then drives the player frame with postMessage. Loading Google's script into our
 * renderer is not acceptable (it would run with the renderer's privileges and need a CSP
 * script-src exception), so the host speaks the same postMessage protocol itself:
 *
 *   to the player:   '{"event":"listening","id":<n>,"channel":"widget"}'           (subscribe)
 *                    '{"event":"command","func":"playVideo","args":[],"id":<n>,"channel":"widget"}'
 *   from the player: '{"event":"onReady",...}', '{"event":"infoDelivery","info":{...}}',
 *                    '{"event":"onStateChange","info":1}', '{"event":"onError","info":150}'
 *
 * This protocol is not formally documented by YouTube. Everything here is defensive: unknown or
 * malformed messages are ignored, only messages from the exact player origin and the exact frame
 * are read, and a player that never answers leaves the slot as a plain YouTube player (the
 * member can still press play; the app shows "Sync unavailable").
 *
 * The player URL is built from a validated 11-character id only, on the privacy-enhanced
 * youtube-nocookie.com host the chat already uses (renderer CSP frame-src allows exactly it).
 */

export const PLAYER_ORIGIN = 'https://www.youtube-nocookie.com';
const ID_RE = /^[A-Za-z0-9_-]{11}$/;

export function isVideoId(v: unknown): v is string {
    return typeof v === 'string' && ID_RE.test(v);
}

/**
 * The controlled player's URL. `enablejsapi=1` turns on the postMessage protocol, `origin` is the
 * page that may drive it, `playsinline` and `rel=0` keep it a plain player (related videos only
 * from the same channel). Controls stay ON: YouTube's own buttons (volume, captions, its full
 * screen) keep working, and a member's pause or scrub on them becomes a party action.
 */
export function controlledPlayerSrc(videoId: string, origin: string, startSeconds: number, autoplay: boolean): string {
    if (!isVideoId(videoId)) throw new Error('bad video id');
    const q = new URLSearchParams({
        enablejsapi: '1',
        origin,
        playsinline: '1',
        rel: '0',
        autoplay: autoplay ? '1' : '0',
    });
    const start = Math.floor(Math.max(0, startSeconds));
    if (start > 0) q.set('start', String(start));
    return `${PLAYER_ORIGIN}/embed/${videoId}?${q.toString()}`;
}

export type PlayerFunc =
    | 'playVideo' | 'pauseVideo' | 'seekTo' | 'setPlaybackRate' | 'loadVideoById' | 'cueVideoById' | 'stopVideo'
    | 'mute' | 'unMute' | 'setVolume' | 'setOption';

export function listeningMessage(id: number): string {
    return JSON.stringify({ event: 'listening', id, channel: 'widget' });
}

export function commandMessage(func: PlayerFunc, args: unknown[], id: number): string {
    return JSON.stringify({ event: 'command', func, args, id, channel: 'widget' });
}

/** YouTube's numeric player states → the contract's `media.state` names (§9.2). */
export type MediaPlayerState = 'unstarted' | 'ended' | 'playing' | 'paused' | 'buffering' | 'cued' | 'closed' | 'error';

export function stateName(n: unknown): MediaPlayerState | null {
    switch (n) {
        case -1: return 'unstarted';
        case 0: return 'ended';
        case 1: return 'playing';
        case 2: return 'paused';
        case 3: return 'buffering';
        case 5: return 'cued';
        default: return null;
    }
}

export interface PlayerInfo {
    state?: MediaPlayerState;
    seconds?: number;
    duration?: number;
    rate?: number;
    videoId?: string;
    title?: string;
    author?: string;
}

export type PlayerMessage =
    | { kind: 'ready' }
    | { kind: 'info'; info: PlayerInfo }
    | { kind: 'error'; code: number }
    /** The captions module of the video now loaded: whether captions are showing, and whether the video has any. */
    | { kind: 'captions'; on: boolean; has: boolean };

const num = (v: unknown, max: number): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : undefined;
const str = (v: unknown, max: number): string | undefined =>
    typeof v === 'string' && v.length <= max ? v : undefined;

/**
 * Read one `message` event. `null` for anything that is not from our player or is not a message
 * we use. The caller passes the frame's own window; a message from any other window (another
 * embed, an app frame) is never read.
 */
export function readPlayerMessage(e: { origin: string; source: unknown; data: unknown }, frame: unknown): PlayerMessage | null {
    if (e.origin !== PLAYER_ORIGIN || !frame || e.source !== frame) return null;
    let d: unknown = e.data;
    if (typeof d === 'string') {
        if (d.length > 64 * 1024) return null;
        try { d = JSON.parse(d); } catch { return null; }
    }
    if (!d || typeof d !== 'object') return null;
    const m = d as { event?: unknown; info?: unknown };
    if (m.event === 'onReady') return { kind: 'ready' };
    if (m.event === 'onError') {
        return typeof m.info === 'number' ? { kind: 'error', code: m.info } : { kind: 'error', code: -1 };
    }
    // Not documented by YouTube (seen 2026-12-24): sent once the captions module of each new video has loaded.
    if (m.event === 'apiInfoDelivery' && m.info && typeof m.info === 'object') {
        const c = (m.info as { captions?: unknown }).captions;
        if (!c || typeof c !== 'object') return null;
        const { track, tracklist } = c as { track?: { languageCode?: unknown }; tracklist?: unknown };
        const on = typeof track?.languageCode === 'string' && track.languageCode.length > 0;
        return { kind: 'captions', on, has: on || (Array.isArray(tracklist) && tracklist.length > 0) };
    }
    if (m.event === 'onStateChange') {
        const state = stateName(m.info);
        return state ? { kind: 'info', info: { state } } : null;
    }
    if ((m.event === 'infoDelivery' || m.event === 'initialDelivery') && m.info && typeof m.info === 'object') {
        const i = m.info as Record<string, unknown>;
        const info: PlayerInfo = {};
        const st = stateName(i.playerState);
        if (st) info.state = st;
        const sec = num(i.currentTime, 48 * 3600 + 60);
        if (sec !== undefined) info.seconds = sec;
        const dur = num(i.duration, 48 * 3600 + 60);
        if (dur !== undefined) info.duration = dur;
        const rate = num(i.playbackRate, 16);
        if (rate !== undefined && rate > 0) info.rate = rate;
        const vd = i.videoData as Record<string, unknown> | undefined;
        if (vd && typeof vd === 'object') {
            if (isVideoId(vd.video_id)) info.videoId = vd.video_id;
            const t = str(vd.title, 300); if (t) info.title = t;
            const a = str(vd.author, 200); if (a) info.author = a;
        }
        return Object.keys(info).length ? { kind: 'info', info } : null;
    }
    return null;
}
