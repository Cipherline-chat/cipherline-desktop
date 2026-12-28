/**
 * The platform half of the host, seen from the renderer. Electron (work package P3) exposes it as
 * `window.electronAPI.miniapps` through preload; Cipherline Next (P4) exposes the SAME object from its renderer shim,
 * so everything in `src/miniapps/` runs unchanged on both desktops. Keys, sealing, the `clapp:` scheme, the bundle
 * cache and the CPU/memory monitor live there; the renderer only ever sees opened app records and frame addresses.
 *
 * `RawMiniappsHost` is that preload surface as P3 ships it (every call answers `{ok, value}` or `{ok:false, code}`).
 * `MiniappsPlatformHost` is what the rest of `src/miniapps/` uses: the same calls, unwrapped, with errors thrown as
 * `MiniappHostCallError`. This file is the one place the renderer touches the preload object, so a host that lacks
 * it (an older build, the website) shows "This version of Cipherline can't open apps yet" instead of throwing.
 *
 * Frame addresses always come from `frameOpen` (Electron `clapp://<hash>/…`, Next on WebView2
 * `http://clapp.localhost/<hash>/…`); the renderer never builds one.
 */
import { Miniapps } from '@cipherline/shared';
import { API_BASE, APP_VERSION } from '../constants';
import type { WebHost, WebHostEvent } from './web/policy';

type Wrapped<T> = Promise<{ ok: true; value: T } | { ok: false; code: string; message: string }>;

/** contract §7.3 record context, as the platform host binds it into the AAD and the signature. */
export interface RecordCtx {
    channel_id: string;
    epoch: number;
    install_id: string;
    session_id: string;
    kind: 'event' | 'snapshot' | 'file_meta' | 'notice';
    author_user_id: string;
    author_device_id: string;
    client_event_id: string;
}
/** What the host says in its own name inside a record (contract §7.3): the author's own AppUserId, the event number a snapshot covers. */
export interface HostFacts { a?: string; n?: number }
export interface SealedRecord { nonce_b64: string; ciphertext_b64: string; signature_b64: string }

export interface RawMiniappsHost {
    /** `developer_key` + `install_id`: a Not reviewed install (S5), verified against that pinned key only;
     *  `approved_domains`: a connected app's websites as the server's admin approved them;
     *  `approved_host`: the hostname the member agreed to download a self-hosted app from. */
    ensureRelease(a: { release_id: string; api_origin: string; client_version?: string; token: string; developer_key?: string; install_id?: string; approved_domains?: string[]; approved_host?: string }): Wrapped<{ bundle_hash: string; host: string; app_id: string; version: string; release_id: string }>;
    frameOpen(a: { bundle_hash: string }): Wrapped<{ frameId: string; url: string; host: string }>;
    frameClose(a: { frame_id: string }): Wrapped<unknown>;
    frameVisible(a: { frame_id: string; visible: boolean }): Wrapped<unknown>;
    revoke(a: { release_id: string }): Wrapped<unknown>;
    seal(a: { ctx: RecordCtx; type: string; body: unknown; h?: HostFacts }): Wrapped<SealedRecord>;
    open(a: { ctx: RecordCtx; sealed: SealedRecord; author_identity_pub_b64: string }): Wrapped<{ type: string; body: unknown; h?: HostFacts }>;
    cacheStatus(): Wrapped<{ used_bytes?: number; budget_bytes?: number; apps?: Array<{ app_id: string; bytes: number }> } & Record<string, unknown>>;
    cacheSetBudget(a: { budget_bytes: number }): Wrapped<unknown>;
    cacheClear(): Wrapped<unknown>;
    shelfPut?(a: { install_id: string; name: string; sealed: Uint8Array }): Wrapped<unknown>;
    shelfGet?(a: { install_id: string; name: string }): Wrapped<Uint8Array | null>;
    shelfRemoveInstall?(a: { install_id: string }): Wrapped<unknown>;
    /** The private inbox's keys, signatures and seals (contract §16.3): keys never reach the renderer. */
    inbox?(a: { op: string; args: Record<string, unknown> }): Wrapped<unknown>;
    helper?(a: { op: string; args: Record<string, unknown> }): Wrapped<unknown>;
    onFrameStopped(cb: (x: { frame_id: string; reason: string }) => void): () => void;
    onPointerDown?(cb: (p: { x: number; y: number }) => void): () => void;
    /** Enter or Space was the member's press on an app (contract §4.6). Optional per host. */
    onPressKey?(cb: () => void): () => void;
    /** Some key went to an app's frame. Optional per host. */
    onFrameKey?(cb: () => void): () => void;
    onFrameEscape?(cb: () => void): () => void;
    /** The web slot (contract §9.7). Absent on hosts that cannot show a website. */
    web?: {
        open(a: unknown): Wrapped<unknown>; set(a: unknown): Wrapped<unknown>; place(a: unknown): Wrapped<unknown>; go(a: unknown): Wrapped<unknown>; close(a: unknown): Wrapped<unknown>;
        still(a: unknown): Wrapped<Uint8Array | null>; address(a: unknown): Wrapped<string | null>; picked?(a: unknown): Wrapped<unknown>; snapshot?(a: unknown): Wrapped<unknown>; focus?(a: unknown): Wrapped<unknown>;
        onEvent(cb: (e: unknown) => void): () => void;
    };
}

