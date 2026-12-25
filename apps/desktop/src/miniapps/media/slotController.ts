/**
 * The host media slot (contract §9.2): Watch Party asks, the host shows YouTube's player in a slot
 * it draws above the app frame, drives it, and reports `media.state` back.
 *
 * Why the host owns the player: the app frame has no internet (opaque origin, `connect-src` only
 * its own bundle) and must never embed YouTube itself. The player is a cross-origin
 * youtube-nocookie.com frame in Cipherline's page, the same as a chat link's player, so YouTube's
 * code never runs in our renderer and never sees the app.
 *
 * Nothing loads from YouTube until the member said yes (owner decision D2): before that,
 * `media.youtube.load` shows the host-drawn consent card in the slot and waits for the answer;
 * `media.youtube.info` (title lookup) needs the same yes.
 *
 * Framework-free: MediaSlot.tsx renders `snapshot()`, P5's bridge router calls `handle()`, and the
 * Watch Party harness drives the same class with a fake player.
 */
import { parseMediaRequest, type MediaRequest } from './mediaParams';
import { commandMessage, listeningMessage, PLAYER_ORIGIN, readPlayerMessage, type MediaPlayerState, type PlayerFunc } from './youtubeProtocol';
import type { ConsentState, ConsentStore } from './youtubeConsent';
import type { Thumb } from './thumbs';

export class MediaSlotError extends Error {
    readonly code: 'MINIAPP_BAD_REQUEST' | 'MINIAPP_NO_CONSENT' | 'MINIAPP_NOT_FOUND' | 'MINIAPP_INTERNAL';
    constructor(code: 'MINIAPP_BAD_REQUEST' | 'MINIAPP_NO_CONSENT' | 'MINIAPP_NOT_FOUND' | 'MINIAPP_INTERNAL', message: string) {
        super(message);
        this.code = code;
    }
}

/** `media.state` (contract §9.2), plus the fields this slot adds (contract change noted in §9.2). */
export interface MediaStateEvent {
    state: MediaPlayerState;
    seconds: number;
    rate: number;
    duration: number;
    video_id: string | null;
    consent: ConsentState;
    /** Set with state 'error': why the video cannot play here. */
    error?: 'not_found' | 'not_embeddable' | 'failed';
    /**
     * Whether the member's pointer or keyboard is on the player: how the app tells what a person did there from what a player does
     * by itself (contract §24). Only for an app that asked with `media.youtube.hands`: apps drop events with fields they do
     * not know, so an older release must never get this one.
     */
    hands?: boolean;
}

export interface MediaSlotSnapshot {
    /** The app has a window of its own open: give the app more room, the video still in sight (contract §24). */
    roomy: boolean;
    /** The height the app says its controls need with the video above it (§24); 0: it does not say. */
    need: number;
    consent: ConsentState;
    /** The consent card is showing (an app asked to load a video). */
    asking: boolean;
    /** The player to mount. `key` changes when the iframe must be recreated. */
    video: { id: string; start: number; key: number } | null;
    /** The player answered our "listening" (sync works). False for a while after mount. */
    connected: boolean;
    state: MediaPlayerState;
    error: MediaStateEvent['error'] | null;
    /**
     * What we draw over the player while there is nothing to see in it, so nobody looks at a black box: `loading` until the
     * player answers, `stopped` when it should be playing but has gone silent, `paused` when it was paused before it ever
     * showed a picture. Null whenever YouTube's player has something of its own to show: it is never covered then.
     */
    cover: 'loading' | 'stopped' | 'paused' | 'waiting' | null;
}

export interface MediaSlotDeps {
    serverId: string;
    consent: ConsentStore;
    /** Sends a `media.state` event to the app frame. */
    emit(ev: MediaStateEvent): void;
    /** YouTube title lookup (the main process's oEmbed fetch). Absent = no titles. */
    fetchMeta?(videoId: string): Promise<{ title: string; author: string } | null>;
    /** Small preview pictures, under the member's own picture settings (thumbs.ts). Absent = none. */
    thumbs?(ids: string[]): Promise<Thumb[]>;
    now?(): number;
}

