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
import { Miniapps } from '@cipherline/shared';
import { parseMediaRequest, type AppRect, type MediaRequest } from './mediaParams';
import { playerFor, type Outbound, type PlayerAdapter } from './players';
import { commandMessage, type MediaPlayerState, type PlayerMessage } from './youtubeProtocol';
import type { ConsentState, ConsentStore } from './youtubeConsent';
import type { Thumb } from './thumbs';

const { mediaRefOf, MEDIA_PROVIDER_NAMES } = Miniapps;
type MediaProvider = Miniapps.MediaProvider;

type MediaSlotCode = 'MINIAPP_BAD_REQUEST' | 'MINIAPP_NO_CONSENT' | 'MINIAPP_NOT_FOUND' | 'MINIAPP_UNSUPPORTED' | 'MINIAPP_INTERNAL';

export class MediaSlotError extends Error {
    readonly code: MediaSlotCode;
    constructor(code: MediaSlotCode, message: string) {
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
    /** Where the app put the video inside its own frame (`media.youtube.place`); null: the host decides (stage.ts mediaPlaces). */
    placed: AppRect | null;
    /** The app has a window of its own open: give the app more room, the video still in sight (contract §24). */
    roomy: boolean;
    /** The height the app says its controls need with the video above it (§24); 0: it does not say. */
    need: number;
    consent: ConsentState;
    /** The consent card is showing (an app asked to load a video). */
    asking: boolean;
    /** The site the card, the bar or the player is about. */
    provider: MediaProvider;
    /** The player to mount. `key` changes when the iframe must be recreated. `held`: loaded with `play: false`. */
    video: { id: string; start: number; key: number; held?: boolean } | null;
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
    /** Title lookup for a video key (the main process asks the site). Absent = no titles. */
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
    private frame: { postMessage(msg: Outbound, origin: string): void } | null = null;
    private adapter: PlayerAdapter | null = null;
    private frameWindow: unknown = null;
    private ready = false;
    private queue: Outbound[] = [];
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
    private loadSeq = 0;
    private leftAt = -Infinity;
    /** Set by whatever draws the player: does its frame have the keyboard, in a window that is in front? */
    private hasKeys: (() => boolean) | null = null;
    private trailing: ReturnType<typeof setTimeout> | null = null;
    /** Captions have been switched off for this visit (or were off already): from here on they are the viewer's own choice. */
    private captionsSettled = false;
    private tellHands = false;
    /** The member's volume the app set; put back on every new player. */
    private volume: { volume: number; muted?: boolean } | null = null;
    /** The member's own control of this app in their call (callsound `attachAppMedia`): 0 silent, 1 as the app set it. */
    private mix = 1;
    private mixed = false;

    constructor(deps: MediaSlotDeps) {
        this.deps = deps;
        this.snap = { consent: deps.consent.get(deps.serverId), asking: false, provider: 'youtube', video: null, connected: false, state: 'closed', error: null, cover: null, roomy: false, need: 0, placed: null };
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
                const provider = mediaRefOf(req.p.video_id)!.provider;
                const load = ++this.loadSeq;
                await this.requireConsent(provider);
                if (load !== this.loadSeq) return null; // the party moved on while the question stood
                this.load(req.p.video_id, req.p.start ?? 0, req.p.play ?? true);
                return null;
            }
            case 'media.youtube.info': {
                const provider = mediaRefOf(req.p.video_id)!.provider;
                if (this.deps.consent.get(this.deps.serverId, provider) !== 'granted') throw new MediaSlotError('MINIAPP_NO_CONSENT', `${MEDIA_PROVIDER_NAMES[provider]} is off for this member`);
                const meta = await this.deps.fetchMeta?.(req.p.video_id).catch(() => null);
                return meta ? { title: meta.title.slice(0, 200), author: meta.author.slice(0, 100) } : null;
            }
            case 'media.youtube.close':
                this.loadSeq++;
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
            case 'media.youtube.place':
                this.set({ placed: req.p.rect });
                return null;
            case 'media.youtube.volume':
                this.volume = req.p;
                // Said, not swallowed: the level is kept for the next video whose player takes one.
                if (this.adapter && !this.adapter.volume) throw new MediaSlotError('MINIAPP_UNSUPPORTED', `${MEDIA_PROVIDER_NAMES[this.adapter.provider]}'s player takes no volume from an app`);
                if (this.frame && this.ready) this.applyVolume();
                return null;
        }
        if (!this.snap.video) throw new MediaSlotError('MINIAPP_NOT_FOUND', 'No video is loaded');
        switch (req.m) {
            case 'media.youtube.play':
                this.want = 'play'; this.askedAt = this.now();
                if (this.snap.video && !this.snap.connected && this.now() - this.loadedAt > COVER_ANSWER_MS) this.reload(); // it never answered: a fresh one
                else if (this.mix > 0 || this.adapter?.volume) this.command(this.adapter?.play());
                this.look(); break;
            case 'media.youtube.pause': this.want = 'pause'; this.command(this.adapter?.pause()); this.look(); break;
            case 'media.youtube.seek': {
                const msgs = this.adapter?.seek(req.p.seconds);
                if (msgs && !msgs.length) throw new MediaSlotError('MINIAPP_UNSUPPORTED', 'a live stream has nothing to jump to');
                if (msgs) { this.command(msgs); this.seconds = req.p.seconds; }
                break;
            }
            case 'media.youtube.rate': {
                const msgs = this.adapter?.rate(req.p.rate);
                // At 1 there is nothing to change on a player that only has 1.
                if (msgs && !msgs.length && req.p.rate !== 1) throw new MediaSlotError('MINIAPP_UNSUPPORTED', 'this video site has no playback speed');
                this.command(msgs);
                break;
            }
        }
        return null;
    }

    private requireConsent(provider: MediaProvider): Promise<void> {
        const c = this.deps.consent.get(this.deps.serverId, provider);
        const name = MEDIA_PROVIDER_NAMES[provider];
        // A question about another site that nobody answered: it is over.
        if (this.snap.asking && this.snap.provider !== provider) { this.settle(false); this.set({ asking: false }); }
        if (c === 'granted') { if (this.snap.consent !== 'granted' || this.snap.provider !== provider) this.set({ consent: 'granted', provider }); return Promise.resolve(); }
        if (c === 'declined') {
            // The party is on a site this member turned down: what played before does not go on.
            this.close();
            this.set({ consent: 'declined', provider });
            this.emitState(true);
            return Promise.reject(new MediaSlotError('MINIAPP_NO_CONSENT', `${name} is off for this member`));
        }
        if (this.snap.video && this.snap.provider !== provider) this.close();
        if (!this.snap.asking || this.snap.provider !== provider) this.set({ asking: true, consent: 'unknown', provider });
        return new Promise((resolve, reject) => {
            this.consentWaiters.push((ok) => ok ? resolve() : reject(new MediaSlotError('MINIAPP_NO_CONSENT', `The member chose not to load ${name}`)));
        });
    }

    private settle(ok: boolean): void {
        const waiters = this.consentWaiters;
        this.consentWaiters = [];
        for (const w of waiters) w(ok);
    }

    // ── Host-drawn consent (MediaSlot.tsx buttons) ──────────────────────────────────────────────

    answerConsent(ok: boolean): void {
        if (ok) this.deps.consent.grant(this.deps.serverId, this.snap.provider);
        else this.deps.consent.decline(this.deps.serverId, this.snap.provider);
        this.set({ asking: false, consent: ok ? 'granted' : 'declined' });
        this.settle(ok);
        this.emitState(true);
    }

    /** "Turn on videos" on the slot's bar after a "Not now": the app reloads on the consent change. */
    turnOn(): void { this.answerConsent(true); }

    // ── Player ──────────────────────────────────────────────────────────────────────────────────

    private load(videoId: string, start: number, play = true): void {
        this.seconds = start;
        this.duration = 0;
        this.rate = 1;
        this.want = play ? 'play' : 'pause';
        const held = play ? {} : { held: true };
        this.seen = false;
        this.loadedAt = this.now();
        const quiet = this.now() - this.lastPlayerMsg > PLAYER_QUIET_MS;
        const same = this.adapter?.sameFrameLoad && this.snap.video && mediaRefOf(this.snap.video.id)?.provider === mediaRefOf(videoId)?.provider;
        if (same && this.snap.video && this.ready && !this.snap.error && !quiet) {
            // Same frame, new video: no reload of YouTube's player.
            this.command(this.adapter!.sameFrameLoad!(videoId, start, play));
            this.set({ video: { id: videoId, start, key: this.snap.video.key, ...held }, state: 'unstarted', error: null });
        } else {
            this.detach();
            this.adapter = playerFor(videoId);
            this.set({ video: { id: videoId, start, key: ++this.keyCounter, ...held }, connected: false, state: 'unstarted', error: null });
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
        const waitingToStart = !!s.video?.held && this.want === 'pause' && s.connected && this.playedAt < this.loadedAt;
        if (s.video && s.state !== 'error' && s.state !== 'ended' && !waitingToStart) {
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

    /** The adapter of the frame on screen: MediaSlot.tsx builds the frame's address and attributes from it. */
    player(): PlayerAdapter | null { return this.adapter; }

    /** MediaSlot.tsx calls this as the iframe appears, and again from its `load` event (a player may speak before that). */
    attachFrame(win: { postMessage(msg: Outbound, origin: string): void } | null): void {
        if (!win) { this.detach(); return; }
        if (win !== this.frameWindow) {
            this.detach();
            this.frame = win;
            this.frameWindow = win;
        }
        if (this.ready) return;
        this.stopListening();
        // YouTube's own API script repeats "listening" until the player answers; so do we, each site in its own words.
        const listen = () => { for (const m of this.adapter?.hello() ?? []) this.send(m); };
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

    private send(msg: Outbound): void {
        if (!this.frame || !this.adapter) return;
        try { this.frame.postMessage(msg, this.adapter.origin); } catch { /* frame gone */ }
    }

    private applyVolume(): void {
        if (!this.mixed) {
            if (this.volume) for (const m of this.adapter?.volume?.(this.volume.volume, this.volume.muted) ?? []) this.send(m);
            return;
        }
        const base = this.volume ?? { volume: 100 };
        const level = this.mix === 0 ? base.volume : Math.min(100, Math.round(base.volume * this.mix));
        for (const m of this.adapter?.volume?.(level, this.mix === 0 || !!base.muted) ?? []) this.send(m);
        // A player that takes no volume (Twitch) is paused instead.
        if (this.adapter && !this.adapter.volume && this.mix === 0) for (const m of this.adapter.pause()) this.send(m);
    }

    /** My volume, mute, a moderator's mute or deafen for this app in my call. */
    setCallMix(scale: number): void {
        if (!Number.isFinite(scale) || scale === this.mix) return;
        const was = this.mix;
        this.mix = Math.max(0, scale);
        this.mixed = true;
        if (!this.frame || !this.ready) return;
        this.applyVolume();
        if (was === 0 && this.adapter && !this.adapter.volume && this.want === 'play') this.command(this.adapter.play());
    }

    /** A moderator disconnected the app from the call: its player closes. */
    stop(): void {
        if (this.closed) return;
        this.loadSeq++;
        this.close();
    }

    private command(msgs: Outbound[] | undefined): void {
        for (const msg of msgs ?? []) {
            if (this.frame && this.ready) this.send(msg);
            // Before the player answered: keep the latest few (a seek then play is common).
            else this.queue = [...this.queue.slice(-7), msg];
        }
    }

    /** Window `message` events (MediaSlot.tsx forwards them all; only our player's are read). */
    onWindowMessage(e: { origin: string; source: unknown; data: unknown }): void {
        const adapter = this.adapter;
        if (!adapter || e.origin !== adapter.origin || !this.frameWindow || e.source !== this.frameWindow) return;
        for (const m of adapter.read(e.data)) this.heard(m, adapter);
    }

    private heard(m: PlayerMessage, adapter: PlayerAdapter): void {
        if (adapter !== this.adapter) return;
        this.lastPlayerMsg = this.now();
        if (!this.ready) {
            this.ready = true;
            this.stopListening();
            for (const msg of adapter.subscribe()) this.send(msg);
            const q = this.queue;
            this.queue = [];
            for (const msg of q) this.send(msg);
            this.applyVolume();
            this.set({ connected: true });
        }
        if (m.kind === 'ready') { this.look(); return; }
        if (m.kind === 'captions') {
            // Off when a visit starts, whatever YouTube remembers. `setOption` is YouTube's documented call; its `track` option is
            // not documented. It also makes the player remember "off", so captions seen later were asked for by the viewer.
            if (!this.captionsSettled && m.has) {
                this.captionsSettled = true;
                if (m.on) this.command([commandMessage('setOption', ['captions', 'track', {}], 0)]);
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
        this.settle(false);
        this.set({ video: null, asking: false, state: 'closed', cover: null, roomy: false });
        this.listeners.clear();
    }
}