export class MiniappHostCallError extends Error {
    readonly code: string;
    constructor(code: string, message: string) { super(message); this.code = code; }
}

/** `busy` stops nothing: the app is heavy, the member is told and chooses. */
export type FrameStopReason = 'memory' | 'cpu' | 'navigated' | 'disabled' | 'failed' | 'keyboard' | 'busy';

export interface MiniappsPlatformHost {
    /** Fetch (or reuse from the cache) and verify a release, then open a frame slot for it (contract §3, §4.2). */
    prepare(req: { release_id: string; token: string; trust?: { developer_key?: string; install_id?: string; approved_domains?: string[]; approved_host?: string } }): Promise<{ frame_id: string; frame_src: string }>;
    /** Gets an app ready before it is pressed (fetch and verify only, no frame). Best effort. */
    warm?(req: { release_id: string; token: string; trust?: { developer_key?: string; install_id?: string; approved_domains?: string[]; approved_host?: string } }): Promise<void>;
    closeFrame(frameId: string): Promise<void>;
    setFrameVisible(frameId: string, visible: boolean): Promise<void>;
    /** Kill switch (contract §11.5): the host refuses this release from now on. */
    revoke(releaseId: string): Promise<void>;
    seal(ctx: RecordCtx, type: string, body: unknown, h?: HostFacts): Promise<SealedRecord>;
    /** Opens one record; throws when it does not authenticate (M5: the caller drops it). */
    open(ctx: RecordCtx, sealed: SealedRecord, authorIdentityPubB64: string): Promise<{ type: string; body: unknown; h?: HostFacts }>;
    cacheUsage(): Promise<{ used_bytes: number; budget_bytes: number }>;
    setCacheBudget(bytes: number): Promise<void>;
    clearCache(): Promise<void>;
    /** Encrypted shelf files cached on this device (they stay sealed with their file key). Optional per host. */
    shelf?: { get(installId: string, fileId: string): Promise<Uint8Array | null>; put(installId: string, fileId: string, sealed: Uint8Array): Promise<void>; removeInstall(installId: string): Promise<void> };
    /** Absent on a host that can not do private forms; the form calls then say so. */
    inbox?<T = unknown>(op: string, args: Record<string, unknown>): Promise<T>;
    /** The helper connection's seals (contract §37.1). */
    helper?<T = unknown>(op: string, args: Record<string, unknown>): Promise<T>;
    /** The monitor stopped a frame (memory, CPU) or the frame tried to leave its page (contract §4.3, §4.4). */
    onFrameStopped(cb: (e: { frame_id: string; reason: FrameStopReason }) => void): () => void;
    /** Mouse presses in this window as the main process saw them (window coordinates). Optional per host. */
    onPointerDown?(cb: (p: { x: number; y: number }) => void): () => void;
    /** Enter or Space was the member's press on an app (contract §4.6). Optional per host. */
    onPressKey?(cb: () => void): () => void;
    /** Some key went to an app's frame. Optional per host. */
    onFrameKey?(cb: () => void): () => void;
    onFrameEscape?(cb: () => void): () => void;
    /** Shows a website an admin listed in the host's own view (contract §9.7). Null on hosts without it. */
    web?: WebHost | null;
}