/** Minimum gap between two `media.state` events that carry no state change. */
export const STATE_EVENT_MIN_MS = 200;
/** A playing YouTube player reports several times a second; one silent this long has dropped its video. */
export const PLAYER_QUIET_MS = 5000;
/** A player that should be playing and has said nothing for this long is shown as stopped, with a button. */
export const COVER_QUIET_MS = 7000;
/** A player that says "buffering" and has not moved for this long shows a black box. ("Unstarted" is left alone: ads and YouTube's play button.) */
export const COVER_BUFFER_MS = 12_000;
/** … and that answers but does not start, this long after it was told to. */
export const COVER_WAIT_MS = 4000;
/** A player that never answered at all. */
export const COVER_ANSWER_MS = 10_000;
/** The pointer just left the player (a drag let go outside it, a press on a control at its edge). */
export const HANDS_LINGER_MS = 2500;

export class MediaSlotController {
    private snap: MediaSlotSnapshot;
    private readonly listeners = new Set<() => void>();
    private frame: { postMessage(msg: string, origin: string): void } | null = null;
    private frameWindow: unknown = null;
    private ready = false;
    private queue: string[] = [];
    private cmdId = 1;
    private listenTimer: ReturnType<typeof setInterval> | null = null;
    private consentWaiters: Array<(ok: boolean) => void> = [];
    private seconds = 0;
    private duration = 0;
    private rate = 1;
    private lastEmit = 0;
    private lastEmittedState: MediaPlayerState | null = null;
    private keyCounter = 0;
    private closed = false;
    /** When the player last said anything (ms, `now()`). A frame quiet for longer than PLAYER_QUIET_MS is replaced on the next load. */
    private lastPlayerMsg = 0;

    private readonly deps: MediaSlotDeps;
    private want: 'play' | 'pause' = 'play';
    private loadedAt = 0;
    /** When it was last told to play: a player that sat paused for an hour has been silent for an hour. */
    private askedAt = 0;
    /** When the position last moved, or the state last changed. */
    private movedAt = 0;
    /** This video has shown a picture (it played, or stopped on a frame). */
    private seen = false;
    /** When it last said it was playing. */
    private playedAt = 0;
    private coverTimer: ReturnType<typeof setInterval> | null = null;
    private over = false;
    private leftAt = -Infinity;
    /** Set by whatever draws the player: does its frame have the keyboard, in a window that is in front? */
    private hasKeys: (() => boolean) | null = null;
    private trailing: ReturnType<typeof setTimeout> | null = null;
    /** Captions have been switched off for this visit (or were off already): from here on they are the viewer's own choice. */
    private captionsSettled = false;
    private tellHands = false;

    constructor(deps: MediaSlotDeps) {
        this.deps = deps;
        this.snap = { consent: deps.consent.get(deps.serverId), asking: false, video: null, connected: false, state: 'closed', error: null, cover: null, roomy: false, need: 0 };
    }

    snapshot(): MediaSlotSnapshot { return this.snap; }

    subscribe(fn: () => void): () => void {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
    }

    private set(patch: Partial<MediaSlotSnapshot>): void {
        this.snap = { ...this.snap, ...patch };
        for (const fn of [...this.listeners]) fn();
    }

    private now(): number { return (this.deps.now ?? Date.now)(); }

    /** The pointer came onto the player or left it (MediaSlot.tsx). */
    pointer(over: boolean): void {
        if (this.over && !over) this.leftAt = this.now();
        this.over = over;
    }

    /** MediaSlot.tsx says how to ask whether the player has the keyboard; `null` when it goes. */
    watchKeys(probe: (() => boolean) | null): void { this.hasKeys = probe; }

    private hands(): boolean | undefined {
        if (!this.tellHands || !this.hasKeys) return undefined;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
        return this.over || this.now() - this.leftAt < HANDS_LINGER_MS || this.hasKeys();
    }

