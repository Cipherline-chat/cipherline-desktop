/**
 * One adapter per site the media slot plays (contract §9.2). Each site's own embed player, driven by the messages that
 * player takes from the page around it; no site's script is ever loaded into Cipherline's page (youtubeProtocol.ts says why).
 *
 * Everything read here is defensive, as for YouTube: only messages from the exact player origin and the exact frame, unknown
 * or malformed ones ignored, numbers bounded. A player that never answers stays a plain player the member can press.
 *
 * The frame address is built here from a validated video key only, on the origins below; the CSP's frame-src (Electron
 * main.ts and the Next shell's static_server.rs) lists exactly these, and players.test.ts checks both.
 */
import { Miniapps } from '@cipherline/shared';
import { commandMessage, controlledPlayerSrc, listeningMessage, PLAYER_ORIGIN, readPlayerMessage, type MediaPlayerState, type PlayerInfo, type PlayerMessage } from './youtubeProtocol';

const { isLiveKey, mediaRefOf } = Miniapps;
type MediaProvider = Miniapps.MediaProvider;

/** What goes to `postMessage`: each site wants its own shape. */
export type Outbound = string | Record<string, unknown>;

export interface PlayerAdapter {
    provider: MediaProvider;
    origin: string;
    /** The frame's address, or null when it cannot be built. `pageOrigin` is the page the frame sits in. */
    /** `autoplay` false: the player loads and waits (`media.youtube.load` with `play: false`). Default true. */
    src(key: string, pageOrigin: string, start: number, autoplay?: boolean): string | null;
    /** Repeated until the player answers. */
    hello(): Outbound[];
    /** Once, on the first message the player sends: which events we want to hear. */
    subscribe(): Outbound[];
    play(): Outbound[];
    pause(): Outbound[];
    /** Empty for a live stream: there is nothing to jump to. */
    seek(seconds: number): Outbound[];
    rate(rate: number): Outbound[];
    /** 0 to 100, this member's own. Absent where the site's player takes no such message. `muted` undefined: leave it. */
    volume?(volume: number, muted?: boolean): Outbound[];
    /** A message's data (origin and source already checked). */
    read(data: unknown): PlayerMessage[];
    /** YouTube takes the next video in the same frame; the others get a new frame. */
    sameFrameLoad?(key: string, start: number, autoplay?: boolean): Outbound[];
    sandbox?: string;
    /** The smallest box the site asks for, where it asks for one. */
    minSize?: { width: number; height: number };
}

/** The same limits a chat link's third-party player runs under (FramePlayerEmbed): it can never navigate Cipherline's page. */
const SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation';

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
/** A JSON string (or the object itself) from a player. */
function parsed(data: unknown): Record<string, unknown> | null {
    if (typeof data !== 'string') return obj(data);
    if (data.length > 64 * 1024) return null;
    try { return obj(JSON.parse(data)); } catch { return null; }
}
const num = (v: unknown, max = 48 * 3600 + 60): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : undefined;
const info = (i: PlayerInfo): PlayerMessage[] => (Object.values(i).some((v) => v !== undefined) ? [{ kind: 'info', info: i }] : []);
/** `{ seconds, duration }` as given, without the keys that are not numbers. */
function times(seconds: unknown, duration: unknown): PlayerInfo {
    const s = num(seconds), d = num(duration);
    return { ...(s !== undefined ? { seconds: s } : {}), ...(d !== undefined ? { duration: d } : {}) };
}
const at = (start: number) => Math.floor(Math.max(0, start));

// ── YouTube ─────────────────────────────────────────────────────────────────────────────────────

let ytId = 1;
const yt = (func: Parameters<typeof commandMessage>[0], args: unknown[]): Outbound[] => [commandMessage(func, args, ytId++)];
const youtube: PlayerAdapter = {
    provider: 'youtube',
    origin: PLAYER_ORIGIN,
    src: (key, pageOrigin, start, autoplay = true) => controlledPlayerSrc(key, pageOrigin, start, autoplay),
    hello: () => [listeningMessage(0)],
    subscribe: () => [],
    play: () => yt('playVideo', []),
    pause: () => yt('pauseVideo', []),
    seek: (s) => yt('seekTo', [s, true]),
    rate: (r) => yt('setPlaybackRate', [r]),
    volume: (v, muted) => [...yt('setVolume', [v]), ...(muted === undefined ? [] : yt(muted ? 'mute' : 'unMute', []))],
    read: (data) => {
        // Origin and frame are checked by the slot; the reader is told what it would have checked.
        const checked = {};
        const m = readPlayerMessage({ origin: PLAYER_ORIGIN, source: checked, data }, checked);
        return m ? [m] : [];
    },
    sameFrameLoad: (key, start, autoplay = true) => yt(autoplay ? 'loadVideoById' : 'cueVideoById', [{ videoId: key, startSeconds: start }]),
};

