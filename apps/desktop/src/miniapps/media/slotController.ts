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
}

export interface MediaSlotSnapshot {
    consent: ConsentState;
    /** The consent card is showing (an app asked to load a video). */
    asking: boolean;
    /** The player to mount. `key` changes when the iframe must be recreated. */
    video: { id: string; start: number; key: number } | null;
    /** The player answered our "listening" (sync works). False for a while after mount. */
    connected: boolean;
    state: MediaPlayerState;
    error: MediaStateEvent['error'] | null;
}

export interface MediaSlotDeps {
    serverId: string;
    consent: ConsentStore;
    /** Sends a `media.state` event to the app frame. */
    emit(ev: MediaStateEvent): void;
    /** YouTube title lookup (the main process's oEmbed fetch). Absent = no titles. */
    fetchMeta?(videoId: string): Promise<{ title: string; author: string } | null>;
    now?(): number;
}

/** Minimum gap between two `media.state` events that carry no state change. */
export const STATE_EVENT_MIN_MS = 200;
/** A playing YouTube player reports several times a second; one silent this long has dropped its video. */
export const PLAYER_QUIET_MS = 5000;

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

    constructor(deps: MediaSlotDeps) {
        this.deps = deps;
        this.snap = { consent: deps.consent.get(deps.serverId), asking: false, video: null, connected: false, state: 'closed', error: null };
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
        }
        if (!this.snap.video) throw new MediaSlotError('MINIAPP_NOT_FOUND', 'No video is loaded');
        switch (req.m) {
            case 'media.youtube.play': this.command('playVideo', []); break;
            case 'media.youtube.pause': this.command('pauseVideo', []); break;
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
        const quiet = this.now() - this.lastPlayerMsg > PLAYER_QUIET_MS;
        if (this.snap.video && this.ready && !this.snap.error && !quiet) {
            // Same frame, new video: no reload of YouTube's player.
            this.command('loadVideoById', [{ videoId, startSeconds: start }]);
            this.set({ video: { ...this.snap.video, id: videoId, start }, state: 'unstarted', error: null });
        } else {
            this.detach();
            this.set({ video: { id: videoId, start, key: ++this.keyCounter }, connected: false, state: 'unstarted', error: null });
        }
        this.emitState(true);
    }

    private close(): void {
        this.detach();
        this.set({ video: null, connected: false, state: 'closed', error: null });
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
        if (m.kind === 'ready') return;
        if (m.kind === 'error') {
            const error = m.code === 100 ? 'not_found' : m.code === 101 || m.code === 150 ? 'not_embeddable' : 'failed';
            this.set({ state: 'error', error });
            this.emitState(true);
            return;
        }
        const i = m.info;
        if (i.seconds !== undefined) this.seconds = i.seconds;
        if (i.duration !== undefined && i.duration > 0) this.duration = i.duration;
        if (i.rate !== undefined) this.rate = i.rate;
        const changed = i.state !== undefined && i.state !== this.snap.state;
        if (changed) this.set({ state: i.state! });
        this.emitState(changed);
    }

    private emitState(force: boolean): void {
        const t = this.now();
        const state = this.snap.state;
        if (!force && state === this.lastEmittedState && t - this.lastEmit < STATE_EVENT_MIN_MS) return;
        this.lastEmit = t;
        this.lastEmittedState = state;
        const ev: MediaStateEvent = {
            state, seconds: this.seconds, rate: this.rate, duration: this.duration,
            video_id: this.snap.video?.id ?? null, consent: this.snap.consent,
        };
        if (state === 'error' && this.snap.error) ev.error = this.snap.error;
        this.deps.emit(ev);
    }

    /** The app frame closed: nothing keeps playing, nobody keeps waiting. */
    dispose(): void {
        this.closed = true;
        this.detach();
        const waiters = this.consentWaiters;
        this.consentWaiters = [];
        for (const w of waiters) w(false);
        this.set({ video: null, asking: false, state: 'closed' });
        this.listeners.clear();
    }
}