    // ── Bridge requests ─────────────────────────────────────────────────────────────────────────

    /** One `media.youtube.*` request from the app. Throws MediaSlotError. */
    async handle(method: string, params?: unknown): Promise<unknown> {
        const req = parseMediaRequest(method, params);
        if (!req) throw new MediaSlotError('MINIAPP_BAD_REQUEST', `Bad parameters for ${method}`);
        if (this.closed) throw new MediaSlotError('MINIAPP_INTERNAL', 'The media slot is closed');
        return this.run(req);
    }

    private async run(req: MediaRequest): Promise<unknown> {
        switch (req.m) {
            case 'media.youtube.load': {
                await this.requireConsent();
                this.load(req.p.video_id, req.p.start ?? 0);
                return null;
            }
            case 'media.youtube.info': {
                if (this.snap.consent !== 'granted') throw new MediaSlotError('MINIAPP_NO_CONSENT', 'YouTube is off for this member');
                const meta = await this.deps.fetchMeta?.(req.p.video_id).catch(() => null);
                return meta ? { title: meta.title.slice(0, 200), author: meta.author.slice(0, 100) } : null;
            }
            case 'media.youtube.close':
                this.close();
                return null;
            case 'media.youtube.hands':
                this.tellHands = true;
                return null;
            case 'media.youtube.thumbs':
                // Without the member's yes nothing is fetched from YouTube; the app draws its own stand-in.
                if (this.deps.consent.get(this.deps.serverId) !== 'granted') return [];
                return (await this.deps.thumbs?.(req.p.ids)) ?? [];
            case 'media.youtube.makeRoom':
                if (req.p.on !== this.snap.roomy || (req.p.height ?? 0) !== this.snap.need) this.set({ roomy: req.p.on, need: req.p.height ?? 0 });
                return null;
        }
        if (!this.snap.video) throw new MediaSlotError('MINIAPP_NOT_FOUND', 'No video is loaded');
        switch (req.m) {
            case 'media.youtube.play':
                this.want = 'play'; this.askedAt = this.now();
                if (this.snap.video && !this.snap.connected && this.now() - this.loadedAt > COVER_ANSWER_MS) this.reload(); // it never answered: a fresh one
                else this.command('playVideo', []);
                this.look(); break;
            case 'media.youtube.pause': this.want = 'pause'; this.command('pauseVideo', []); this.look(); break;
            case 'media.youtube.seek': this.command('seekTo', [req.p.seconds, true]); this.seconds = req.p.seconds; break;
            case 'media.youtube.rate': this.command('setPlaybackRate', [req.p.rate]); break;
        }
        return null;
    }

    private requireConsent(): Promise<void> {
        const c = this.deps.consent.get(this.deps.serverId);
        if (c === 'granted') { if (this.snap.consent !== 'granted') this.set({ consent: 'granted' }); return Promise.resolve(); }
        if (c === 'declined') return Promise.reject(new MediaSlotError('MINIAPP_NO_CONSENT', 'YouTube is off for this member'));
        if (!this.snap.asking) this.set({ asking: true });
        return new Promise((resolve, reject) => {
            this.consentWaiters.push((ok) => ok ? resolve() : reject(new MediaSlotError('MINIAPP_NO_CONSENT', 'The member chose not to load YouTube')));
        });
    }

    // ── Host-drawn consent (MediaSlot.tsx buttons) ──────────────────────────────────────────────

    answerConsent(ok: boolean): void {
        if (ok) this.deps.consent.grant(this.deps.serverId);
        else this.deps.consent.decline(this.deps.serverId);
        const consent = ok ? 'granted' : 'declined';
        this.set({ asking: false, consent });
        const waiters = this.consentWaiters;
        this.consentWaiters = [];
        for (const w of waiters) w(ok);
        this.emitState(true);
    }

    /** "Turn on videos" on the slot's bar after a "Not now": the app reloads on the consent change. */
    turnOn(): void { this.answerConsent(true); }

    // ── Player ──────────────────────────────────────────────────────────────────────────────────