// ── Twitch (player.twitch.tv: recorded videos and live channels) ────────────────────────────────

const TW_ORIGIN = 'https://player.twitch.tv';
/** The numbers Twitch's own embed script sends its player. */
const TW_PAUSE = 2, TW_PLAY = 3, TW_SEEK = 4;
const tw = (eventName: number, params: unknown): Outbound => ({ eventName, params, namespace: 'twitch-embed-player-proxy' });

function twitch(key: string): PlayerAdapter {
    const live = isLiveKey(key);
    let played = false;
    return {
        provider: 'twitch',
        origin: TW_ORIGIN,
        src: (k, pageOrigin, start, autoplay = true) => {
            const r = mediaRefOf(k);
            if (r?.provider !== 'twitch') return null;
            let parent: string;
            try { parent = new URL(pageOrigin).hostname; } catch { return null; }
            const q = new URLSearchParams({ parent, autoplay: String(autoplay), muted: 'false' });
            if (r.ref.startsWith('live:')) q.set('channel', r.ref.slice(5));
            else {
                q.set('video', r.ref);
                const s = at(start);
                if (s > 0) q.set('time', `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m${s % 60}s`);
            }
            return `${TW_ORIGIN}/?${q.toString()}`;
        },
        hello: () => [],
        subscribe: () => [],
        play: () => [tw(TW_PLAY, null)],
        pause: () => [tw(TW_PAUSE, null)],
        seek: (s) => (live ? [] : [tw(TW_SEEK, s)]),
        rate: () => [],
        read: (data) => {
            const m = obj(data);
            if (!m) return [];
            const p = obj(m.params) ?? {};
            if (m.namespace === 'twitch-embed-player-proxy' && m.eventName === 'UPDATE_STATE') {
                const state: MediaPlayerState | undefined =
                    p.playback === 'Playing' ? 'playing' : p.playback === 'Buffering' ? 'buffering' : p.playback === 'Ended' ? 'ended'
                        : p.playback === 'Idle' ? (played ? 'paused' : 'unstarted') : p.playback === 'Ready' ? 'cued' : undefined;
                if (state === 'playing') played = true;
                // A live stream has no place to be in: everybody is at "now".
                return info({ ...(state ? { state } : {}), ...(live ? {} : times(p.currentTime, p.duration)) });
            }
            if (m.namespace !== 'twitch-embed') return [];
            if (m.eventName === 'ready') return [{ kind: 'ready' }];
            if (m.eventName === 'playing') { played = true; return info({ state: 'playing' }); }
            if (m.eventName === 'pause') return info({ state: 'paused' });
            if (m.eventName === 'ended') return info({ state: 'ended' });
            if (m.eventName === 'seek') return live ? [] : info(times(p.position, undefined));
            // A channel that is not streaming.
            if (m.eventName === 'offline') return [{ kind: 'error', code: 100 }];
            return [];
        },
        sandbox: SANDBOX,
        minSize: { width: 400, height: 300 },
    };
}

// ── Vimeo (player.vimeo.com, player.js messages) ────────────────────────────────────────────────

