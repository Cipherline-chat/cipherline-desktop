/**
 * Drives an app (the test apps' probes, the SDK client) against the REAL renderer host code: the bridge router and the
 * runtime handlers that AppFrame builds, wired to FakeBackend (an in-memory API) and a fake platform host (the
 * Electron/Next half: sealing, opening, frames). Nothing in `bridge/`, `runtime/`, `cards/` or `sync/` is faked.
 *
 * Callers must `vi.mock('../../api', ...)` BEFORE importing this file (see testapps.conformance.test.ts) so the host's
 * `miniappsApi` is the backend's.
 */
import { createBridgeRouter, type BridgeRouter } from '../../bridge/router';
import { createHostHandlers, type RuntimeDeps } from '../../runtime/handlers';
import { openRecord, rememberSelf, setMiniappsIdentity, _resetRecordsForTests } from '../../runtime/records';
import { _resetShelfForTests } from '../../runtime/shelf';
import { registerCallSoundHost, registerShelfEncoder } from '../../runtime/extensions';
import type { MiniappsPlatformHost, RecordCtx, SealedRecord } from '../../host';
import type { MiniappManifest } from '../../contract';
import { miniappsApi } from '../../api';
import { MediaSlotController } from '../../media/slotController';
import { MEDIA_METHODS } from '../../media/mediaParams';
import { MiniappError, type MiniappErrorCode } from '../../contract';
import { FakeBackend, type FakeUser } from './fakeBackend';
import { AppClient, createApi, ready } from '../../../../../../packages/miniapps-sdk/src';
import type { PortLike } from '../../../../../../packages/miniapps-sdk/src';
import type { ProbeEnv } from '../../../../../../packages/miniapps-test-apps/kit/probes';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const unb64 = (s: string) => Buffer.from(s, 'base64').toString('utf8');

/** The platform host's seal/open, modelled on what contract §7.3 promises: bound to its context, signed by the device. */
export const fakePlatformHost = (): MiniappsPlatformHost => ({
    prepare: async () => ({ frame_id: 'f1', frame_src: 'clapp://x/index.html' }),
    closeFrame: async () => undefined, setFrameVisible: async () => undefined, revoke: async () => undefined,
    seal: async (ctx: RecordCtx, type: string, body: unknown): Promise<SealedRecord> => ({
        nonce_b64: b64('nonce'), ciphertext_b64: b64(JSON.stringify({ ctx, type, body })), signature_b64: b64(`sig:${ctx.author_device_id}`),
    }),
    open: async (ctx: RecordCtx, sealed: SealedRecord, pub: string) => {
        const inner = JSON.parse(unb64(sealed.ciphertext_b64)) as { ctx: RecordCtx; type: string; body: unknown };
        if (unb64(sealed.signature_b64) !== `sig:${ctx.author_device_id}` || pub !== `pub:${ctx.author_device_id}`) throw Object.assign(new Error('bad signature'), { code: 'BAD_SIG' });
        if (JSON.stringify(inner.ctx) !== JSON.stringify(ctx)) throw Object.assign(new Error('aad mismatch'), { code: 'AAD' });
        return { type: inner.type, body: inner.body };
    },
    cacheUsage: async () => ({ used_bytes: 0, budget_bytes: 1 }), setCacheBudget: async () => undefined, clearCache: async () => undefined,
    onFrameStopped: () => () => undefined,
});

export interface Clock { t: number }

export interface HostMember {
    user: FakeUser;
    router: BridgeRouter;
    click(): void;
    cards: Array<{ title: string; body: string; button: unknown; sessionId?: string }>;
    toasts: string[];
    titles: string[];
    badges: Array<string | null>;
    fullscreen: boolean[];
    opened: string[];
    /** The `open` payload each move carried (rooms), beside `opened`. */
    openedWith: Array<string | null>;
    /** Events the host sent on its own (`members.changed`). */
    emitted: Array<[string, unknown]>;
    /** The host behind the router, for what AppFrame calls directly (pushes, `onHere`). */
    host: ReturnType<typeof createHostHandlers>;
    dialogs: import('../../cards/postDialogState').CardDialog[];
    me: ReturnType<FakeBackend['me']>;
    /** The host's media slot when the app holds media.youtube; `consent` is this member's stored answer. */
    media: MediaSlotController | null;
    consent: { granted: boolean };
    /** Connect an SDK client + probe env to this member's router. */
    connect(): Promise<ProbeEnv & { member: HostMember }>;
    /** Send a raw bridge request as this member (bypasses the SDK's local method check). */
    raw(m: string, p?: unknown): Promise<any>;
}

export interface CallState { in_call: boolean; can_speak: boolean; deafened: boolean }

export interface HostRig {
    backend: FakeBackend;
    clock: Clock;
    manifest: MiniappManifest;
    call: CallState;
    played: Array<{ bytes: number; volume: number }>;
    stops: number;
    addMember(name: string, manager?: boolean, capabilities?: MiniappManifest['capabilities'], at?: { sessionId?: string; surface?: 'settings'; deps?: Partial<RuntimeDeps>; user?: FakeUser }): HostMember;
    dispose(): void;
}

