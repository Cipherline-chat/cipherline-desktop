/**
 * Entry point for main.ts (two one-line hooks):
 *   1. `CLAPP_PRIVILEGED_SCHEME` goes into the existing `protocol.registerSchemesAsPrivileged([...])`
 *      array (Electron accepts one call, before `ready`).
 *   2. `installMiniapps({...})` runs once after `ready` and after `installIpcSenderGuard()`.
 */
import { pressZoom } from './pointer-zoom';
import { KeyGate, pressPoint } from './member-input';
import path from 'node:path';
import fs from 'node:fs';
import { app, BrowserWindow, ipcMain, net, protocol, session, webContents as allWebContents, WebContentsView, type CustomScheme, type Session, type WebContents } from 'electron';
import { AppCache } from './cache';
import { CLAPP_SCHEME, createClappHandler } from './clapp-handler';
import { createHostEnv, installFrameNavigationGuards, installFrameRequestGuard } from './frame-guards';
import { MiniappsHost } from './host';
import { registerMiniappsIpc } from './ipc';
import { installFilesIpc } from './files/register';
import { HelperCore } from './helper-core';
import { registerWebSlotIpc } from './web/ipc';
import { releasePubkeys, MINIAPPS_ROOT_PUBKEYS } from './release-keys';
import { KeyChainStore } from './chain-store';
import { DeveloperKeyPins } from './pins';
import { ReleaseFloor } from './release-floor';
import type { CryptoDeps } from './crypto';
import { createInbox, type InboxDeps } from './inbox';
import type { FetchLike } from './fetcher';

/**
 * standard + secure so it can host module scripts and be framed; `supportFetchAPI` and
 * `corsEnabled` because the app fetches its OWN bundle (connect-src is limited to it);
 * `stream` for audio/video ranges. NOT `bypassCSP`: every response carries its own CSP.
 */
export const CLAPP_PRIVILEGED_SCHEME: CustomScheme = {
    scheme: CLAPP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: false },
};

/**
 * Tells a window's renderer what the member did (contract §4.6): where they pressed the mouse (`miniapps:pointer-down`,
 * window coordinates), that Enter or Space was their press on an app (`miniapps:press-key`), and that some key went to an
 * app at all (`miniapps:frame-key`), and that Esc was pressed while a frame inside the window had the keyboard (an app, the
 * video player: `miniapps:frame-escape`, so full screen can always be left; the page cannot keep the key back). No other
 * key is ever passed on. These are events the browser process got from the
 * system, so an app cannot forge one. `before-mouse-event` and `before-input-event`, not `input-event`: that one never
 * fires for a real press inside an app's frame.
 */
export function installMemberSignals(wc: WebContents, anyFrameOpen: () => boolean): void {
    const keys = new KeyGate();
    const send = (channel: string, value?: unknown) => { try { wc.send(channel, value); } catch { /* window gone */ } };
    const appHasKeyboard = () => { try { return !!wc.focusedFrame?.url.startsWith(`${CLAPP_SCHEME}:`); } catch { return false; } };
    const inSubframe = () => { try { return !!wc.focusedFrame?.parent; } catch { return false; } };
    wc.on('before-mouse-event', (_e, m) => {
        if (m.type !== 'mouseDown') return;
        keys.mouse();
        if (!anyFrameOpen() || (m.button !== undefined && m.button !== 'left')) return;
        const p = pressPoint(m, BrowserWindow.fromWebContents(wc)?.getContentBounds() ?? null);
        if (!p) return;
        // The press comes in window DIPs; the renderer's elementFromPoint wants CSS px. They differ by the page zoom (Settings,
        // Accessibility, Size: `setZoomFactor`), so at any size but 100 % every press after the first landed beside the frame and
        // the app was told "needs a click". Next divides by the same factor (miniapps_host.rs).
        const z = pressZoom(wc);
        send('miniapps:pointer-down', { x: p.x / z, y: p.y / z });
    });
    wc.on('before-input-event', (_e, i) => {
        if (i.type !== 'keyDown') return;
        // Here, before the page: the renderer's own key handlers never hear a key typed into a frame.
        if (i.key === 'Escape' && !i.isAutoRepeat && anyFrameOpen() && inSubframe()) send('miniapps:frame-escape');
        const inApp = appHasKeyboard();
        const press = keys.down(i, inApp); // every key in the window: what is typed elsewhere ends a walk with Tab
        if (!inApp || !anyFrameOpen()) return;
        send('miniapps:frame-key');
        if (press) send('miniapps:press-key');
    });
}

export interface InstallMiniappsOptions {
    isPackaged: boolean;
    /** The renderer's own origins (permission-policy's appOriginsFor): the only ones that may frame an app. */
    rendererOrigins: () => string[];
    allowedApiOrigins: readonly string[];
    crypto: CryptoDeps;
    inbox?: InboxDeps;
    /** The headers the renderer's axios stamps on every API call (version, attestation). The API's version guard answers 426 without them. */
    clientHeaders?: () => Record<string, string>;
    log?: (line: string) => void;
}