const VIMEO_ORIGIN = 'https://player.vimeo.com';
const vm = (method: string, value?: unknown): string => JSON.stringify(value === undefined ? { method } : { method, value });
const vimeo: PlayerAdapter = {
    provider: 'vimeo',
    origin: VIMEO_ORIGIN,
    src: (key, _pageOrigin, start, autoplay = true) => {
        const r = mediaRefOf(key);
        if (r?.provider !== 'vimeo') return null;
        const [id, hash] = r.ref.split('/');
        const q = new URLSearchParams({ autoplay: autoplay ? '1' : '0', dnt: '1', playsinline: '1', ...(hash ? { h: hash } : {}) });
        const s = at(start);
        return `${VIMEO_ORIGIN}/video/${id}?${q.toString()}${s > 0 ? `#t=${s}s` : ''}`;
    },
    hello: () => [vm('ping')],
    subscribe: () => ['play', 'pause', 'ended', 'timeupdate', 'seeked', 'bufferstart', 'bufferend', 'playbackratechange', 'error'].map((e) => vm('addEventListener', e)),
    play: () => [vm('play')],
    pause: () => [vm('pause')],
    seek: (s) => [vm('setCurrentTime', s)],
    rate: (r) => [vm('setPlaybackRate', r)],
    volume: (v, muted) => [vm('setVolume', muted ? 0 : v / 100)],
    read: (data) => {
        const m = parsed(data);
        if (!m) return [];
        const d = obj(m.data) ?? {};
        const t = times(d.seconds, d.duration);
        switch (m.event) {
            case 'ready': return [{ kind: 'ready' }];
            case 'play': return info({ ...t, state: 'playing' });
            case 'pause': return info({ ...t, state: 'paused' });
            case 'ended': case 'finish': return info({ ...t, state: 'ended' });
            case 'bufferstart': return info({ state: 'buffering' });
            case 'bufferend': return info({ state: 'playing' });
            case 'timeupdate': case 'playProgress': case 'seek': case 'seeked': return info(t);
            case 'playbackratechange': { const r = num(d.playbackRate, 16); return r ? info({ rate: r }) : []; }
            case 'error': return [{ kind: 'error', code: d.name === 'NotFoundError' ? 100 : d.name === 'PrivacyError' ? 101 : -1 }];
            // The answer to "ping".
            default: return m.method === 'ping' ? [{ kind: 'ready' }] : [];
        }
    },
    sandbox: SANDBOX,
};

// ── SoundCloud (w.soundcloud.com widget) ────────────────────────────────────────────────────────

const SC_ORIGIN = 'https://w.soundcloud.com';
const sc = (method: string, value?: unknown): string => JSON.stringify({ method, value: value ?? null });
const soundcloud: PlayerAdapter = {
        provider: 'soundcloud',
        origin: SC_ORIGIN,
        src: (key, _pageOrigin, _start, autoplay = true) => {
            const r = mediaRefOf(key);
            if (r?.provider !== 'soundcloud') return null;
            const q = new URLSearchParams({ url: `https://soundcloud.com/${r.ref}`, auto_play: String(autoplay), visual: 'true', sharing: 'false', download: 'false', buying: 'false' });
            return `${SC_ORIGIN}/player/?${q.toString()}`;
        },
        hello: () => [sc('getPosition')],
        subscribe: () => [...['play', 'pause', 'finish', 'seek', 'playProgress', 'error'].map((e) => sc('addEventListener', e)), sc('getDuration')],
        play: () => [sc('play')],
        pause: () => [sc('pause')],
        // The widget counts in milliseconds.
        seek: (s) => [sc('seekTo', Math.round(s * 1000))],
        rate: () => [],
        volume: (v, muted) => [sc('setVolume', muted ? 0 : v)],
        read: (data) => {
            const m = parsed(data);
            if (!m) return [];
            const v = obj(m.value) ?? {};
            const ms = num(v.currentPosition, 48 * 3600 * 1000);
            const t: PlayerInfo = ms !== undefined ? { seconds: ms / 1000 } : {};
            switch (m.method) {
                case 'ready': return [{ kind: 'ready' }];
                case 'play': return info({ ...t, state: 'playing' });
                case 'pause': return info({ ...t, state: 'paused' });
                case 'finish': return info({ ...t, state: 'ended' });
                // Sent while paused too (after a jump): a position, never a state.
                case 'playProgress': case 'seek': return info(t);
                case 'getDuration': { const d = num(m.value, 48 * 3600 * 1000); return d ? info({ duration: d / 1000 }) : []; }
                case 'error': return [{ kind: 'error', code: -1 }];
                // The answer to the hello.
                case 'getPosition': return [{ kind: 'ready' }];
                default: return [];
            }
        },
        sandbox: SANDBOX,
};

// ── Streamable (player.js messages) ─────────────────────────────────────────────────────────────

const ST_ORIGIN = 'https://streamable.com';
const st = (method: string, value?: unknown, listener?: string): string =>
    JSON.stringify({ context: 'player.js', version: '0.0.11', method, ...(value !== undefined ? { value } : {}), ...(listener ? { listener } : {}) });