/** The re-encoder stand-in: sniffs from bytes like the real one (it uses WebCodecs, which node lacks). */
const sniff = (accept: readonly ('audio' | 'image')[], maxBytes: number) => async (input: ArrayBuffer) => {
    const b = new Uint8Array(input);
    const tag = (o: number, s: string) => [...s].every((c, i) => b[o + i] === c.charCodeAt(0));
    const refuse = (message: string, code = 'unsupported') => { throw Object.assign(new Error(message), { code }); };
    if (b.length < 12) refuse('too small', 'unsupported');
    let out: { class: 'audio' | 'image'; mime: string; bytes: Uint8Array; seconds?: number };
    if (tag(0, 'RIFF') && tag(8, 'WAVE')) { if (!accept.includes('audio')) refuse('no audio here'); out = { class: 'audio', mime: 'audio/webm', bytes: b, seconds: 1 }; }
    else if (b[0] === 0x89 && tag(1, 'PNG')) { if (!accept.includes('image')) refuse('no images here'); out = { class: 'image', mime: 'image/webp', bytes: b }; }
    else return refuse('not a supported audio or image file', 'program');
    return out;
    void maxBytes;
};

export function makeHostRig(manifest: MiniappManifest, backendIn?: FakeBackend): HostRig {
    const backend = backendIn ?? new FakeBackend(manifest);
    const clock: Clock = { t: 1_800_000_000_000 };
    const call: CallState = { in_call: false, can_speak: true, deafened: false };
    const played: Array<{ bytes: number; volume: number }> = [];
    const rig = { stops: 0 } as { stops: number };
    // utils/crypto.ts reads `window.crypto`; the node setup file gives `window` no crypto.
    const win = (globalThis as unknown as { window?: { crypto?: Crypto; btoa?: typeof btoa; atob?: typeof atob } }).window;
    if (win && !win.crypto) win.crypto = globalThis.crypto;
    if (win && !win.btoa) { win.btoa = globalThis.btoa; win.atob = globalThis.atob; }
    const realFetch = globalThis.fetch;
    globalThis.fetch = ((url: string, init?: never) => backend.fetch(url, init)) as typeof fetch;
    (globalThis as unknown as { electronAPI: unknown }).electronAPI = { getLatestChannelEpoch: async () => 3 };
    // the device directory lookup the host does through axios (identity keys of the author's devices)
    registerShelfEncoder(async (input, opts) => sniff(opts.accept, opts.maxBytes)(input));
    // The fake call keeps the real start rule: one per 200 ms, a press inside it waits, the newest wins.
    let soundTurn = 0;
    let soundStart = -Infinity;
    registerCallSoundHost({
        state: () => ({ in_call: call.in_call, can_speak: call.can_speak }),
        onChange: () => () => undefined,
        play: async (_viewer, sound, volume = 1) => {
            const bytes = await sound.load();
            if (!call.in_call) return 'not_in_call';
            if (!call.can_speak) return 'cannot_speak';
            if (call.deafened) return 'deafened';
            const turn = ++soundTurn;
            const wait = soundStart + 200 - clock.t;
            if (wait > 0) {
                await new Promise((r) => setTimeout(r, wait));
                if (turn !== soundTurn) return null;
            }
            soundStart = clock.t + Math.max(0, wait);
            played.push({ bytes: bytes.byteLength, volume });
            return null;
        },
        stop: () => { soundTurn++; rig.stops += 1; },
    });
    _resetRecordsForTests();
    _resetShelfForTests();

    const host = fakePlatformHost();
    // The host's shelf cache (Electron P3 shelfGet/shelfPut): in memory.
    const shelf = new Map<string, Uint8Array>();
    host.shelf = {
        get: async (i, f) => shelf.get(`${i}/${f}`) ?? null,
        put: async (i, f, b) => { shelf.set(`${i}/${f}`, b); },
        removeInstall: async () => undefined,
    };

    const members: HostMember[] = [];
    const addMember: HostRig['addMember'] = (name, manager = false, capabilities = manifest.capabilities, at = {}) => {
        const user = at.user ?? backend.addUser(name, manager);
        rememberSelf(backend.installId, user.userId, user.appUserId as never);
        const me = backend.me(user, capabilities);
        const cards: HostMember['cards'] = [], toasts: string[] = [], titles: string[] = [], badges: Array<string | null> = [], fullscreen: boolean[] = [], opened: string[] = [];
        const openedWith: Array<string | null> = [], emitted: Array<[string, unknown]> = [], dialogs: HostMember['dialogs'] = [];
        const consent = { granted: false };
        const mediaEvents: unknown[] = [];
        const media = capabilities.includes('media.youtube') ? new MediaSlotController({
            serverId: backend.serverId,
            consent: { get: () => (consent.granted ? 'granted' : 'unknown'), grant: () => { consent.granted = true; }, decline: () => undefined, revoke: () => { consent.granted = false; } },
            emit: (ev) => { mediaEvents.push(ev); }, now: () => clock.t,
        }) : null;
        const extraHandlers = media ? Object.fromEntries(MEDIA_METHODS.map((mm) => [mm, (p: Record<string, unknown>) => media.handle(mm, p).catch((e: unknown) => {
            const code = (e as { code?: string })?.code;
            throw new MiniappError(code && /^MINIAPP_/.test(code) ? code as MiniappErrorCode : 'MINIAPP_INTERNAL', (e as Error)?.message ?? 'media error');
        })])) : undefined;
        const identity = () => setMiniappsIdentity({ userId: user.userId, deviceId: user.deviceId });
        identity();
        const deps: RuntimeDeps = {
            view: { installId: backend.installId, channelId: backend.channelId, serverId: backend.serverId, appId: manifest.id, releaseId: me.release_id, sessionId: at.sessionId ?? backend.installId, layout: manifest.layouts[0] },
            manifest, me, settings: me.settings, token: user.userId, host, api: miniappsApi, locale: 'en-US',
            theme: () => ({ mode: 'dark', tokens: { '--bg': '#1e1f22' } }),
            serverOffsetMs: () => 0,
            memberName: (id) => [...backend.users.values()].find((u) => u.userId === id)?.name ?? null,
            rosterIds: () => [...backend.users.values()].map((u) => u.userId),
            sendCard: async (c) => { cards.push({ title: c.title, body: c.body, button: c.button, ...(c.session_id ? { sessionId: c.session_id } : {}) }); return `msg-${cards.length}`; },
            // The member's "Post" in the share dialog (an invite opens it too, owner 2026-12-20): recorded as posted.
            openCardDialog: async (d) => { dialogs.push(d); cards.push({ title: d.card.title, body: d.card.body, button: d.card.button, ...(d.card.session_id ? { sessionId: d.card.session_id } : {}) }); },
            newId: () => `00000000-0000-4000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`,
            ui: {
                setTitle: (t) => titles.push(t), toast: (t) => toasts.push(t), setBadge: (t) => badges.push(t),
                requestFullscreen: () => fullscreen.push(true), exitFullscreen: () => fullscreen.push(false), openSession: (s, payload) => { opened.push(s); openedWith.push(payload ?? null); },
            },
            ...(extraHandlers ? { extraHandlers } : {}),
            now: () => clock.t,
            openRecord: (r, kind) => openRecord(scopeRef(), r, kind),
            emit: (ev, p) => emitted.push([ev, p]),
            defer: (fn) => fn(),
            // As AppFrame does (the router exists by the time a method runs).
            pressed: () => router.activation.within(clock.t, 5000),
            ...(at.surface ? { surface: at.surface } : {}),
            ...at.deps,
        };
        const hostSide = createHostHandlers(deps);
        const { handlers, scope } = hostSide;
        const scopeRef = scope;
        // HOST_RIG_DEBUG=1 prints what a handler threw before the router turns it into MINIAPP_INTERNAL.
        const watched = !process.env.HOST_RIG_DEBUG ? handlers : Object.fromEntries(Object.entries(handlers).map(([k, fn]) => [k, async (p: Record<string, unknown>) => {
            try { return await fn(p); } catch (e) { if (!(e instanceof MiniappError)) console.error(`[host-rig] ${k} threw`, e); throw e; }
        }]));
        const router = createBridgeRouter({ capabilities: me.capabilities, handlers: watched, stripKeyFragments: async (v) => v, now: () => clock.t });
        const mkPort = (): PortLike => {
            const listeners: Array<(e: { data: unknown }) => void> = [];
            return {
                postMessage: (msg: unknown) => {
                    identity();
                    void router.handle(msg).then((res) => { for (const l of listeners) l({ data: res }); });
                },
                addEventListener: (_t, fn) => { listeners.push(fn); },
                start: () => undefined, close: () => undefined,
            };
        };
        const m: HostMember = {
            user, router, media, consent, openedWith, emitted, host: hostSide, dialogs, cards, toasts, titles, badges, fullscreen, opened, me,
            click: () => router.activation.note(clock.t),
            raw: (method, p) => { identity(); return router.handle({ v: 1, id: Math.floor(Math.random() * 1e9), m: method, ...(p === undefined ? {} : { p }) }); },
            async connect() {
                const client = new AppClient(mkPort(), { timeoutMs: 5000 });
                const ctx = await ready(client);
                return { client, ctx, api: createApi(client), mem: {}, member: m, sleep: async (ms) => { clock.t += ms; }, withoutPress: async (run) => { router.activation.consume(); return run(); } };
            },
        };
        members.push(m);
        return m;
    };
    return {
        backend, clock, manifest, call, played, addMember,
        get stops() { return rig.stops; },
        dispose() { globalThis.fetch = realFetch; registerShelfEncoder(null); registerCallSoundHost(null); setMiniappsIdentity(null); },
    } as HostRig;
}

export { openRecord };