const REQUIRED: Array<keyof RawMiniappsHost> = ['ensureRelease', 'frameOpen', 'frameClose', 'frameVisible', 'seal', 'open', 'cacheStatus', 'cacheSetBudget', 'cacheClear', 'onFrameStopped'];

async function unwrap<T>(p: Wrapped<T>): Promise<T> {
    const r = await p;
    if (r && r.ok) return r.value;
    throw new MiniappHostCallError((r as { code?: string })?.code ?? 'MINIAPP_HOST', (r as { message?: string })?.message ?? 'host call failed');
}

function stopReason(raw: string): FrameStopReason {
    if (raw === 'memory' || raw === 'cpu' || raw === 'busy') return raw;
    if (raw === 'left_page' || raw === 'navigated') return 'navigated';
    if (raw === 'revoked') return 'disabled';
    return 'failed';
}

/** The API origin P3 checks against its allow-list. */
export function apiOrigin(): string {
    try { return new URL(API_BASE, globalThis.location?.href).origin; } catch { return ''; }
}

/** Releases this window's host verified against Cipherline's store keys and that carry a Cipherline id. */
const ownReleases = new Set<string>();
export function markOwnRelease(releaseId: string, own: boolean): void { if (own) ownReleases.add(releaseId); else ownReleases.delete(releaseId); }
export const isOwnRelease = (releaseId: string): boolean => ownReleases.has(releaseId);