    private load(videoId: string, start: number): void {
        this.seconds = start;
        this.duration = 0;
        this.want = 'play';
        this.seen = false;
        this.loadedAt = this.now();
        const quiet = this.now() - this.lastPlayerMsg > PLAYER_QUIET_MS;
        if (this.snap.video && this.ready && !this.snap.error && !quiet) {
            // Same frame, new video: no reload of YouTube's player.
            this.command('loadVideoById', [{ videoId, startSeconds: start }]);
            this.set({ video: { ...this.snap.video, id: videoId, start }, state: 'unstarted', error: null });
        } else {
            this.detach();
            this.set({ video: { id: videoId, start, key: ++this.keyCounter }, connected: false, state: 'unstarted', error: null });
        }
        this.coverTimer ??= setInterval(() => this.look(), 1000);
        this.look();
        this.emitState(true);
    }

    /** "Load again" on the cover: a fresh player, from where this one stopped. */
    reload(): void {
        const v = this.snap.video;
        if (!v || this.closed) return;
        const at = this.seconds;
        this.ready = false; // never the silent frame again
        this.load(v.id, at);
    }

    /** Works out the cover. Called on every change, and once a second because silence is what gives a stopped player away. */
    private look(): void {
        const s = this.snap;
        const now = this.now();
        let cover: MediaSlotSnapshot['cover'] = null;
        if (s.video && s.state !== 'error' && s.state !== 'ended') {
            // Nobody is waiting for a picture while it is paused: then a silent player is nothing to report (play loads it again).
            if (!s.connected) cover = now - this.loadedAt <= COVER_ANSWER_MS ? 'loading' : this.want === 'play' ? 'stopped' : 'paused';
            else if (now - Math.max(this.lastPlayerMsg, this.loadedAt, this.askedAt) > COVER_QUIET_MS) {
                if (this.want === 'play' && s.state !== 'paused') cover = 'stopped';
                // Told to pause and it never said it did: it had dropped the video before, and shows black instead of a still.
                else if (!this.seen || s.state !== 'paused') cover = 'paused';
            } else if (s.state === 'buffering' && this.want === 'play' && now - Math.max(this.movedAt, this.loadedAt, this.askedAt) > COVER_BUFFER_MS) cover = 'stopped';
            // Told to play and it answers, but it never did: it wants a press of the member's own, often behind a black picture.
            // ("unstarted" is left alone: that is also what an advertisement looks like.)
            else if (this.want === 'play' && (s.state === 'paused' || s.state === 'cued') && this.playedAt < Math.max(this.loadedAt, this.askedAt) && now - Math.max(this.loadedAt, this.askedAt) > COVER_WAIT_MS) cover = 'waiting';
        }
        if (cover !== s.cover) this.set({ cover });
    }

    private stopLooking(): void {
        if (this.coverTimer) { clearInterval(this.coverTimer); this.coverTimer = null; }
    }

    private close(): void {
        this.detach();
        this.stopLooking();
        this.set({ video: null, connected: false, state: 'closed', error: null, cover: null });
        this.emitState(true);
    }

    /** MediaSlot.tsx calls this from the iframe's `load` event. */
    attachFrame(win: { postMessage(msg: string, origin: string): void } | null): void {
        this.detach();
        if (!win) return;
        this.frame = win;
        this.frameWindow = win;
        // YouTube's own API script repeats "listening" until the player answers; so do we.
        const listen = () => { try { this.frame?.postMessage(listeningMessage(0), PLAYER_ORIGIN); } catch { /* frame gone */ } };
        listen();
        this.listenTimer = setInterval(() => { if (this.ready) this.stopListening(); else listen(); }, 250);
        setTimeout(() => this.stopListening(), 15_000);
    }

    private stopListening(): void {
        if (this.listenTimer) { clearInterval(this.listenTimer); this.listenTimer = null; }
    }

    private detach(): void {
        this.stopListening();
        this.frame = null;
        this.frameWindow = null;
        this.ready = false;
        this.queue = [];
    }