const streamable: PlayerAdapter = {
    provider: 'streamable',
    origin: ST_ORIGIN,
    src: (key, _pageOrigin, start, autoplay = true) => {
        const r = mediaRefOf(key);
        if (r?.provider !== 'streamable') return null;
        const s = at(start);
        return `${ST_ORIGIN}/e/${r.ref}?autoplay=${autoplay ? 1 : 0}&loop=0${s > 0 ? `#t=${s}` : ''}`;
    },
    hello: () => [st('addEventListener', 'ready', 'cl_ready')],
    subscribe: () => ['play', 'pause', 'ended', 'timeupdate', 'error'].map((e) => st('addEventListener', e, `cl_${e}`)),
    play: () => [st('play')],
    pause: () => [st('pause')],
    seek: (s) => [st('setCurrentTime', s)],
    rate: () => [],
    volume: (v, muted) => [st('setVolume', muted ? 0 : v)],
    read: (data) => {
        const m = parsed(data);
        if (!m || m.context !== 'player.js') return [];
        const v = obj(m.value) ?? {};
        const t = times(v.seconds, v.duration);
        switch (m.event) {
            case 'ready': return [{ kind: 'ready' }];
            case 'play': return info({ state: 'playing' });
            case 'pause': return info({ state: 'paused' });
            case 'ended': return info({ state: 'ended' });
            case 'timeupdate': return info(t);
            case 'error': return [{ kind: 'error', code: -1 }];
            default: return [];
        }
    },
    sandbox: SANDBOX,
};

// ── TikTok (www.tiktok.com/player/v1, documented host messages) ─────────────────────────────────

const TT_ORIGIN = 'https://www.tiktok.com';
const tt = (type: string, value?: unknown): Outbound => ({ type, ...(value !== undefined ? { value } : {}), 'x-tiktok-player': true });
const tiktok: PlayerAdapter = {
    provider: 'tiktok',
    origin: TT_ORIGIN,
    src: (key, _pageOrigin, _start, autoplay = true) => {
        const r = mediaRefOf(key);
        return r?.provider === 'tiktok' ? `${TT_ORIGIN}/player/v1/${r.ref}?autoplay=${autoplay ? 1 : 0}&rel=0&loop=0` : null;
    },
    hello: () => [],
    subscribe: () => [],
    play: () => [tt('play')],
    pause: () => [tt('pause')],
    seek: (s) => [tt('seekTo', s)],
    rate: () => [],
    // TikTok's player takes no level, only off and on.
    volume: (v, muted) => [tt(muted || v === 0 ? 'mute' : 'unMute')],
    read: (data) => {
        const m = obj(data);
        if (!m || m['x-tiktok-player'] !== true) return [];
        if (m.type === 'onPlayerReady') return [{ kind: 'ready' }];
        if (m.type === 'onPlayerError') return [{ kind: 'error', code: -1 }];
        if (m.type === 'onCurrentTime') { const v = obj(m.value) ?? {}; return info(times(v.currentTime, v.duration)); }
        if (m.type === 'onStateChange') {
            const state: MediaPlayerState | null = m.value === 0 ? 'ended' : m.value === 1 ? 'playing' : m.value === 2 ? 'paused' : m.value === 3 ? 'buffering' : m.value === -1 ? 'unstarted' : null;
            return state ? info({ state }) : [];
        }
        return [];
    },
    sandbox: SANDBOX,
};

/** The adapter for one video key (a fresh one where it remembers things), or null for a key that is none. */
export function playerFor(key: string): PlayerAdapter | null {
    switch (mediaRefOf(key)?.provider) {
        case 'youtube': return youtube;
        case 'twitch': return twitch(key);
        case 'vimeo': return vimeo;
        case 'soundcloud': return soundcloud;
        case 'streamable': return streamable;
        case 'tiktok': return tiktok;
        default: return null;
    }
}

export const MEDIA_FRAME_ORIGINS: Record<MediaProvider, string> = {
    youtube: PLAYER_ORIGIN, twitch: TW_ORIGIN, vimeo: VIMEO_ORIGIN, soundcloud: SC_ORIGIN, streamable: ST_ORIGIN, tiktok: TT_ORIGIN,
};