export function wrapRawHost(raw: RawMiniappsHost): MiniappsPlatformHost {
    // One download at a time per app: a press while it is still warming waits for that one, never a second writer.
    const underway = new Map<string, ReturnType<typeof ensure>>();
    function ensure({ release_id, token, trust }: { release_id: string; token: string; trust?: { developer_key?: string; install_id?: string; approved_domains?: string[]; approved_host?: string } }) {
        return unwrap(raw.ensureRelease({ release_id, api_origin: apiOrigin(), client_version: APP_VERSION, token, ...(trust ?? {}) }));
    }
    const ensureOnce = (req: Parameters<typeof ensure>[0]): ReturnType<typeof ensure> => {
        const key = JSON.stringify([req.release_id, req.trust ?? null]);
        let p = underway.get(key);
        if (!p) {
            p = ensure(req);
            underway.set(key, p);
            const done = () => { underway.delete(key); };
            p.then(done, done);
        }
        return p;
    };
    return {
        async warm(req) { await ensureOnce(req); },
        async prepare({ release_id, token, trust }) {
            const rel = await ensureOnce({ release_id, token, trust });
            // With a developer's key the signature says nothing about Cipherline, whatever the id is.
            markOwnRelease(release_id, !trust?.developer_key && typeof rel.app_id === 'string' && Miniapps.isFirstPartyAppId(rel.app_id));
            const f = await unwrap(raw.frameOpen({ bundle_hash: rel.bundle_hash }));
            return { frame_id: f.frameId, frame_src: f.url };
        },
        async closeFrame(frameId) { await unwrap(raw.frameClose({ frame_id: frameId })); },
        async setFrameVisible(frameId, visible) { await unwrap(raw.frameVisible({ frame_id: frameId, visible })); },
        async revoke(releaseId) { await unwrap(raw.revoke({ release_id: releaseId })); },
        seal: (ctx, type, body, h) => unwrap(raw.seal({ ctx, type, body, ...(h ? { h } : {}) })),
        open: (ctx, sealed, pub) => unwrap(raw.open({ ctx, sealed, author_identity_pub_b64: pub })),
        async cacheUsage() {
            const s = await unwrap(raw.cacheStatus());
            return { used_bytes: Number(s.used_bytes ?? 0) || 0, budget_bytes: Number(s.budget_bytes ?? 0) || 0 };
        },
        async setCacheBudget(bytes) { await unwrap(raw.cacheSetBudget({ budget_bytes: bytes })); },
        async clearCache() { await unwrap(raw.cacheClear()); },
        ...(raw.shelfGet && raw.shelfPut && raw.shelfRemoveInstall ? {
            shelf: {
                get: async (installId: string, fileId: string) => { const v = await unwrap(raw.shelfGet!({ install_id: installId, name: fileId })); return v instanceof Uint8Array ? v : null; },
                put: async (installId: string, fileId: string, sealed: Uint8Array) => { await unwrap(raw.shelfPut!({ install_id: installId, name: fileId, sealed })); },
                removeInstall: async (installId: string) => { await unwrap(raw.shelfRemoveInstall!({ install_id: installId })); },
            },
        } : {}),
        ...(raw.inbox ? { inbox: <T,>(op: string, args: Record<string, unknown>) => unwrap(raw.inbox!({ op, args })) as Promise<T> } : {}),
        ...(raw.helper ? { helper: <T,>(op: string, args: Record<string, unknown>) => unwrap(raw.helper!({ op, args })) as Promise<T> } : {}),
        onFrameStopped: (cb) => raw.onFrameStopped(x => cb({ frame_id: String(x.frame_id), reason: stopReason(String(x.reason)) })),
        ...(raw.onPointerDown ? { onPointerDown: (cb: (p: { x: number; y: number }) => void) => raw.onPointerDown!(cb) } : {}),
        ...(raw.onPressKey ? { onPressKey: (cb: () => void) => raw.onPressKey!(cb) } : {}),
        web: raw.web ? {
            open: async (a) => { await unwrap(raw.web!.open(a)); }, set: async (a) => { await unwrap(raw.web!.set(a)); }, place: async (a) => { await unwrap(raw.web!.place(a)); },
            go: async (a) => { await unwrap(raw.web!.go(a)); }, close: async (a) => { await unwrap(raw.web!.close(a)); },
            still: async (a) => { const v = await unwrap(raw.web!.still(a)); return v instanceof Uint8Array ? v : null; },
            address: async (a) => { const v = await unwrap(raw.web!.address(a)); return typeof v === 'string' ? v : null; },
            ...(raw.web.picked ? { picked: async (a: { slot: string }) => { const v = await unwrap(raw.web!.picked!(a)) as { url?: unknown; link?: unknown; typed?: unknown } | null; return v && typeof v.url === 'string' ? { url: v.url, link: v.link === true, typed: v.typed !== false } : null; } } : {}),
            ...(raw.web.snapshot ? { snapshot: async (a: Parameters<NonNullable<WebHost['snapshot']>>[0]) => { const v = await unwrap(raw.web!.snapshot!(a)) as { bytes?: unknown; width?: unknown; height?: unknown } | null; return v && v.bytes instanceof Uint8Array && typeof v.width === 'number' && typeof v.height === 'number' ? { bytes: v.bytes, width: v.width, height: v.height } : null; } } : {}),
            ...(raw.web.focus ? { focus: async (a: { slot: string }) => { await unwrap(raw.web!.focus!(a)); } } : {}),
            onEvent: (cb) => raw.web!.onEvent((e) => { if (e && typeof e === 'object') cb(e as WebHostEvent); }),
        } : null,
        ...(raw.onFrameKey ? { onFrameKey: (cb: () => void) => raw.onFrameKey!(cb) } : {}),
        ...(raw.onFrameEscape ? { onFrameEscape: (cb: () => void) => raw.onFrameEscape!(cb) } : {}),
    };
}