export function installMiniapps(o: InstallMiniappsOptions): MiniappsHost {
    const root = path.join(app.getPath('userData'), 'miniapps');
    const revokedFile = path.join(root, 'revoked.json');
    const readRevoked = (): string[] => { try { const j = JSON.parse(fs.readFileSync(revokedFile, 'utf8')); return Array.isArray(j) ? j.filter((x) => typeof x === 'string') : []; } catch { return []; } };

    const ref: { host?: MiniappsHost } = {}; // the cache reads the revoked set lazily, once the host exists
    const chain = new KeyChainStore({ file: path.join(root, 'key-chain.json'), roots: MINIAPPS_ROOT_PUBKEYS, legacy: releasePubkeys(o.isPackaged) });
    const cache = new AppCache({ root, verify: () => chain.verifyOptions(false, ref.host?.revokedIds()) });
    const host = new MiniappsHost(cache, createHostEnv(
        (id) => allWebContents.fromId(id) ?? undefined,
        (wcId, frameId, reason) => { try { allWebContents.fromId(wcId)?.send('miniapps:frame-stopped', { frame_id: frameId, reason }); } catch { /* window gone */ } },
    ));
    ref.host = host;
    host.loadRevoked(readRevoked());
    host.loadRevoked(chain.revokedReleases());

    protocol.handle(CLAPP_SCHEME, createClappHandler({
        lookup: (h) => host.lookupHost(h),
        read: (rec, p) => cache.readFile(rec, p),
        ancestors: o.rendererOrigins,
    }));

    installFrameRequestGuard(session.defaultSession, host, o.log ?? (() => undefined));
    // Real mouse presses, observed by the main process (see installMemberSignals): how the renderer learns the member clicked
    // inside an app frame when that frame already held focus.
    const watchWindow = (wc: WebContents) => { installFrameNavigationGuards(wc, host); installMemberSignals(wc, () => host.frameCount() > 0); };
    // Windows that already exist, and every window created later.
    for (const wc of allWebContents.getAllWebContents()) if (wc.getType() === 'window') watchWindow(wc);
    const webSessions = new WeakSet<Session>(); // a website in the web slot is not one of our windows
    app.on('web-contents-created', (_e, wc) => { if (wc.getType() === 'window' && !webSessions.has(wc.session)) watchWindow(wc); });

    // The web slot (contract 9.7): a website an admin listed, in its own view and throw-away session, beside the app frame.
    registerWebSlotIpc(ipcMain, {
        WebContentsView,
        fromPartition: (p, opt) => { const s = session.fromPartition(p, opt); webSessions.add(s); return s; },
        memory: () => new Map(app.getAppMetrics().map((m) => [m.pid, m.memory.workingSetSize * 1024])),
        isOnline: () => net.isOnline(), chromeVersion: process.versions.chrome, platform: process.platform,
        contents: (id) => allWebContents.fromId(id) ?? undefined,
        windowOf: (wc) => BrowserWindow.fromWebContents(wc),
    });

    const makeFetch = (token: string): FetchLike => async (url) => {
        const r = await net.fetch(url, { headers: { ...(o.clientHeaders?.() ?? {}), Authorization: `Bearer ${token}`, 'X-CL-Features': 'miniapps1' }, redirect: 'error' });
        return { status: r.status, arrayBuffer: () => r.arrayBuffer(), headers: r.headers };
    };
    const kept = (name: string) => {
        const file = path.join(root, name);
        return {
            read: () => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } },
            write: (j: string) => { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(file, j); },
        };
    };
    const pins = new DeveloperKeyPins(kept('developer-pins.json'));
    const floor = new ReleaseFloor(kept('release-floor.json'));
    registerMiniappsIpc(ipcMain, {
        host, crypto: o.crypto, ...(o.inbox ? {
            inbox: createInbox(o.inbox),
            helper: new HelperCore({ getChannelKey: o.crypto.getChannelKey, sign: o.inbox.sign, identityPub: o.inbox.identityPub, store: o.inbox.store }),
        } : {}), makeFetch, allowedApiOrigins: o.allowedApiOrigins, pins, floor,
        verify: (fresh) => chain.verifyOptions(fresh ?? false, host.revokedIds()),
        refreshChain: async (fetch, base) => {
            // Best effort: a failed or bad answer leaves the kept chain as it was.
            try {
                const res = await fetch(`${base}/key-chain`);
                if (res.status !== 200) return;
                const buf = Buffer.from(await res.arrayBuffer());
                if (buf.length > 256 * 1024) return;
                if (chain.ingest(JSON.parse(buf.toString('utf8')))) host.loadRevoked(chain.revokedReleases());
            } catch { /* keep what we have */ }
        },
        persistRevoked: (ids) => { try { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(revokedFile, JSON.stringify(ids.slice(-5000))); } catch { /* best effort; the server returns 410 anyway */ } },
    });

    installFilesIpc(ipcMain, host); // §32 files and transfers

    // Resource monitor + isolation check; and the 30-day / budget sweep at start and daily.
    setInterval(() => host.tick(), 5000).unref();
    void cache.sweep().catch(() => undefined);
    setInterval(() => void cache.sweep().catch(() => undefined), 24 * 3600_000).unref();
    return host;
}
