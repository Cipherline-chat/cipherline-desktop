/**
 * `miniapps:*` IPC (contract §1). Registered through `ipcMain` AFTER `installIpcSenderGuard()`
 * wraps it, so every channel is origin-checked by construction (no per-handler check here).
 * Every argument is validated; none returns key material, sealed bytes of other channels or
 * tokens (M1).
 */
import { ensureRelease, type FetchLike } from './fetcher';
import { MiniappHostError } from './errors';
import { createMakerFetch, type MakerFetch } from './maker-fetch';
import { openRecord, sealRecord, type CryptoDeps, type RecordContext, type SealedRecord } from './crypto';
import type { Inbox } from './inbox';
import type { HelperCore } from './helper-core';
import type { MiniappsHost } from './host';
import { hostForBundle, type VerifyOptions } from './release';
import { MAX_BUDGET_BYTES } from './cache';
import type { DeveloperKeyPins } from './pins';
import type { ReleaseFloor } from './release-floor';
import { isValidAppDomain } from './domains';

export interface IpcLike {
    handle(channel: string, listener: (event: { sender: { id: number } }, ...args: unknown[]) => unknown): void;
}

export interface MiniappsIpcDeps {
    host: MiniappsHost;
    crypto: CryptoDeps;
    /** The private inbox's keys and seals (contract §16). */
    inbox?: Inbox;
    /** The helper connection's keys and seals (contract §37.1). */
    helper?: HelperCore;
    verify: (fresh?: boolean) => VerifyOptions;
    /** Fetches the signed key chain (signing-chain.md) before a release is verified; failures are ignored. */
    refreshChain?: (fetch: FetchLike, base: string) => Promise<void>;
    /** Exact API origins a release may be fetched from (e.g. https://api.cipherline.chat). */
    allowedApiOrigins: readonly string[];
    /** Builds the authenticated fetch for an API origin and bearer token (net.fetch in production). */
    makeFetch: (token: string) => FetchLike;
    /** Downloads from a self-hosted app's own server; the default sends nothing about the member (maker-fetch.ts). */
    makerFetch?: MakerFetch;
    persistRevoked?: (ids: string[]) => void;
    /** S5: this device's developer-key pins for "Not reviewed" installs. */
    pins?: DeveloperKeyPins;
    /** The newest release each install ran on this device; checked whenever the renderer says which install it is for. */
    floor?: ReleaseFloor;
}

const RELEASE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Starts the GET of `url` now, runs `first` beside it, and hands that answer to the one later `fetch(url)`. */
function alongside(net: FetchLike, url: string, releaseId: string, first: () => Promise<void> | undefined): { fetch: FetchLike; ready: Promise<void> } {
    let early = RELEASE_ID_RE.test(releaseId) ? net(url) : null;
    early?.catch(() => { /* reported by whoever asks for it */ });
    const fetch: FetchLike = (u) => {
        if (u !== url || !early) return net(u);
        const p = early;
        early = null;
        return p;
    };
    return { fetch, ready: Promise.resolve(first()) };
}

const rec = (v: unknown): Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'expected an object');
    return v as Record<string, unknown>;
};
const str = (v: unknown, w: string, max = 2048): string => {
    if (typeof v !== 'string' || v.length === 0 || v.length > max) throw new MiniappHostError('MINIAPP_BAD_INPUT', w);
    return v;
};

/** Results the renderer may see for a failure: the code and a short message, never a stack. */
function wrap<T>(fn: () => Promise<T> | T): Promise<{ ok: true; value: T } | { ok: false; code: string; message: string }> {
    return Promise.resolve().then(fn).then(
        (value) => ({ ok: true as const, value }),
        (e: unknown) => e instanceof MiniappHostError
            ? { ok: false as const, code: e.code, message: e.message }
            : { ok: false as const, code: 'MINIAPP_BAD_INPUT', message: 'request failed' },
    );
}