type Win = { electronAPI?: { miniapps?: Partial<RawMiniappsHost> } };

let override: MiniappsPlatformHost | null = null;
let wrapped: { raw: unknown; host: MiniappsPlatformHost } | null = null;
/** Tests and the UI harness install a fake host here. */
export function setMiniappsHostForTests(h: MiniappsPlatformHost | null): void { override = h; }

/** The platform host, or null when this desktop build cannot run apps. */
export function miniappsHost(): MiniappsPlatformHost | null {
    if (override) return override;
    const raw = (globalThis as unknown as Win).electronAPI?.miniapps;
    if (!raw) return null;
    for (const k of REQUIRED) if (typeof raw[k] !== 'function') return null;
    if (wrapped?.raw !== raw) wrapped = { raw, host: wrapRawHost(raw as RawMiniappsHost) };
    return wrapped.host;
}

/**
 * The bot client's `#k=` stripper (`electronAPI.apps.stripKeyFragments`), with a fail-closed fallback. Bytes (a picture, a
 * file) are set aside first and put back after: there is no fragment to find in them, and the helper walks an ArrayBuffer
 * as an empty object, which would hand the app nothing.
 */
export async function stripKeyFragments<T>(value: T): Promise<T> {
    const api = (globalThis as unknown as { electronAPI?: { apps?: { stripKeyFragments?: <V>(v: V) => Promise<{ value: V }> } } }).electronAPI?.apps;
    if (!api?.stripKeyFragments) return fallbackStrip(value);
    const mark = `\u0000bytes:${Math.random().toString(36).slice(2)}:`;
    const held: unknown[] = [];
    const swap = (x: unknown): unknown => {
        if (x instanceof ArrayBuffer || ArrayBuffer.isView(x)) return `${mark}${held.push(x) - 1}`;
        if (Array.isArray(x)) return x.map(swap);
        if (x && typeof x === 'object') return remake(x, swap, k => k);
        return x;
    };
    const back = (x: unknown): unknown => {
        if (typeof x === 'string') return x.startsWith(mark) ? held[Number(x.slice(mark.length))] : x;
        if (Array.isArray(x)) return x.map(back);
        if (x && typeof x === 'object') return remake(x, back, k => k);
        return x;
    };
    return back((await api.stripKeyFragments(swap(value))).value) as T;
}

/** A copy of an object, key by key (defineProperty, so a "__proto__" key stays a property). */
function remake(x: object, each: (v: unknown) => unknown, key: (k: string) => string): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(x)) Object.defineProperty(out, key(k), { value: each(val), enumerable: true, writable: true, configurable: true });
    return out;
}

/** A whole string that is only a colour (`members.get`'s `color`): not a fragment of anything. */
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * Used only where the bot helper is absent (tests, the UI harness). It removes EVERY `#...` fragment and its encoded
 * form, which is stricter than the bot helper (that one keeps fragments without a k= / sk= parameter).
 */
function fallbackStrip<T>(v: T): T {
    const s = (x: string) => x.replace(/#[^\s#"'<>()[\]{}`]*/g, '').replace(/%23[^\s#"'<>()[\]{}`]*/gi, '');
    const walk = (x: unknown): unknown => {
        if (typeof x === 'string') return HEX_COLOR.test(x) ? x : s(x);
        if (Array.isArray(x)) return x.map(walk);
        if (x && typeof x === 'object' && !(x instanceof ArrayBuffer) && !ArrayBuffer.isView(x)) return remake(x, walk, s);
        return x;
    };
    return walk(v) as T;
}