    private command(func: PlayerFunc, args: unknown[]): void {
        const msg = commandMessage(func, args, this.cmdId++);
        if (this.frame && this.ready) {
            try { this.frame.postMessage(msg, PLAYER_ORIGIN); } catch { /* frame gone */ }
        } else {
            // Before the player answered: keep the latest few (a seek then play is common).
            this.queue = [...this.queue.slice(-7), msg];
        }
    }

    /** Window `message` events (MediaSlot.tsx forwards them all; only our player's are read). */
    onWindowMessage(e: { origin: string; source: unknown; data: unknown }): void {
        const m = readPlayerMessage(e, this.frameWindow);
        if (!m) return;
        this.lastPlayerMsg = this.now();
        if (!this.ready) {
            this.ready = true;
            this.stopListening();
            const q = this.queue;
            this.queue = [];
            for (const msg of q) { try { this.frame?.postMessage(msg, PLAYER_ORIGIN); } catch { /* gone */ } }
            this.set({ connected: true });
        }
        if (m.kind === 'ready') { this.look(); return; }
        if (m.kind === 'captions') {
            // Off when a visit starts, whatever YouTube remembers. `setOption` is YouTube's documented call; its `track` option is
            // not documented. It also makes the player remember "off", so captions seen later were asked for by the viewer.
            if (!this.captionsSettled && m.has) {
                this.captionsSettled = true;
                if (m.on) this.command('setOption', ['captions', 'track', {}]);
            }
            return;
        }
        if (m.kind === 'error') {
            const error = m.code === 100 ? 'not_found' : m.code === 101 || m.code === 150 ? 'not_embeddable' : 'failed';
            this.set({ state: 'error', error, cover: null });
            this.emitState(true);
            return;
        }
        const i = m.info;
        const rated = i.rate !== undefined && i.rate !== this.rate;
        if (i.seconds !== undefined) { if (i.seconds !== this.seconds) this.movedAt = this.now(); this.seconds = i.seconds; }
        if (i.duration !== undefined && i.duration > 0) this.duration = i.duration;
        if (i.rate !== undefined) this.rate = i.rate;
        const changed = i.state !== undefined && i.state !== this.snap.state;
        if (changed) { this.movedAt = this.now(); this.set({ state: i.state! }); }
        if (this.snap.state === 'playing' || this.snap.state === 'paused') this.seen = true;
        if (this.snap.state === 'playing') this.playedAt = this.now();
        this.look();
        this.emitState(changed || rated);
    }

    private emitState(force: boolean): void {
        const t = this.now();
        const state = this.snap.state;
        if (this.trailing) { clearTimeout(this.trailing); this.trailing = null; }
        if (!force && state === this.lastEmittedState && t - this.lastEmit < STATE_EVENT_MIN_MS) {
            // A player that is not playing says little: what it just said (a jump while paused) must not be the word that gets lost.
            if (state !== 'playing') this.trailing = setTimeout(() => { this.trailing = null; this.emitState(true); }, STATE_EVENT_MIN_MS);
            return;
        }
        this.lastEmit = t;
        this.lastEmittedState = state;
        const ev: MediaStateEvent = {
            state, seconds: this.seconds, rate: this.rate, duration: this.duration,
            video_id: this.snap.video?.id ?? null, consent: this.snap.consent,
        };
        if (state === 'error' && this.snap.error) ev.error = this.snap.error;
        const hands = this.hands();
        if (hands !== undefined) ev.hands = hands;
        this.deps.emit(ev);
    }

    /** The app frame closed: nothing keeps playing, nobody keeps waiting. */
    dispose(): void {
        this.closed = true;
        this.detach();
        this.stopLooking();
        if (this.trailing) { clearTimeout(this.trailing); this.trailing = null; }
        const waiters = this.consentWaiters;
        this.consentWaiters = [];
        for (const w of waiters) w(false);
        this.set({ video: null, asking: false, state: 'closed', cover: null, roomy: false });
        this.listeners.clear();
    }
}