function ctxFrom(v: unknown): RecordContext {
    const o = rec(v);
    return {
        channel_id: str(o.channel_id, 'channel_id', 128), epoch: o.epoch as number, install_id: str(o.install_id, 'install_id', 128),
        session_id: str(o.session_id, 'session_id', 128), kind: o.kind as RecordContext['kind'], author_user_id: str(o.author_user_id, 'author_user_id', 128),
        author_device_id: str(o.author_device_id, 'author_device_id', 128), client_event_id: str(o.client_event_id, 'client_event_id', 128),
    };
}

export function registerMiniappsIpc(ipc: IpcLike, d: MiniappsIpcDeps): void {
    const { host } = d;
    const makerFetch = d.makerFetch ?? createMakerFetch();

    ipc.handle('miniapps:ensure-release', (_e, arg) => wrap(async () => {
        const a = rec(arg);
        const origin = str(a.api_origin, 'api_origin', 256);
        if (!d.allowedApiOrigins.includes(origin)) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'api_origin not allowed');
        // "Not reviewed" app (apps-store S5): verify against the developer key pinned for this install ONLY, and pin it
        // on this device on first sight (a different key later is refused: MINIAPP_KEY_CHANGED).
        const installId = a.install_id === undefined || a.install_id === null ? undefined : str(a.install_id, 'install_id', 64);
        let developerKey: string | undefined;
        if (a.developer_key !== undefined && a.developer_key !== null) {
            developerKey = str(a.developer_key, 'developer_key', 64);
            if (!d.pins) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'developer keys are not supported here');
            d.pins.check(str(installId, 'install_id', 64), developerKey);
        }
        const approved = a.approved_domains === undefined ? [] : a.approved_domains;
        if (!Array.isArray(approved) || approved.length > 8 || !approved.every(isValidAppDomain)) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'approved_domains');
        const approvedHost = a.approved_host === undefined || a.approved_host === null ? undefined : str(a.approved_host, 'approved_host', 253);
        const net = d.makeFetch(str(a.token, 'token', 4096));
        const base = `${origin}/v1/miniapps`;
        const releaseId = str(a.release_id, 'release_id', 64);
        // The release record is asked for while the key chain is being read (one wait instead of two). It is still only
        // verified after the chain is in (`d.verify` below), and `ensureRelease` checks the id before it uses either.
        const { fetch, ready } = alongside(net, `${base}/releases/${releaseId}`, releaseId, () => d.refreshChain?.(net, base));
        await ready;
        const r = await ensureRelease({
            releaseId, base, fetch, cache: host.cache, verify: d.verify(true),
            developerKey, approvedDomains: approved, makerFetch, approvedHost, floor: d.floor && installId !== undefined ? { installId, marks: d.floor } : undefined,
        });
        return { bundle_hash: r.bundle_hash, host: hostForBundle(r.bundle_hash), app_id: r.app_id, version: r.version, release_id: r.release_id };
    }));

    // A renderer that reloads or goes away takes its frames with it (they are its iframes); free their slots.
    const watched = new WeakSet<object>();
    const watchSender = (sender: unknown) => {
        const wc = sender as { id: number; on?: (ev: string, fn: (...a: unknown[]) => void) => void } | null;
        if (!wc || typeof wc.on !== 'function' || watched.has(wc)) return;
        watched.add(wc);
        const id = wc.id;
        wc.on('did-start-navigation', (...a: unknown[]) => {
            // Electron 2x: (details) with isMainFrame / isSameDocument; older: (event, url, isInPlace, isMainFrame).
            const d = a[0] as { isMainFrame?: boolean; isSameDocument?: boolean } | undefined;
            const main = d && typeof d.isMainFrame === 'boolean' ? d.isMainFrame : a[3] === true;
            const same = d && typeof d.isSameDocument === 'boolean' ? d.isSameDocument : a[2] === true;
            if (main && !same) host.closeFramesOf(id);
        });
        wc.on('render-process-gone', () => host.closeFramesOf(id));
        wc.on('destroyed', () => host.closeFramesOf(id));
    };
    ipc.handle('miniapps:frame-open', (e, arg) => wrap(() => { watchSender(e.sender); return host.openFrame(e.sender.id, str(rec(arg).bundle_hash, 'bundle_hash', 64)); }));
    ipc.handle('miniapps:frame-close', (e, arg) => wrap(() => {
        const id = str(rec(arg).frame_id, 'frame_id', 64);
        if (host.owns(e.sender.id, id)) host.closeFrame(id);
        return true;
    }));
    ipc.handle('miniapps:frame-visible', (e, arg) => wrap(() => {
        const a = rec(arg);
        host.setVisible(e.sender.id, str(a.frame_id, 'frame_id', 64), a.visible === true);
        return true;
    }));
    ipc.handle('miniapps:revoke', (_e, arg) => wrap(() => {
        const n = host.revokeRelease(str(rec(arg).release_id, 'release_id', 64));
        d.persistRevoked?.([...host.revokedIds()]);
        return { stopped: n };
    }));

    ipc.handle('miniapps:seal', (_e, arg) => wrap(() => {
        const a = rec(arg);
        return sealRecord(d.crypto, ctxFrom(a.ctx), str(a.type, 'type', 64), a.body, a.h === undefined ? undefined : rec(a.h));
    }));
    ipc.handle('miniapps:open', (_e, arg) => wrap(() => {
        const a = rec(arg);
        const s = rec(a.sealed);
        const sealed: SealedRecord = { nonce_b64: str(s.nonce_b64, 'nonce', 64), ciphertext_b64: str(s.ciphertext_b64, 'ciphertext', 2_000_000), signature_b64: str(s.signature_b64, 'signature', 128) };
        return openRecord(d.crypto, ctxFrom(a.ctx), sealed, str(a.author_identity_pub_b64, 'author key', 64));
    }));

    ipc.handle('miniapps:inbox', (_e, arg) => wrap(() => {
        const a = rec(arg);
        if (!d.inbox) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'no inbox on this host');
        return d.inbox.run(str(a.op, 'op', 32), a.args);
    }));

    ipc.handle('miniapps:helper', (_e, arg) => wrap(() => {
        const a = rec(arg);
        if (!d.helper) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'no helpers on this host');
        return d.helper.run(str(a.op, 'op', 32), a.args);
    }));

    ipc.handle('miniapps:cache-status', () => wrap(() => host.cache.status()));
    ipc.handle('miniapps:cache-set-budget', (_e, arg) => wrap(async () => {
        const n = rec(arg).budget_bytes;
        if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > MAX_BUDGET_BYTES * 4) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'budget_bytes');
        return host.cache.setBudget(n);
    }));
    ipc.handle('miniapps:cache-clear', () => wrap(async () => { await host.cache.clear(); return true; }));
    ipc.handle('miniapps:shelf-put', (_e, arg) => wrap(async () => {
        const a = rec(arg);
        if (!(a.sealed instanceof Uint8Array) || a.sealed.byteLength > 110 * 1024 * 1024) throw new MiniappHostError('MINIAPP_TOO_LARGE', 'shelf file');
        await host.cache.putShelfFile(str(a.install_id, 'install_id', 64), str(a.name, 'name', 128), a.sealed);
        return true;
    }));
    ipc.handle('miniapps:shelf-get', (_e, arg) => wrap(async () => {
        const a = rec(arg);
        return host.cache.getShelfFile(str(a.install_id, 'install_id', 64), str(a.name, 'name', 128));
    }));
    ipc.handle('miniapps:shelf-remove-install', (_e, arg) => wrap(async () => { await host.cache.removeInstallShelf(str(rec(arg).install_id, 'install_id', 64)); return true; }));
}
