import { contextBridge, ipcRenderer, sharedTexture } from 'electron';
import type { UpdateState } from './updater-state';
import type { LinkGrantPayload } from './link-grant';
import type { StagingLockStatus, StagingUnlockResult } from './staging-lock';
import type { DriveManifestFile as DriveBackupFile, DriveBackupTarget } from './drive-api';
// webUtils was added in Electron 32 but is absent from the bundled .d.ts in
// this version of the electron package. Access it via require with a manual
// type annotation so tsc doesn't reject the import.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- sandboxed preload; 'electron' webUtils is missing from the bundled .d.ts so it is required with a manual type
const { webUtils } = require('electron') as {
    webUtils: { getPathForFile: (file: File) => string };
};

// ── Host platform ───────────────────────────────────────────────────────────
// `process.platform` is one of the few Node globals available inside a
// SANDBOXED preload (contextIsolation + sandbox). We must NOT import Node core
// modules like `os` here — that throws at load time and takes the whole
// contextBridge down (→ window.electronAPI undefined). The machine hostname,
// which does need `os`, is fetched lazily over IPC from the main process.
const HOST_PLATFORM: 'windows' | 'mac' | 'linux' =
    process.platform === 'darwin' ? 'mac'
    : process.platform === 'linux' ? 'linux'
    : 'windows';

// macOS major version (15 = Sequoia) or null off macOS / if unreadable.
// `process.getSystemVersion()` is available in a sandboxed preload (verified
// on Electron 43.2.0 / macOS 27: "27.0.0"). Only picks UI copy — the screen
// share picker's note about macOS's periodic "bypass the private window
// picker" consent (macOS 15+).
const MACOS_MAJOR: number | null = (() => {
    if (process.platform !== 'darwin') return null;
    try {
        const major = parseInt(String(process.getSystemVersion()).split('.')[0], 10);
        return Number.isFinite(major) && major > 0 ? major : null;
    } catch { return null; }
})();

// ── HDR screen-share frames (electron/hdr-share.ts) ─────────────────────────
// Main hands each tone-mapped frame over as an imported shared texture. The
// receiver is registered once, here, so a frame that arrives after the
// renderer stopped listening is still released (main's send would otherwise
// time out and the native slot stay busy). The VideoFrame passed to the page
// is the SAME blink object (contextBridge hands VideoFrame references across
// worlds), so ownership moves with it: the page closes it (writing it into a
// MediaStreamTrackGenerator does), never this side.
// Electron → Next hand-over (electron/next-handover.ts): main asks for the page's
// sealed kv_enc rows with a nonce; the page's collector (utils/kvHandover.ts)
// answers. One collector at a time; none registered = an empty reply (main retries).
let handoverCollector: (() => Promise<unknown>) | null = null;
ipcRenderer.on('handover:collect', (_e, nonce: unknown) => {
    if (typeof nonce !== 'string') return;
    const run = handoverCollector;
    if (!run) return;
    run().then((rows) => ipcRenderer.send('handover:rows', nonce, rows), () => ipcRenderer.send('handover:rows', nonce, null));
});
let hdrFrameReceiver: ((frame: VideoFrame, session: number) => void) | null = null;
try {
    sharedTexture?.setSharedTextureReceiver(async (data, ...args) => {
        const imported = data.importedSharedTexture;
        try {
            const cb = hdrFrameReceiver;
            if (cb) {
                const frame = imported.getVideoFrame();
                try { cb(frame, Number(args[0])); } catch { try { frame.close(); } catch { /* closed */ } }
            }
        } finally {
            imported.release();
        }
    });
} catch { /* an Electron without sharedTexture: the HDR path reports no frames and falls back */ }

// ── File-path cache ─────────────────────────────────────────────────────────
// Problem: when the renderer passes a File through contextBridge.exposeInMainWorld,
// the structured-clone loses the native OS file handle that webUtils needs.
// webUtils.getPathForFile(file) therefore returns '' for any File that came
// from the renderer via the context bridge.
//
// Fix: intercept file-input <change> and drag-and-drop <drop> events HERE in
// the preload using the capture phase — which fires BEFORE React's handlers.
// At that moment the File objects are still "native" (not bridge-cloned), so
// webUtils.getPathForFile() can extract the real disk paths.  We cache them
// keyed by (name + size + lastModified), the three primitive properties that
// survive the bridge transfer unchanged.
//
// When the renderer later calls window.electronAPI.getPathForFile(file), we
// look up the cache first, then fall back to the direct call (which may still
// work for files obtained without going through the bridge, e.g. in some
// Electron versions).
const _filePathCache = new Map<string, string>();
/**
 * §32: what was last dropped on an app's drop zone (the host's own overlay, `data-cl-app-drop`). Read here from the real
 * event, so the renderer cannot name a path: a made-up event is not trusted and a made-up File has none.
 */
const _appDrop: string[] = [];
window.addEventListener('drop', (e: DragEvent) => {
    if (!e.isTrusted || !(e.target instanceof Element) || !e.target.closest('[data-cl-app-drop]')) return;
    _appDrop.length = 0;
    for (const f of Array.from(e.dataTransfer?.files ?? [])) {
        try { const p = webUtils.getPathForFile(f); if (p) _appDrop.push(p); } catch { /* not a file on disk */ }
    }
}, true);

// Tell main a path is trustworthy for fs:encrypt-to-temp. Only called below
// with paths webUtils.getPathForFile() actually resolved from a native File
// handle — never with renderer-supplied strings — so a compromised renderer
// cannot use this channel to allowlist an arbitrary path (see main.ts's
// resolvedFilePaths for the other half of this check).
function _registerResolvedPath(p: string): void {
    try { ipcRenderer.send('fs:register-resolved-path', p); } catch { /* ignore */ }
}

function _cacheFile(file: File): void {
    try {
        const p = webUtils.getPathForFile(file);
        // Always log so the user can paste DevTools output if paths are still empty.
        console.log('[Preload] _cacheFile:', file.name, 'size:', file.size, '→ path:', p || '(empty)');
        if (p) {
            _filePathCache.set(`${file.name}|${file.size}|${file.lastModified}`, p);
            _registerResolvedPath(p);
        }
    } catch (err) {
        console.log('[Preload] _cacheFile error:', String(err));
    }
}

// Capture phase ensures we run before the renderer's React handlers.
window.addEventListener('change', (e: Event) => {
    try {
        const input = e.target as HTMLInputElement;
        console.log('[Preload] change event type:', input?.type, 'files:', input?.files?.length ?? 0);
        if (input?.type === 'file' && input.files) {
            for (let i = 0; i < input.files.length; i++) _cacheFile(input.files[i]);
        }
    } catch (err) {
        console.log('[Preload] change listener error:', String(err));
    }
}, true);

window.addEventListener('drop', (e: DragEvent) => {
    try {
        console.log('[Preload] drop event files:', e.dataTransfer?.files?.length ?? 0);
        if (e.dataTransfer?.files) {
            for (let i = 0; i < e.dataTransfer.files.length; i++) _cacheFile(e.dataTransfer.files[i]);
        }
    } catch (err) {
        console.log('[Preload] drop listener error:', String(err));
    }
}, true);

// ── Performance log: restore → first painted frame ─────────────────────────
// Main pings on every window restore/show; we answer after the renderer's
// next animation frame, so main can log how long the window took to actually
// paint again (the "minimized window won't open" symptom, measured). Lives
// here rather than in the app bundle so it works before React mounts and
// carries nothing but the ping's sequence number. Two rAFs: the first runs
// before the frame is produced, the second after it was.
ipcRenderer.on('perf:frame-ping', (_e, id: unknown) => {
    if (typeof id !== 'number') return;
    try {
        requestAnimationFrame(() => requestAnimationFrame(() => ipcRenderer.send('perf:frame-pong', id)));
    } catch { /* no DOM yet */ }
});

/**
 * Subscribe a PAGE callback to a main->renderer channel that carries no payload.
 *
 * `ipcRenderer.on(channel, cb)` invokes `cb(event, ...args)` and `event.sender` is
 * this preload's own `ipcRenderer` (with `send`/`invoke`). Registering a page-supplied
 * callback directly therefore hands the page an object that can reach IPC channels
 * main treats as preload-only (`fs:register-resolved-path` is what stops a compromised
 * renderer from allowlisting an arbitrary path for encryption and upload). The wrapper
 * drops the event; the page gets no arguments, and a function that unsubscribes.
 */
// ── Game activity payload (main: electron/rich-presence.ts GameActivity) ────
// Re-checked at the bridge: the renderer only ever receives this exact shape.
// Inlined (a sandboxed preload cannot require local modules).
interface BridgeGameDetail {
    details: string | null; state: string | null;
    partySize: number | null; partyMax: number | null;
    start: number | null; end: number | null;
}
interface BridgeGame { name: string; processName: string; source: 'process' | 'rpc'; detail: BridgeGameDetail | null }
function bridgeText(v: unknown, max: number): string | null {
    return typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;
}
function bridgeInt(v: unknown, lo: number, hi: number): number | null {
    return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null;
}
function toBridgeGame(raw: unknown): BridgeGame | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const name = bridgeText(r.name, 200);
    const processName = bridgeText(r.processName, 300);
    if (!name || !processName) return null;
    let detail: BridgeGameDetail | null = null;
    if (r.detail && typeof r.detail === 'object') {
        const d = r.detail as Record<string, unknown>;
        const partyMax = bridgeInt(d.partyMax, 1, 1_000_000);
        const partySize = partyMax !== null ? bridgeInt(d.partySize, 0, partyMax) : null;
        detail = {
            details: bridgeText(d.details, 128), state: bridgeText(d.state, 128),
            partySize: partySize !== null ? partySize : null, partyMax: partySize !== null ? partyMax : null,
            start: bridgeInt(d.start, 1, 8.64e15), end: bridgeInt(d.end, 1, 8.64e15),
        };
    }
    return { name, processName, source: r.source === 'rpc' ? 'rpc' : 'process', detail };
}

function subscribeNoArgs(channel: string, cb: () => void): () => void {
    const wrapped = () => cb();
    ipcRenderer.on(channel, wrapped);
    return () => { ipcRenderer.removeListener(channel, wrapped); };
}

// Theme, before the page loads (electron/theme-boot.ts): one synchronous ask,
// then `data-theme` on <html> as early as the element exists, so index.html's
// boot backdrop (and the window behind it) is already in the stored theme —
// Light never flashes Dark on a restart. The engine (src/theme/engine.ts)
// takes over from bootThemeId before React renders.
// The built-in theme ids, and which of them are light-scheme / high-contrast
// (a sandboxed preload cannot import theme-boot.ts or src/theme/themes.ts;
// electron/theme-boot.test.ts pins these copies to the theme data).
const PRELOAD_THEME_IDS: readonly string[] = ['dark', 'light', 'midnight', 'hc-dark', 'hc-light'];
const PRELOAD_LIGHT_SCHEME_IDS: readonly string[] = ['light', 'hc-light'];
const PRELOAD_HIGH_CONTRAST_IDS: readonly string[] = ['hc-dark', 'hc-light'];
const bootThemeState = (() => {
    try { return ipcRenderer.sendSync('theme:get-sync') as { id?: unknown; pref?: unknown; custom?: unknown } | null; } catch { return null; }
})();
// A built-in id, or a custom theme's BASE id ('dark' | 'light': main sends the base as `id`).
const bootThemeId: string = bootThemeState && typeof bootThemeState.id === 'string' && PRELOAD_THEME_IDS.includes(bootThemeState.id)
    ? bootThemeState.id : 'dark';
// The active custom theme's device copy (electron/theme-custom-boot.ts, validated by main;
// the engine re-validates it): plain data, handed to the engine before the first render.
const bootCustomTheme: unknown = bootThemeState && bootThemeState.pref === 'custom' && bootThemeState.custom && typeof bootThemeState.custom === 'object'
    ? JSON.parse(JSON.stringify(bootThemeState.custom)) : undefined;
(() => {
    try {
        const mark = (): boolean => {
            const el = document.documentElement;
            if (!el) return false;
            if (!el.hasAttribute('data-theme')) {
                el.setAttribute('data-theme', bootThemeId);
                // The KIND of theme (src/theme/engine.ts applyTheme sets the same before React renders).
                el.setAttribute('data-scheme', PRELOAD_LIGHT_SCHEME_IDS.includes(bootThemeId) ? 'light' : 'dark');
                if (PRELOAD_HIGH_CONTRAST_IDS.includes(bootThemeId)) el.setAttribute('data-contrast', 'high');
            }
            // A custom theme: its own boot backdrop colours (index.html #cl-boot), before the bundle loads.
            const g = (bootCustomTheme as { boot?: { gradient?: unknown } } | undefined)?.boot?.gradient;
            if (Array.isArray(g) && g.length === 3 && g.every((c) => typeof c === 'string' && /^#[0-9A-Fa-f]{6}$/.test(c))) {
                el.style.setProperty('--boot-custom-gradient', `linear-gradient(180deg,${g[0]} 0%,${g[1]} 45%,${g[2]} 100%)`);
                el.setAttribute('data-custom-theme', 'boot');
            }
            return true;
        };
        if (mark()) return;
        const mo = new MutationObserver(() => { if (mark()) mo.disconnect(); });
        mo.observe(document, { childList: true });
    } catch { /* no DOM yet: the engine sets it before React renders */ }
})();

contextBridge.exposeInMainWorld('electronAPI', {
    // Apps host (contract §1, electron/miniapps/ipc.ts). Typed results: { ok:true, value } | { ok:false, code, message }.
    // Nothing here returns key material; sealing and opening happen in the main process.
    miniapps: {
        ensureRelease: (a: { release_id: string; api_origin: string; token: string; developer_key?: string; install_id?: string; approved_domains?: string[]; approved_host?: string }) => ipcRenderer.invoke('miniapps:ensure-release', a),
        openLink: (url: string) => ipcRenderer.invoke('miniapps:open-link', url),
        frameOpen: (a: { bundle_hash: string }) => ipcRenderer.invoke('miniapps:frame-open', a),
        frameClose: (a: { frame_id: string }) => ipcRenderer.invoke('miniapps:frame-close', a),
        frameVisible: (a: { frame_id: string; visible: boolean }) => ipcRenderer.invoke('miniapps:frame-visible', a),
        revoke: (a: { release_id: string }) => ipcRenderer.invoke('miniapps:revoke', a),
        seal: (a: { ctx: unknown; type: string; body: unknown; h?: { a?: string; n?: number } }) => ipcRenderer.invoke('miniapps:seal', a),
        open: (a: { ctx: unknown; sealed: unknown; author_identity_pub_b64: string }) => ipcRenderer.invoke('miniapps:open', a),
        // The private inbox (contract §16): keys and seals stay in main.
        inbox: (a: { op: string; args: unknown }) => ipcRenderer.invoke('miniapps:inbox', a),
        // Helpers (contract §37.1): keys and seals stay in main.
        helper: (a: { op: string; args: unknown }) => ipcRenderer.invoke('miniapps:helper', a),
        cacheStatus: () => ipcRenderer.invoke('miniapps:cache-status'),
        cacheSetBudget: (a: { budget_bytes: number }) => ipcRenderer.invoke('miniapps:cache-set-budget', a),
        cacheClear: () => ipcRenderer.invoke('miniapps:cache-clear'),
        shelfPut: (a: { install_id: string; name: string; sealed: Uint8Array }) => ipcRenderer.invoke('miniapps:shelf-put', a),
        shelfGet: (a: { install_id: string; name: string }) => ipcRenderer.invoke('miniapps:shelf-get', a),
        shelfRemoveInstall: (a: { install_id: string }) => ipcRenderer.invoke('miniapps:shelf-remove-install', a),
        // Files and transfers (contract §32, electron/miniapps/files/ipc.ts). Handles only; a path never reaches the renderer.
        files: (op: string, args?: unknown) => ipcRenderer.invoke('miniapps:files', { op, args }),
        /** Several files into one folder (contract §32.7, electron/miniapps/files/saveMany.ts). */
        filesMany: (op: string, args?: unknown) => ipcRenderer.invoke('miniapps:files-many', { op, args }),
        /** The files of the last real drop on an app's drop zone, registered for that frame. */
        filesTakeDrop: (frame: unknown) => ipcRenderer.invoke('miniapps:files-drop', { frame, paths: _appDrop.splice(0) }),
        onTransfer: (cb: (t: unknown) => void): (() => void) => {
            const h = (_e: unknown, t: unknown) => cb(t);
            ipcRenderer.on('miniapps:transfer', h);
            return () => { ipcRenderer.removeListener('miniapps:transfer', h); };
        },
        onFrameStopped: (cb: (x: { frame_id: string; reason: string }) => void): (() => void) => {
            const h = (_e: unknown, x: { frame_id: string; reason: string }) => cb({ frame_id: String(x?.frame_id), reason: String(x?.reason) });
            ipcRenderer.on('miniapps:frame-stopped', h);
            return () => { ipcRenderer.removeListener('miniapps:frame-stopped', h); };
        },
        // Where the member pressed the mouse in this window, from the main process (never from an app frame).
        onPointerDown: (cb: (x: { x: number; y: number }) => void): (() => void) => {
            const h = (_e: unknown, p: { x: number; y: number }) => { if (typeof p?.x === 'number' && typeof p?.y === 'number') cb({ x: p.x, y: p.y }); };
            ipcRenderer.on('miniapps:pointer-down', h);
            return () => { ipcRenderer.removeListener('miniapps:pointer-down', h); };
        },
        // Some key went to an app's frame (not which). Then the focus signals must not count as a click (contract 4.6).
        onFrameKey: (cb: () => void): (() => void) => {
            const h = () => cb();
            ipcRenderer.on('miniapps:frame-key', h);
            return () => { ipcRenderer.removeListener('miniapps:frame-key', h); };
        },
        /** Esc while a frame inside the window (an app, the video player) had the keyboard: full screen is left. */
        onFrameEscape: (cb: () => void): (() => void) => {
            const h = () => cb();
            ipcRenderer.on('miniapps:frame-escape', h);
            return () => { ipcRenderer.removeListener('miniapps:frame-escape', h); };
        },
        // Enter or Space was the member's press on an app (which of them, and where, is not said).
        onPressKey: (cb: () => void): (() => void) => {
            const h = () => cb();
            ipcRenderer.on('miniapps:press-key', h);
            return () => { ipcRenderer.removeListener('miniapps:press-key', h); };
        },
        // The web slot (contract 9.7, electron/miniapps/web/ipc.ts): a website an admin listed, drawn over this window in its
        // own view. Nothing of the page comes back here: a state, the address the member chose to share, a still picture.
        web: {
            open: (a: unknown) => ipcRenderer.invoke('miniapps:web-open', a),
            set: (a: unknown) => ipcRenderer.invoke('miniapps:web-set', a),
            place: (a: unknown) => ipcRenderer.invoke('miniapps:web-place', a),
            go: (a: unknown) => ipcRenderer.invoke('miniapps:web-go', a),
            close: (a: unknown) => ipcRenderer.invoke('miniapps:web-close', a),
            still: (a: unknown) => ipcRenderer.invoke('miniapps:web-still', a),
            address: (a: unknown) => ipcRenderer.invoke('miniapps:web-address', a),
            picked: (a: unknown) => ipcRenderer.invoke('miniapps:web-picked', a),
            snapshot: (a: unknown) => ipcRenderer.invoke('miniapps:web-snapshot', a),
            focus: (a: unknown) => ipcRenderer.invoke('miniapps:web-focus', a),
            onEvent: (cb: (e: unknown) => void): (() => void) => {
                const h = (_e: unknown, x: unknown) => cb(x);
                ipcRenderer.on('miniapps:web-event', h);
                return () => { ipcRenderer.removeListener('miniapps:web-event', h); };
            },
        },
    },
    bootThemeId,
    // basic template for future IPC
    // The page's callback is never registered directly (see subscribeNoArgs): it would be
    // called with the IpcRendererEvent, whose `sender` is this preload's ipcRenderer. And
    // this used to RETURN ipcRenderer.on(...), i.e. the ipcRenderer itself.
    onReady: (callback: () => void): (() => void) => subscribeNoArgs('ready', callback),
    getLocalIdentity: () => ipcRenderer.invoke('crypto:get-local-identity'),

    // Host platform ('windows' | 'mac' | 'linux') and machine name, resolved
    // synchronously in preload. Used to label devices in the pairing /
    // history-transfer flow and to gate platform-specific UI.
    platform: HOST_PLATFORM,
    macOSMajor: MACOS_MAJOR,
    getDeviceName: (): Promise<string> => ipcRenderer.invoke('app:get-device-name'),

    // Generate/load Signal identity and return the bundle for server upload.
    // `opts.unclaimedPrekeyIds` (GET /v1/keys/status) gates which held one-time
    // prekeys an EXISTING identity re-offers — see ensureSignalIdentity.
    ensureIdentityBundle: (deviceId: string, opts?: { unclaimedPrekeyIds?: number[] }) =>
        ipcRenderer.invoke('crypto:ensure-identity-bundle', deviceId, opts),

    // Generate a fresh rotation bundle (new SPK + 100 new OTPs) and return it.
    // Caller adds { device_id } and POSTs to /v1/keys/upload_bundle.
    // `rotateSpk` (default true) controls whether the SIGNED prekey is rotated
    // alongside the one-time prekeys. One-time prekeys are now spent per
    // message, so they need topping up far more often than the signed prekey
    // needs rotating — and rotating the SPK on every top-up would pile up
    // superseded private keys, each retained 35 days and tried on every
    // decrypt. See generateRotationBundle in signal-identity.ts.
    //
    // `unclaimedPrekeyIds` / `retiredPrekeyIds` come from GET /v1/keys/status
    // and are the CLIENT half of the one-time-prekey reuse fix: carry forward
    // only ids the server still lists as unclaimed, delete the privates the
    // server says are safe to forget, and — for ids in NEITHER list — keep the
    // private but stop offering the id. Omit them (a failed status call, an
    // older server) and the generator falls back to carrying what it holds and
    // deleting nothing. See generateRotationBundle for why conflating the two
    // lists would be a data-loss bug.
    //
    // `otpPoolLow` (boolean) = the status-aware mode: main mints only when the
    // pool is low, rotates the signed prekey only when its OWN clock agrees,
    // and answers null when nothing needs publishing.
    getRotationBundle: (opts?: {
        rotateSpk?: boolean;
        unclaimedPrekeyIds?: number[];
        retiredPrekeyIds?: number[];
        otpPoolLow?: boolean;
    }): Promise<{
        identity_key_pub_b64: string;
        registration_id: number;
        signed_prekey: { id: number; pub_b64: string; sig_b64: string };
        one_time_prekeys: { prekey_id: number; prekey_pub_b64: string }[];
    } | null> => ipcRenderer.invoke('keys:get-rotation-bundle', opts),

    // Lowest one-time-prekey id this device still holds a private for — the
    // `held_from` paging cursor for GET /v1/keys/status's retired_prekey_ids.
    // An integer or null; never key material.
    getLowestHeldOtpId: (): Promise<number | null> =>
        ipcRenderer.invoke('keys:lowest-held-otp-id'),

    // E2EE message encryption/decryption (runs in main process with Node crypto)
    // v:3: senderUserId is embedded inside the ciphertext (not sealed sender —
    // the server still records the sending device; see e2ee-engine.ts).
    // senderDeviceId is optional (RC-7 / Phase 5) — omit it and the wrapper
    // simply carries no `sd`, same as before this field existed.
    encryptMessage: (contentJson: string, senderUserId: string, devices: { device_id: string; spk_pub_b64: string; sig_b64?: string; identity_pub_b64?: string; otp_pub_b64?: string | null; otp_id?: number | null }[], senderDeviceId?: string, conversationId?: string) =>
        ipcRenderer.invoke('crypto:encrypt-message', contentJson, senderUserId, devices, senderDeviceId, conversationId),
    // v2: also returns which devices actually got wrapped, so callers can
    // address recipient_device_ids to exactly that set (RC-2 fix).
    encryptMessageV2: (contentJson: string, senderUserId: string, devices: { device_id: string; spk_pub_b64: string; sig_b64?: string; identity_pub_b64?: string; otp_pub_b64?: string | null; otp_id?: number | null }[], senderDeviceId?: string, conversationId?: string): Promise<{ envelope_b64: string; wrapped_device_ids: string[] }> =>
        ipcRenderer.invoke('crypto:encrypt-message-v2', contentJson, senderUserId, devices, senderDeviceId, conversationId),
    decryptMessage: (ciphertextB64: string, myDeviceId: string): Promise<{ contentJson: string; senderPub?: string; senderUserId?: string; senderDeviceId?: string; usedOneTimePrekey?: boolean; boundConversationId?: string }> =>
        ipcRenderer.invoke('crypto:decrypt-message', ciphertextB64, myDeviceId),
    getAvatarKey: (attachmentId: string) => ipcRenderer.invoke('secure:get-avatar-key', attachmentId),
    setAvatarKey: (attachmentId: string, keyB64: string, nonceB64: string) => ipcRenderer.invoke('secure:set-avatar-key', attachmentId, keyB64, nonceB64),
    // Availability of the device master key WITHOUT moving it across the
    // bridge — use this whenever the answer only gates UI.
    getLocalMasterKeyStatus: (): Promise<{ status: 'ok' | 'absent' | 'locked' }> =>
        ipcRenderer.invoke('secure:get-local-master-key-status'),
    // Encrypted key/value store. The master key stays in main: ciphertext goes
    // up, plaintext comes back, and vice versa. There is deliberately NO
    // channel here that returns the master key — see electron/kv-crypto.ts.
    secureKvOpen: (records: Array<{ k: string; o: string | null; b: Uint8Array }>): Promise<Array<{ k: string; v: string | null }>> =>
        ipcRenderer.invoke('securekv:open', records),
    secureKvSeal: (records: Array<{ k: string; o: string | null; v: string }>): Promise<Array<{ k: string; b: Uint8Array | null }>> =>
        ipcRenderer.invoke('securekv:seal', records),
    // A key SCOPED to the attachment/avatar blob cache — HKDF(master, "cl-blob-cache"),
    // not the master key. attachmentCache moves whole blobs (2 GiB cap), so the
    // bytes stay in the renderer and the key is narrowed instead. It opens the
    // blob cache and nothing else: not the key/value store, not the Signal
    // identity, not any backup container.
    getBlobCacheKey: (): Promise<{ status: 'ok'; keyB64: string } | { status: 'absent' } | { status: 'locked' }> =>
        ipcRenderer.invoke('secure:get-blob-cache-key'),
    // Recovery-key flows (export to a password manager; unlock a locked device).
    // Reveal is gated on a main-process confirmation dialog — see
    // electron/recovery-key-gate.ts. `declined` means the human said no (or a
    // decline is still in cooldown) and is NOT an error to surface as one;
    // `busy` means a confirmation is already on screen.
    revealRecoveryKey: (): Promise<
        { ok: true; keyB64: string } | { ok: false; reason: 'locked' | 'declined' | 'busy' }
    > => ipcRenderer.invoke('secure:reveal-recovery-key'),
    recoverWithKey: (keyB64: string): Promise<boolean> => ipcRenderer.invoke('secure:recover-with-key', keyB64),
    factoryResetSecureStore: (): Promise<boolean> => ipcRenderer.invoke('secure:factory-reset'),
    // Phase 7 / device sprawl: non-null when this session's Signal-identity
    // store was found corrupt and moved aside — see StorageCorruptedScreen.
    getSecureStoreCorruption: (): Promise<{ backupFileName: string } | null> =>
        ipcRenderer.invoke('secure:get-corruption-status'),
    // G8: how strongly the device master key is wrapped (Linux `basic_text`
    // is obfuscation, not encryption) + whether the one-time notice is due.
    getKeyProtection: (): Promise<{
        level: 'os_keystore' | 'obfuscated' | 'plaintext' | 'unknown';
        reason: 'backend' | 'legacy_wrap' | 'no_keystore' | null;
        backend: string | null;
        platform: string;
        showNotice: boolean;
    }> => ipcRenderer.invoke('secure:get-key-protection'),
    ackKeyProtectionNotice: (): Promise<boolean> => ipcRenderer.invoke('secure:ack-key-protection-notice'),
    // Linux wallet prompt: what the system wallet (KDE Wallet / GNOME Keyring)
    // did at startup. Enums and booleans only, never key material.
    getKeyringStatus: (): Promise<{
        state: 'not-applicable' | 'unlocked' | 'denied' | 'no-service';
        walletName: string | null;
        firstRun: boolean;
        degraded: boolean;
    }> => ipcRenderer.invoke('secure:get-keyring-status'),
    // "Try again" after a skipped wallet prompt: relaunches the app (Chromium
    // caches the refusal for the life of the process). Resolves false when
    // refused (no refused wallet, or asked again within the cooldown).
    retryKeyringUnlock: (): Promise<boolean> => ipcRenderer.invoke('secure:keyring-action', { action: 'retry' }),

    // "Import from Discord" (structure only). Everything that touches the bot
    // token happens in the main process; none of these ever returns it.
    discordImport: {
        status: () => ipcRenderer.invoke('discord-import:status'),
        connect: (token: string) => ipcRenderer.invoke('discord-import:connect', { token }),
        // Re-read the token's application (its id builds the invite link; its flags say which intents are on).
        checkApp: () => ipcRenderer.invoke('discord-import:check-app'),
        forget: () => ipcRenderer.invoke('discord-import:forget'),
        listGuilds: () => ipcRenderer.invoke('discord-import:list-guilds'),
        snapshot: (guildId: string) => ipcRenderer.invoke('discord-import:snapshot', { guildId }),
        image: (req: { guildId: string; kind: 'icon' | 'banner' | 'emoji' | 'role_icon' | 'sticker'; emojiId?: string; role?: number; stickerId?: string }) => ipcRenderer.invoke('discord-import:image', req),
        cancel: () => ipcRenderer.invoke('discord-import:cancel'),
        // History import (phase 2): one channel's window + pins by snapshot
        // channel number, and the bytes of a file the renderer got a ref for.
        history: (req: { guildId: string; channel: number }) => ipcRenderer.invoke('discord-import:history', req),
        media: (req: { ref: string }) => ipcRenderer.invoke('discord-import:media', req),
        // An import is running in the background: quitting asks first (discord-import/quit-guard.ts).
        setRunning: (running: boolean) => ipcRenderer.invoke('discord-import:running', { running }),
    },

    // Backup / restore helpers — enumerate prefix-scoped secure-store entries
    // and read/write the on-disk GIF library so the encrypted vault can round-trip them.
    listAvatarKeys: (): Promise<Record<string, { keyB64: string; nonceB64: string }>> =>
        ipcRenderer.invoke('secure:list-avatar-keys'),
    listGifFiles: (): Promise<string[]> => ipcRenderer.invoke('fs:list-gif-files'),
    readGifFile: (id: string): Promise<Uint8Array> => ipcRenderer.invoke('fs:read-gif-file', id),
    writeGifFile: (id: string, data: Uint8Array): Promise<void> =>
        ipcRenderer.invoke('fs:write-gif-file', id, data),

    // Batch SecureStore ops. The main process accepts only the key names in
    // electron/secure-store-policy.ts — anything else is dropped, so these
    // cannot be used to reach identity keys, prekeys or channel keys.
    secureReplaceMany: (entries: Record<string, string>): Promise<boolean> =>
        ipcRenderer.invoke('secure:replace-many', entries),
    secureGetMany: (keys: string[]): Promise<Record<string, string | null>> =>
        ipcRenderer.invoke('secure:get-many', keys),
    secureDeleteMany: (keys: string[]): Promise<boolean> =>
        ipcRenderer.invoke('secure:delete-many', keys),

    // ── Notifications ──────────────────────────────────────────────────────────
    // Main process handles OS toast + badge; renderer decides what/when to fire.
    notifShow: (payload: {
        id: string; title: string; body: string; conv_id: string;
        hasReply?: boolean; replyPlaceholder?: string;
        /** Sender avatar as a small PNG data URL — validated in main (electron/notificationIcon.ts). */
        iconDataUrl?: string;
    }): Promise<void> => ipcRenderer.invoke('notif:show', payload),
    notifSetBadge: (count: number, hasMention?: boolean): Promise<void> =>
        ipcRenderer.invoke('notif:set-badge', count, hasMention),
    notifFlashTaskbar: (): Promise<void> =>
        ipcRenderer.invoke('notif:flash-taskbar'),
    notifCloseAll: (): Promise<void> =>
        ipcRenderer.invoke('notif:close-all'),
    uploadCustomSound: (filename: string, data: Uint8Array): Promise<{ name: string; file: string }> =>
        ipcRenderer.invoke('fs:upload-custom-sound', filename, data),
    listCustomSounds: (): Promise<{ name: string; file: string }[]> =>
        ipcRenderer.invoke('fs:list-custom-sounds'),
    deleteCustomSound: (file: string): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('fs:delete-custom-sound', file),
    readCustomSound: (file: string): Promise<Uint8Array> =>
        ipcRenderer.invoke('fs:read-custom-sound', file),
    /** Subscribe to OS notification clicks. Returns an unsubscribe fn. */
    onNotificationClicked: (cb: (conv_id: string) => void): (() => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, conv_id: string) => cb(conv_id);
        ipcRenderer.on('notification:clicked', wrapped);
        return () => ipcRenderer.removeListener('notification:clicked', wrapped);
    },
    /** Subscribe to inline toast reply events (macOS + Windows). Returns an unsubscribe fn. */
    onNotificationReplied: (cb: (data: { conv_id: string; text: string }) => void): (() => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, data: { conv_id: string; text: string }) => cb(data);
        ipcRenderer.on('notification:replied', wrapped);
        return () => ipcRenderer.removeListener('notification:replied', wrapped);
    },
    /**
     * Tell main that the reply listener above is bound, draining any replies the
     * user submitted while it wasn't (e.g. across a renderer reload). Resolves
     * with how many were still queued. Call AFTER onNotificationReplied.
     */
    notifReplyReady: (): Promise<{ pending: number }> =>
        ipcRenderer.invoke('notif:reply-ready'),
    /** Push the current unread count + DND + status to main so the tray menu + badge stay in sync. */
    trayUpdateState: (state: { unreadCount: number; hasMention?: boolean; dndActive: boolean; dndManual: boolean; status: string; screenLockAvailable?: boolean }): Promise<void> =>
        ipcRenderer.invoke('tray:update-state', state),
    /** Push call + voice state (speaking/muted/deafened) so the tray icon shows the right indicator. */
    traySetCallSpeaking: (inCall: boolean, isSpeaking: boolean, isMuted: boolean, isDeafened: boolean): Promise<void> =>
        ipcRenderer.invoke('tray:call-speaking', inCall, isSpeaking, isMuted, isDeafened),
    onTraySetStatus: (cb: (status: 'online' | 'away' | 'dnd' | 'offline') => void): (() => void) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
        const wrapped = (_e: Electron.IpcRendererEvent, s: string) => cb(s as any);
        ipcRenderer.on('tray:set-status', wrapped);
        return () => ipcRenderer.removeListener('tray:set-status', wrapped);
    },
    onTrayToggleDnd: (cb: (enabled: boolean) => void): (() => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, enabled: boolean) => cb(enabled);
        ipcRenderer.on('tray:toggle-dnd', wrapped);
        return () => ipcRenderer.removeListener('tray:toggle-dnd', wrapped);
    },
    /** Tray → renderer: the user picked "Lock". Only reachable when the
     *  renderer told the tray a Screen Lock PIN is configured. */
    onTrayLock: (cb: () => void): (() => void) => {
        return subscribeNoArgs('tray:lock', cb);
    },
    onTraySignOut: (cb: () => void): (() => void) => {
        return subscribeNoArgs('tray:sign-out', cb);
    },

    // Google Drive OAuth — link/unlink the user's Google account.
    // All token storage and refresh happens in the main process.
    gdriveAuthStart: (): Promise<{ email: string; name: string }> =>
        ipcRenderer.invoke('gdrive:auth-start'),
    gdriveAuthStatus: (): Promise<{ linked: boolean; email?: string; name?: string }> =>
        ipcRenderer.invoke('gdrive:auth-status'),
    gdriveDisconnect: (): Promise<void> =>
        ipcRenderer.invoke('gdrive:disconnect'),

    // Screenshare overrides
    getDesktopSources: (types?: Array<'window' | 'screen'>, opts?: { thumbnails?: boolean }) =>
        ipcRenderer.invoke('desktop-capturer-get-sources', types, opts),
    // Screen / window / app-audio capture needs a main-process-minted grant
    // (electron/capture-consent.ts): the picker asks for one when the user
    // chooses a source, and the capture that follows presents the token.
    // Without a valid one main asks the user in a native dialog.
    captureMintGrant: (sourceId: string, audio: boolean): Promise<{ token: string }> =>
        ipcRenderer.invoke('capture:mint-grant', sourceId, audio),
    // The LIVE share restarts on the capture it already has (no new capture, no chooser): renews the
    // consent its native audio rides on, for that source only (capture-consent.ts continueLive).
    captureContinueGrant: (sourceId: string, audio: boolean): Promise<{ token: string; audio: boolean }> =>
        ipcRenderer.invoke('capture:continue-grant', sourceId, audio),
    resolveDesktopSource: (sourceId: string | null, withAudio?: boolean, grantToken?: string) =>
        ipcRenderer.invoke('desktop-capturer-resolve', sourceId, withAudio, grantToken),
    onShowScreensharePicker: (callback: () => void): (() => void) => {
        return subscribeNoArgs('show-screenshare-picker', callback);
    },
    // Desktop annotation overlay: strokes on your own screen share, drawn
    // over the real display (electron/annotation-overlay.ts). Resolves to the
    // show result: `{ ok, how, captured }` or `{ ok: false, reason }`.
    // `frame` is the size of the shared frame (the capture track's settings): on Wayland the
    // portal never says WHICH monitor was picked, so main matches the share to an output by
    // size. A hint only - main validates it and refuses rather than guesses.
    annotationOverlayShow: (sourceId: string, frame?: { width: number; height: number }, chosenDisplayId?: number, hint?: unknown): Promise<unknown> =>
        ipcRenderer.invoke('annot-overlay:show', sourceId, frame, chosenDisplayId, hint),
    annotationOverlayHide: (): Promise<void> =>
        ipcRenderer.invoke('annot-overlay:hide'),
    annotationOverlayPush: (delta: unknown): void =>
        ipcRenderer.send('annot-overlay:delta', delta),
    // Main took the overlay down by itself (X11: the compositing manager went away mid-share).
    // Carries no payload: the only reason there is today is 'no_compositor'.
    onAnnotationOverlayEnded: (callback: () => void): (() => void) => subscribeNoArgs('annot-overlay:ended', callback),

    /** macOS Screen Recording (TCC) status; 'not-applicable' on Windows/Linux. */
    getScreenCaptureAccess: (): Promise<string> =>
        ipcRenderer.invoke('screen-capture:get-access-status'),
    /** macOS only: open System Settings at Privacy & Security → Screen Recording.
     *  Takes no argument — the URL is a constant in the main process. */
    openScreenRecordingSettings: (): Promise<boolean> =>
        ipcRenderer.invoke('screen-capture:open-privacy-settings'),
    /** macOS camera / microphone (TCC) status; 'not-applicable' on Windows/Linux. */
    getMediaAccess: (kind: 'camera' | 'microphone'): Promise<string> =>
        ipcRenderer.invoke('media-access:get-status', kind),
    /** macOS only: open the Camera or Microphone privacy pane. */
    openMediaPrivacySettings: (kind: 'camera' | 'microphone'): Promise<boolean> =>
        ipcRenderer.invoke('media-access:open-settings', kind),

    // Native per-app audio capture (Windows WASAPI ApplicationLoopback / macOS ScreenCaptureKit)
    getPidFromSourceId: (sourceId: string): Promise<number | null> =>
        ipcRenderer.invoke('audio:get-pid-from-source-id', sourceId),
    getOwnPid: (): Promise<number> =>
        ipcRenderer.invoke('audio:get-own-pid'),
    isAudioCaptureSupported: (): Promise<boolean> =>
        ipcRenderer.invoke('audio:is-capture-supported'),
    // Output device facts (form factor / port / transport) for the echo-cancellation auto default.
    getAudioOutputFacts: (): Promise<unknown[]> =>
        ipcRenderer.invoke('audio:output-facts'),
    startWindowAudioCapture: (pid: number, mode: 'include' | 'exclude' = 'include', grantToken?: string): Promise<boolean> =>
        ipcRenderer.invoke('audio:start-window-capture', pid, mode, grantToken),
    stopWindowAudioCapture: (): Promise<void> =>
        ipcRenderer.invoke('audio:stop-window-capture'),
    // Linux Wayland window shares: audio from one APPLICATION (electron/app-audio.ts). The list is
    // [{ handle, name, binary }] with handles main issued; the start takes a handle, never a pid or a name.
    listAudioApps: (): Promise<{ handle: string; name: string; binary: string }[]> =>
        ipcRenderer.invoke('audio:list-apps'),
    startAppAudioCapture: (handle: string, grantToken?: string): Promise<boolean> =>
        ipcRenderer.invoke('audio:start-app-capture', handle, grantToken),
    onWindowAudioChunk: (
        callback: (chunk: { sampleRate: number; channels: number; data: ArrayBuffer }) => void
    ) => {
        ipcRenderer.removeAllListeners('audio:chunk');
        ipcRenderer.on('audio:chunk', (_event, chunk) => callback(chunk));
    },
    removeWindowAudioChunkListener: () => {
        ipcRenderer.removeAllListeners('audio:chunk');
    },
    // Reliability audit (Phase K): fires once when the native WASAPI addon
    // detects the captured process has exited mid-share — distinct from
    // silence (the process is gone, not just quiet). See audio_capture.cc's
    // IsProcessAlive.
    onWindowAudioProcessExited: (callback: () => void) => {
        ipcRenderer.removeAllListeners('audio:capture-process-exited');
        ipcRenderer.on('audio:capture-process-exited', () => callback());
    },
    removeWindowAudioProcessExitedListener: () => {
        ipcRenderer.removeAllListeners('audio:capture-process-exited');
    },
    // macOS ScreenCaptureKit: the capture could not start or was stopped
    // (reason: 'permission' = Screen Recording not granted, 'no-target',
    // 'stopped' = the system "Stop sharing" control, 'unsupported', 'error').
    onWindowAudioFailed: (callback: (info: { reason: string }) => void) => {
        ipcRenderer.removeAllListeners('audio:capture-failed');
        ipcRenderer.on('audio:capture-failed', (_event, info) => callback({ reason: String(info?.reason ?? 'error') }));
    },
    removeWindowAudioFailedListener: () => {
        ipcRenderer.removeAllListeners('audio:capture-failed');
    },

    // Display refresh rates — the hard ceiling on screen-share frame rate.
    getDisplayRefreshRates: (): Promise<Array<{ id: string; displayFrequency: number; isPrimary: boolean; hostsWindow?: boolean; captureFpsCeiling?: number | null }>> =>
        ipcRenderer.invoke('display:get-refresh-rates'),

    // Does a capture here go through the desktop's own portal chooser (a native
    // Wayland client)? Decides whether a share may capture twice
    // (utils/sharePlatformSupport.ts). A boolean; false off Linux.
    getShareCapturePath: (): Promise<{ viaPortal: boolean; restoreListed?: boolean }> => ipcRenderer.invoke('share:capture-path'),

    // Stream-stats overlay: what the OS/Chromium side of a screen share looks
    // like (captured display's Hz, expected capturer, GPUs, HW-encode status),
    // and — when the capture timing log is on — Chromium's own per-frame
    // capture timing. Both read-only. Shapes: src/env.d.ts.
    getScreenShareDiagnostics: (sourceId: string, sharedRect?: { x: number; y: number; width: number; height: number } | null): Promise<unknown> =>
        ipcRenderer.invoke('screenshare:get-diagnostics', sourceId, sharedRect ?? null),
    // A window share Windows would not capture: the window's state and the screens holding it
    // (main: 'screen-share:window-geometry'; src/utils/windowShareFallback.ts narrows it).
    getWindowShareGeometry: (sourceId: string, windowOnly?: boolean): Promise<unknown> =>
        ipcRenderer.invoke('screen-share:window-geometry', sourceId, windowOnly === true),
    // HDR screen shares (Windows): our own tone-mapped capture of a screen in
    // HDR mode (electron/hdr-share.ts, src/utils/hdrSharePipeline.ts).
    /** Electron → Next hand-over: the page's row collector (see `handoverCollector`). */
    setHandoverCollector: (fn: (() => Promise<unknown>) | null): void => {
        handoverCollector = typeof fn === 'function' ? fn : null;
    },
    hdrShare: {
        probe: (sourceId: string): Promise<unknown> => ipcRenderer.invoke('share:hdr-probe', sourceId),
        start: (sourceId: string, grantToken: string | undefined, opts: { width: number; height: number; maxFps: number }): Promise<unknown> =>
            ipcRenderer.invoke('share:hdr-start', sourceId, grantToken, opts),
        stop: (session?: number): Promise<void> => ipcRenderer.invoke('share:hdr-stop', session),
        stats: (): Promise<unknown> => ipcRenderer.invoke('share:hdr-stats'),
        /** One receiver at a time; null stops delivering (frames are then released unseen). */
        setFrameReceiver: (cb: ((frame: VideoFrame, session: number) => void) | null): void => {
            hdrFrameReceiver = typeof cb === 'function' ? cb : null;
        },
        onEnded: (cb: ((session: number, reason: string) => void) | null): void => {
            ipcRenderer.removeAllListeners('share:hdr-ended');
            if (typeof cb === 'function') {
                ipcRenderer.on('share:hdr-ended', (_e, session: unknown, reason: unknown) => cb(Number(session), String(reason ?? 'ended')));
            }
        },
    },
    // `frames` (optional): summarise only the newest N polls (10–300).
    getScreenCaptureTiming: (frames?: number): Promise<unknown> =>
        ipcRenderer.invoke('screenshare:get-capture-timing', frames),
    // In-call performance helper: { renderer, gpu } CPU % of one core.
    getProcessCpu: (): Promise<unknown> =>
        ipcRenderer.invoke('perf:get-process-cpu'),
    // Settings → Advanced → screen capture method / capture timing log.
    // Stored by main in <userData>/startup-flags.json and applied as Chromium
    // switches on the NEXT launch (electron/startup-flags.ts). Replies are
    // `unknown` on purpose — src/utils/startupFlags.ts narrows them.
    getStartupFlags: (): Promise<unknown> => ipcRenderer.invoke('app:get-startup-flags'),
    setStartupFlags: (patch: { screenCapturer?: 'auto' | 'dxgi' | 'wgc'; captureLog?: boolean; gamingVideo?: boolean; linuxHwEncode?: boolean; linuxHwDecode?: boolean }): Promise<unknown> =>
        ipcRenderer.invoke('app:set-startup-flags', patch),
    // Linux + NVIDIA: is the VA-API video driver missing, and "install it". Neither call carries an argument:
    // main picks the package from /etc/os-release and asks PackageKit (polkit shows the password dialog).
    // Replies are `unknown`; src/utils/nvidiaVaapi.ts narrows them.
    getNvidiaVaapiStatus: (): Promise<unknown> => ipcRenderer.invoke('linux:nvidia-vaapi-status'),
    installNvidiaVaapiDriver: (): Promise<unknown> => ipcRenderer.invoke('linux:nvidia-vaapi-install'),
    // Linux + Intel/AMD: is the VA-API driver decode-only (no hardware ENCODE), and "install the encoder driver". No arguments;
    // main picks the package. Replies are `unknown`; src/utils/videoEncodeDriver.ts narrows them.
    getVideoEncodeDriverStatus: (): Promise<unknown> => ipcRenderer.invoke('linux:video-encode-driver-status'),
    installVideoEncodeDriver: (): Promise<unknown> => ipcRenderer.invoke('linux:video-encode-driver-install'),
    // Linux hardware (VA-API) video encode: the renderer saw the hardware encoder fail. One word from a
    // fixed list; main records at most one ledger entry per launch (electron/linux-video-encode.ts).
    reportLinuxHwEncodeFailure: (kind: 'gpu_crash' | 'hw_lost' | 'stall' | 'drift' | 'high_start'): Promise<boolean> =>
        ipcRenderer.invoke('linux-hw-encode:report-failure', kind),
    // "Prioritize call video while gaming": tells main a call started/ended so
    // it can raise / restore process priority (electron/gaming-video-mode.ts).
    // Main rejects anything but a boolean.
    setCallMediaActive: (active: boolean): Promise<void> =>
        ipcRenderer.invoke('call:set-media-active', active),
    // "Prioritize calls and screen share while gaming": tells main a screen share went
    // live / ended so it can raise / restore process priority and hold /
    // release a prevent-app-suspension power request (electron/share-boost.ts).
    // Narrow on purpose: one boolean, nothing else; main rejects anything else.
    setShareActive: (active: boolean): Promise<void> =>
        ipcRenderer.invoke('share:set-active', active),
    // Same idea for OUR camera being published: main then keeps the webcam's
    // Video Capture process out of OS throttling / at a higher GPU class, so a
    // game in front cannot freeze it (electron/share-boost.ts). One boolean.
    setCameraActive: (active: boolean): Promise<void> =>
        ipcRenderer.invoke('camera:set-active', active),
    // What has the screen right now (Windows; null elsewhere): the Windows
    // notification state, the foreground program's basename, whether its
    // window covers its monitor / is ours / is on the shared screen. For the
    // share_fps / share_background diagnostics. Takes only the share's capture source id (main validates
    // it); returns no titles and no handles (electron/share-foreground.ts).
    getShareForegroundInfo: (sourceId?: string): Promise<unknown> =>
        ipcRenderer.invoke('share:get-foreground-info', sourceId),
    // Quick Screen Share: the capture source id of the window that was in front
    // when the global shortcut was pressed (captured by main at that moment),
    // or null = use the fallback. Takes no arguments by design.
    getQuickShareForegroundSource: (): Promise<string | null> =>
        ipcRenderer.invoke('share:quick-share-foreground'),
    // Main applied / re-applied / restored the OS power-throttling opt-out for
    // the share (electron/share-boost.ts); the renderer logs it as the
    // `share_power` call event. Payload is `unknown` on purpose: the
    // renderer narrows it (src/utils/sharePowerEvent.ts).
    onSharePower: (cb: (report: unknown) => void): (() => void) => {
        const listener = (_e: Electron.IpcRendererEvent, report: unknown) => cb(report);
        ipcRenderer.on('share:power', listener);
        return () => ipcRenderer.removeListener('share:power', listener);
    },
    // Main raised / re-applied / restored the GPU scheduling class (D3DKMT) for
    // the share (electron/share-boost.ts GpuSchedulingBoost); logged as the
    // `share_gpu_sched` call event. `unknown` on purpose (src/utils/shareGpuSchedEvent.ts narrows it).
    onShareGpuSched: (cb: (report: unknown) => void): (() => void) => {
        const listener = (_e: Electron.IpcRendererEvent, report: unknown) => cb(report);
        ipcRenderer.on('share:gpu-sched', listener);
        return () => ipcRenderer.removeListener('share:gpu-sched', listener);
    },
    // Optional SOCKS5 proxy (electron/proxy-settings.ts). Replies are `unknown`: src/utils/networkProxy.ts narrows them.
    getProxySettings: (): Promise<unknown> => ipcRenderer.invoke('proxy:get'),
    setProxySettings: (cfg: { enabled: boolean; host: string; port: number; username: string; password?: string }): Promise<unknown> => ipcRenderer.invoke('proxy:set', cfg),
    testProxy: (): Promise<unknown> => ipcRenderer.invoke('proxy:test'),
    relaunchApp: (): Promise<void> => ipcRenderer.invoke('app:relaunch'),

    // GPU process restart (electron/gpu-restart.ts): main says the GPU process
    // died and Chromium is starting a new one; the renderer recovers a call's
    // video and answers what it did. The payload is `unknown` on purpose —
    // src/utils/gpuRecovery.ts parseGpuRestartedPayload narrows it; main
    // rejects a malformed answer (parseGpuRecoveryReport).
    onGpuProcessRestarted: (callback: (payload: unknown) => void): (() => void) => {
        const wrapped = (_e: unknown, payload: unknown) => callback(payload);
        ipcRenderer.on('gpu:process-restarted', wrapped);
        return () => ipcRenderer.removeListener('gpu:process-restarted', wrapped);
    },
    reportGpuRecovery: (report: { seq: number; outcome: 'recovered' | 'restart_prompted' | 'not_in_call' }): Promise<void> =>
        ipcRenderer.invoke('gpu:recovery-outcome', { seq: report.seq, outcome: report.outcome }),

    // System idle detection (for presence auto-away, and Screen Lock's inactivity timeout)
    getSystemIdleTime: (): Promise<number> => ipcRenderer.invoke('system:get-idle-time'),
    // Freeze diagnostic (Settings → Advanced → Performance log). Rows carry a
    // timestamp, a duration and static activity labels only.
    perfRecord: (rows: Array<{ at: number; ms: number; activity: string }>): Promise<number> =>
        ipcRenderer.invoke('perf:record', rows),
    perfGetLog: (): Promise<Array<{ at: number; source: 'main' | 'renderer'; ms: number; activity: string }>> =>
        ipcRenderer.invoke('perf:get-log'),
    perfClear: (): Promise<void> => ipcRenderer.invoke('perf:clear'),
    /** A call-engine breadcrumb kept by MAIN, so it survives a renderer
     *  crash (src/utils/crashBreadcrumbs.ts). Static kind + scalar detail. */
    perfBreadcrumb: (name: string, detail: string): void => {
        ipcRenderer.send('perf:breadcrumb', String(name).slice(0, 48), String(detail).slice(0, 240));
    },
    /** True when a renderer died with 0xC000001D recently (electron/crash-strike.ts): the camera stays off hardware codecs. */
    cameraHwCrashStrike: (): Promise<boolean> => ipcRenderer.invoke('camera:hw-crash-strike'),
    /** "Run a 60-second freeze capture": main lowers its stall threshold to
     *  100 ms and samples process CPU/memory every 2 s for `ms`. */
    perfStartCapture: (ms?: number): Promise<void> => ipcRenderer.invoke('perf:start-capture', ms),

    // Crash / issue reporter (electron/diagnostics.ts). Replies are `unknown`
    // on purpose — src/utils/diagnostics/ipc.ts narrows every field.
    diagGetSystemInfo: (): Promise<unknown> => ipcRenderer.invoke('diag:get-system-info'),
    diagGetPendingCrashes: (): Promise<unknown> => ipcRenderer.invoke('diag:get-pending-crashes'),
    diagClearPendingCrashes: (signatures?: string[]): Promise<void> => ipcRenderer.invoke('diag:clear-pending-crashes', signatures),
    diagMarkCrashesSeen: (signatures?: string[]): Promise<void> => ipcRenderer.invoke('diag:mark-crashes-seen', signatures),
    diagUncleanPromptOutcome: (outcome: 'dismissed' | 'reviewed'): Promise<void> => ipcRenderer.invoke('diag:unclean-prompt-outcome', outcome),
    diagGetSuppressedUnclean: (): Promise<unknown> => ipcRenderer.invoke('diag:get-suppressed-unclean'),
    diagRecordRendererCrash: (payload: { name?: string; message?: string; stack?: string }): Promise<void> =>
        ipcRenderer.invoke('diag:record-renderer-crash', payload),
    /** Main shows the save dialog; only the report TEXT crosses the bridge. */
    diagSaveReport: (category: string, json: string): Promise<{ status: 'saved' | 'cancelled' }> =>
        ipcRenderer.invoke('diag:save-report', category, json),

    // Screen Lock: fired when the OS locks its screen or the machine suspends
    // (Windows + macOS reliably; Linux best-effort via suspend only).
    onOsLockScreen: (callback: () => void): (() => void) => {
        const wrapped = () => callback();
        ipcRenderer.on('os-lock-screen', wrapped);
        return () => ipcRenderer.removeListener('os-lock-screen', wrapped);
    },

    // Continuity (cross-device attention routing): the four OS power/lock
    // signals, one-for-one ('lock-screen' | 'unlock-screen' | 'suspend' |
    // 'resume'), so useRealtime.ts can tell lock from suspend and keep a PC
    // reported not-in-use until the matching unlock. The payload is a string
    // from a closed set; the renderer's reducer ignores anything else.
    onOsPowerSignal: (callback: (signal: string) => void): (() => void) => {
        const wrapped = (_event: unknown, signal: unknown) => {
            if (typeof signal === 'string') callback(signal);
        };
        ipcRenderer.on('os-power-signal', wrapped);
        return () => ipcRenderer.removeListener('os-power-signal', wrapped);
    },

    // Wake counterpart to onOsLockScreen — fires on resume-from-sleep and on
    // screen-unlock-without-suspend. Consumed by useRealtime.ts to force an
    // immediate WebSocket reconnect rather than waiting for the liveness
    // watchdog to notice the socket died silently across the sleep.
    onOsResume: (callback: () => void): (() => void) => {
        const wrapped = () => callback();
        ipcRenderer.on('os-resume', wrapped);
        return () => ipcRenderer.removeListener('os-resume', wrapped);
    },

    // Filesystem & dialogs (for backup/restore)
    // Combined: shows OS save-dialog then writes the file entirely in the main
    // process.  Safer than showSaveDialog + writeFile separately because the
    // chosen path never needs to pass assertInsideUserData.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    saveFileAs: (opts: any, data: Uint8Array): Promise<{ canceled: boolean; filePath?: string; size?: number }> =>
        ipcRenderer.invoke('fs:save-file-as', opts, data),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
    showSaveDialog: (opts: any): Promise<any> => ipcRenderer.invoke('dialog:save', opts),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
    showOpenDialog: (opts: any): Promise<any> => ipcRenderer.invoke('dialog:open', opts),
    writeFile: (filePath: string, data: Uint8Array): Promise<{ ok: boolean; size: number }> =>
        ipcRenderer.invoke('fs:write-file', filePath, data),
    writeBackupFile: (dir: string, filename: string, data: Uint8Array): Promise<{ ok: boolean; path: string; size: number }> =>
        ipcRenderer.invoke('fs:write-backup-file', dir, filename, data),
    readFile: (filePath: string): Promise<ArrayBuffer> =>
        ipcRenderer.invoke('fs:read-file', filePath),
    readDir: (dirPath: string): Promise<string[]> =>
        ipcRenderer.invoke('fs:read-dir', dirPath),
    deleteFile: (filePath: string): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('fs:unlink', filePath),
    registerDir: (dirPath: string): Promise<{ ok: boolean }> =>
        ipcRenderer.invoke('fs:register-dir', dirPath),

    // Streamed single-file backup writer (see backupContainer.ts / driveBackup.ts).
    // The renderer encrypts records and appends them through a session; commit
    // fsyncs and atomically renames the temp file over the final `.enc`, so a
    // crash mid-write can never leave a half-written backup as the only copy.
    // mode 'fresh' (default) writes `<name>.partial` and renames on commit;
    // 'update' opens the existing file for in-place append + pointer patch.
    backupBeginWrite: (dir: string, filename: string, mode: 'fresh' | 'update' = 'fresh'): Promise<{ sessionId: string; size: number }> =>
        ipcRenderer.invoke('backup:begin-write', dir, filename, mode),
    backupAppend: (sessionId: string, data: Uint8Array): Promise<void> =>
        ipcRenderer.invoke('backup:append', sessionId, data),
    backupWriteAt: (sessionId: string, offset: number, data: Uint8Array): Promise<void> =>
        ipcRenderer.invoke('backup:write-at', sessionId, offset, data),
    backupCommit: (sessionId: string): Promise<{ path: string; size: number }> =>
        ipcRenderer.invoke('backup:commit', sessionId),
    backupAbort: (sessionId: string): Promise<void> =>
        ipcRenderer.invoke('backup:abort', sessionId),
    // Random-access reads for restore — a backup can be hundreds of MB, and
    // the container format only needs the index + the records being applied.
    backupStat: (filePath: string): Promise<{ size: number; mtimeMs: number } | null> =>
        ipcRenderer.invoke('backup:stat', filePath),
    backupReadRange: (filePath: string, offset: number, length: number): Promise<ArrayBuffer> =>
        ipcRenderer.invoke('backup:read-range', filePath, offset, length),
    /** Scratch directory (under userData) where the Drive copy is staged
     *  before upload / after download. */
    backupStagingDir: (): Promise<string> =>
        ipcRenderer.invoke('backup:staging-dir'),
    // Drive transfers run in the main process (resumable, streamed from
    // disk, checksum-verified) — see electron/driveTransfer.ts.
    // Drive REST access also lives in the main process: the renderer never
    // holds a Drive token. These are the only Drive lookups it can ask for
    // (electron/drive-api.ts validates every argument).
    gdriveResolveFolder: (storedFolderId: string | null | undefined, create: boolean): Promise<{ folderId: string | null; recovered: boolean }> =>
        ipcRenderer.invoke('gdrive:resolve-folder', storedFolderId, create),
    gdriveEnsureFolder: (): Promise<{ folderId: string }> =>
        ipcRenderer.invoke('gdrive:ensure-folder'),
    gdriveResolveBackupTarget: (storedFolderId: string | null | undefined, fileName: string): Promise<DriveBackupTarget> =>
        ipcRenderer.invoke('gdrive:resolve-backup-target', storedFolderId, fileName),
    gdriveLocateBackup: (storedFolderId: string | null | undefined, fileBase: string | null | undefined): Promise<{
        file: DriveBackupFile | null; folderId: string | null; recovered: boolean; inFolder: boolean;
    }> => ipcRenderer.invoke('gdrive:locate-backup', storedFolderId, fileBase),
    gdriveStatFile: (fileId: string): Promise<{ size: number; modifiedTime?: string } | null> =>
        ipcRenderer.invoke('gdrive:stat-file', fileId),
    gdriveFindFile: (folderId: string, fileName: string): Promise<DriveBackupFile | null> =>
        ipcRenderer.invoke('gdrive:find-file', folderId, fileName),
    gdriveListFolder: (folderId: string): Promise<DriveBackupFile[]> =>
        ipcRenderer.invoke('gdrive:list-folder', folderId),
    gdriveDeleteFolderFiles: (folderId: string, names: string[]): Promise<{ deleted: number; failed: number }> =>
        ipcRenderer.invoke('gdrive:delete-folder-files', folderId, names),
    gdriveUploadFile: (folderId: string, fileName: string, filePath: string, existingFileId?: string): Promise<{ id: string; size: number; md5Checksum: string }> =>
        ipcRenderer.invoke('gdrive:upload-file', folderId, fileName, filePath, existingFileId),
    gdriveDownloadFile: (fileId: string, fileName: string): Promise<{ path: string; size: number }> =>
        ipcRenderer.invoke('gdrive:download-file', fileId, fileName),
    onGdriveTransferProgress: (cb: (p: { kind: 'upload' | 'download'; done: number; total: number }) => void): (() => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, p: { kind: 'upload' | 'download'; done: number; total: number }) => cb(p);
        ipcRenderer.on('gdrive:transfer-progress', wrapped);
        return () => ipcRenderer.removeListener('gdrive:transfer-progress', wrapped);
    },
    getUserDataPath: (): Promise<string> =>
        ipcRenderer.invoke('app:get-user-data-path'),
    // Settings → Storage → "Where your data is kept" (electron/storage-location-ipc.ts).
    // No path ever goes from here to main: folders come from a main-process
    // dialog, and startMove takes only the token that dialog's preflight returned.
    storageLocation: {
        get: (): Promise<unknown> => ipcRenderer.invoke('storage-location:get'),
        choose: (): Promise<unknown> => ipcRenderer.invoke('storage-location:choose'),
        preflightDefault: (): Promise<unknown> => ipcRenderer.invoke('storage-location:preflight-default'),
        startMove: (token: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('storage-location:start-move', String(token)),
        attachChoose: (): Promise<unknown> => ipcRenderer.invoke('storage-location:attach-choose'),
        attachConfirm: (token: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('storage-location:attach-confirm', String(token)),
        // No second argument here: this app never converts a folder, so it never takes a recovery key (the Rust app does).
        detach: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('storage-location:detach'),
        recheck: (): Promise<unknown> => ipcRenderer.invoke('storage-location:recheck'),
        restart: (): Promise<void> => ipcRenderer.invoke('storage-location:restart'),
        onStatus: (cb: (e: unknown) => void): (() => void) => {
            const wrapped = (_e: Electron.IpcRendererEvent, payload: unknown) => cb(payload);
            ipcRenderer.on('storage-location:status', wrapped);
            return () => ipcRenderer.removeListener('storage-location:status', wrapped);
        },
        onMoveAborted: (cb: () => void): (() => void) => {
            const wrapped = () => cb();
            ipcRenderer.on('storage-location:move-aborted', wrapped);
            return () => ipcRenderer.removeListener('storage-location:move-aborted', wrapped);
        },
    },

    // The safe copy of the message store (electron/store-safety.ts; page side: src/utils/storeSafety.ts).
    storeSafety: {
        info: (): Promise<unknown> => ipcRenderer.invoke('store-safety:info'),
        opened: (created: boolean): Promise<unknown> => ipcRenderer.invoke('store-safety:opened', created === true),
        loaded: (report: { status: string; records: number }): Promise<unknown> => ipcRenderer.invoke('store-safety:loaded', report),
        retry: (): Promise<unknown> => ipcRenderer.invoke('store-safety:retry'),
        accept: (): Promise<unknown> => ipcRenderer.invoke('store-safety:accept'),
        seenNotice: (): Promise<unknown> => ipcRenderer.invoke('store-safety:seen-notice'),
        releaseHold: (): Promise<unknown> => ipcRenderer.invoke('store-safety:release-hold'),
        forget: (): Promise<unknown> => ipcRenderer.invoke('store-safety:forget'),
        showFolder: (): Promise<unknown> => ipcRenderer.invoke('store-safety:show-folder'),
    },

    // Fetch a remote URL through the main process, bypassing renderer CORS/hotlink restrictions.
    // Returns { b64: string, mimeType: string }.
    fetchBinary: (url: string): Promise<{ b64: string; mimeType: string }> =>
        ipcRenderer.invoke('net:fetch-binary', url),

    // Link embeds (electron/media-embed/ipc.ts). YouTube title + channel for the
    // click-to-play facade; main builds the oEmbed URL from the id. null on any failure.
    youtubeOEmbed: (id: string): Promise<{ title: string; author: string } | null> =>
        ipcRenderer.invoke('embed:youtube-oembed', id),
    // A direct media link the chat is showing → its clmedia:// stream URL.
    registerMedia: (url: string, kind: 'video' | 'image'): Promise<{ ok: true; src: string } | { ok: false }> =>
        ipcRenderer.invoke('embed:register-media', url, kind),
    // A supported clip PAGE (Medal, Streamable, Imgur, Tenor, Giphy) → the
    // clmedia:// URL of the video it publishes; main fetches the page on click.
    resolveClipMedia: (pageUrl: string): Promise<{ ok: true; src: string; width?: number; height?: number; title?: string } | { ok: false; reason: 'unsupported' | 'no-media' | 'failed' }> =>
        ipcRenderer.invoke('embed:resolve-clip', pageUrl),
    // A SENDER's embed named the video file of a clip page: main checks it is
    // on that provider's media hosts and returns its clmedia:// URL (no page fetch).
    registerClipMedia: (pageUrl: string, mediaUrl: string): Promise<{ ok: true; src: string } | { ok: false }> =>
        ipcRenderer.invoke('embed:register-clip-media', pageUrl, mediaUrl),
    // Phase 4: a SENDER's post embed (X / Reddit) named its video file: main checks
    // the page is a post and the file is on that provider's media host (video.twimg.com, v.redd.it).
    registerPostMedia: (pageUrl: string, mediaUrl: string): Promise<{ ok: true; src: string } | { ok: false }> =>
        ipcRenderer.invoke('embed:register-post-media', pageUrl, mediaUrl),
    // The SENDER's frame grab (embeds-always-thumb): the video file its own
    // unfurler found for a clip page / post / direct video link → a fresh,
    // byte-budgeted clmedia:// URL (main re-checks the hosts).
    registerThumbMedia: (pageUrl: string, mediaUrl: string): Promise<{ ok: true; src: string } | { ok: false }> =>
        ipcRenderer.invoke('embed:register-thumb-media', pageUrl, mediaUrl),
    // Music embeds (2026-12-08): a Bandcamp album / track page → the numeric id its
    // player needs, read by main on play from that artist's bandcamp.com page only.
    bandcampPlayer: (pageUrl: string): Promise<{ kind: 'album' | 'track'; id: string } | null> =>
        ipcRenderer.invoke('embed:bandcamp-player', pageUrl),
    // Sender-side link preview (electron/unfurl): THIS device visits a link the
    // user is about to send; returns a draft embed + the preview image's bytes.
    unfurlLink: (url: string): Promise<{ ok: true; embed: Record<string, unknown>; image?: { bytes: Uint8Array; mime: string }; icon?: { bytes: Uint8Array; mime: string }; images?: { bytes: Uint8Array; mime: string }[]; snapshot?: true; snapshotable?: true; copy?: { mediaUrl: string; mime: string; bytes?: number }; transient?: true } | { ok: false; reason: string }> =>
        ipcRenderer.invoke('embed:unfurl', url),
    // A page the unfurler read fine but that has no picture: main takes a
    // snapshot of it in a locked-down hidden window (electron/unfurl/page-snapshot.ts).
    // Main only does this for a URL embed:unfurl just flagged; `token` names the
    // job so the renderer can cancel it when the link leaves the draft.
    snapshotPage: (url: string, token: string): Promise<{ ok: true; bytes: Uint8Array; mime: 'image/png'; width: number; height: number; ms: number } | { ok: false; reason: string }> =>
        ipcRenderer.invoke('embed:snapshot', url, token),
    cancelPageSnapshot: (token: string): Promise<boolean> => ipcRenderer.invoke('embed:snapshot-cancel', token),
    // The SENDER's copy of linked media from an EXPIRING link (embeds-media-everywhere):
    // the whole file, for a URL embed:unfurl just offered a copy of (main re-checks the
    // offer, caps it at min(maxBytes, the cap for its type) and sniffs the bytes).
    fetchMediaCopy: (url: string, maxBytes: number): Promise<{ ok: true; bytes: Uint8Array; mime: string; width?: number; height?: number; duration_s?: number; has_audio?: boolean; animated?: boolean } | { ok: false; reason: string }> =>
        ipcRenderer.invoke('embed:media-copy', url, maxBytes),

    // Open URL in the system default browser (validated http/https only).
    openExternal: (url: string) => ipcRenderer.invoke('shell:open-external', url),

    // Approve a PayPal payment in a window of the app (never the browser).
    paypalApprove: (url: string): Promise<'approved' | 'cancelled'> => ipcRenderer.invoke('paypal:approve', url),

    // A payment method that redirects: wait for the app's payment window, or stop waiting.
    payRedirectWait: (): Promise<'returned' | 'closed' | 'none'> => ipcRenderer.invoke('pay:redirect-wait'),
    payRedirectDone: (): Promise<void> => ipcRenderer.invoke('pay:redirect-done'),

    // Global keyboard shortcuts (controls that work even when Cipherline is not focused).
    // map: { accelerator: actionId } — synced whenever keybinds change. Returns
    // the action ids whose global registration failed (e.g. unsupported under
    // Wayland) so the renderer can fall back to a focused-window listener.
    syncGlobalShortcuts: (map: Record<string, string>, portalMap?: Record<string, string>): Promise<{ failed: string[]; status?: { mode: 'native' | 'portal' | 'unavailable'; reason: string; desktop: string; portal?: { bound: string[]; notBound: string[] }; appId?: string } }> =>
        // portalMap: the stable set the Wayland portal binds (drawing-request pair always in).
        ipcRenderer.invoke('keybinds:sync-global-shortcuts', map, portalMap),
    // Wayland: open the desktop's own settings for Cipherline's shortcuts (resolves false when unavailable).
    configureDesktopShortcuts: (): Promise<boolean> => ipcRenderer.invoke('keybinds:configure-desktop-shortcuts'),
    // Fired from main process when a global shortcut is pressed.
    onGlobalShortcut: (callback: (actionId: string) => void): (() => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, actionId: string) => callback(actionId);
        ipcRenderer.on('global-shortcut-fired', wrapped);
        return () => ipcRenderer.removeListener('global-shortcut-fired', wrapped);
    },

    // System-wide HOLD keys (push-to-talk / push-to-mute): main watches whether the chosen combo is held (works
    // while Cipherline is unfocused) and sends down/up. `combo` null stops that slot's watch. ok:false /
    // 'unsupported' = this session or an older native build has no watcher: the renderer's focused-window
    // listener is then the only path (`detail` says why). `slot`: 'push-to-talk' | 'push-to-mute'.
    setGlobalHoldKey: (slot: string, combo: string | null): Promise<{ ok: true; watching: boolean } | { ok: false; reason: 'unsupported' | 'bad-key' | 'failed'; detail?: string }> =>
        ipcRenderer.invoke('hold-key:set', slot, combo),
    onGlobalHoldState: (callback: (slot: string, down: boolean) => void): (() => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, slot: string, down: boolean) => callback(slot, down === true);
        ipcRenderer.on('hold-key:state', wrapped);
        return () => ipcRenderer.removeListener('hold-key:state', wrapped);
    },
    // Dry run: would this hold key work while another app has focus on this system? (no watch is started)
    checkGlobalHoldKey: (combo: string): Promise<unknown> => ipcRenderer.invoke('hold-key:check', combo),
    // Windows: true while the focused window is an elevated program that hides the key state from us.
    onHoldKeyElevation: (callback: (blocked: boolean) => void): (() => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, blocked: boolean) => callback(blocked === true);
        ipcRenderer.on('hold-key:elevation', wrapped);
        return () => ipcRenderer.removeListener('hold-key:elevation', wrapped);
    },
    // Problem report: hold-key backend and watcher status (no key text).
    getHoldKeyDiagnostics: (): Promise<unknown> => ipcRenderer.invoke('hold-key:diagnostics'),

    // Custom window controls (Windows / Linux)
    minimizeWindow: () => ipcRenderer.send('win:minimize'),
    maximizeWindow: () => ipcRenderer.send('win:maximize'),
    closeWindow: () => ipcRenderer.send('win:close'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('win:is-maximized'),
    onMaximizeChange: (callback: (maximized: boolean) => void): (() => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, val: boolean) => callback(val);
        ipcRenderer.on('win:maximized', wrapped);
        return () => ipcRenderer.removeListener('win:maximized', wrapped);
    },
    // Privacy: screen-capture protection toggle. When enabled, the window
    // appears blank in OS screenshots and (where supported) screen recordings.
    setContentProtection: (enabled: boolean) =>
        ipcRenderer.send('win:set-content-protection', enabled),

    // The call in a window of its own (electron/call-popout.ts): permission to open it, and keep it on top. Nothing of a call passes here.
    callPopout: {
        ticket: (): Promise<string | null> => ipcRenderer.invoke('call-popout:ticket'),
        state: (): Promise<{ open: boolean; alwaysOnTop: boolean; maximized: boolean }> => ipcRenderer.invoke('call-popout:state'),
        control: (what: 'close' | 'always-on-top' | 'show' | 'show-app', on?: boolean) => ipcRenderer.send('call-popout:control', what, on),
        onState: (callback: (s: { open: boolean; alwaysOnTop: boolean; maximized: boolean }) => void): (() => void) => {
            const wrapped = (_e: Electron.IpcRendererEvent, s: { open: boolean; alwaysOnTop: boolean; maximized: boolean }) => callback(s);
            ipcRenderer.on('call-popout:state', wrapped);
            return () => ipcRenderer.removeListener('call-popout:state', wrapped);
        },
    },

    // Game detection — notifies renderer when a game is started/stopped.
    // Returns an unsubscribe function. processName is the matched executable
    // name — what settings' ignore list operates on (Settings ▸ Game Activity
    // needs it to offer "ignore what's currently detected").
    // `source: 'rpc'` = announced by a local app over Rich Presence, with its
    // validated detail lines (electron/rich-presence.ts); processName is then
    // the sender's executable or `rpc:<application id>`.
    onGameDetected: (cb: (data: BridgeGame) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, data: unknown) => {
            const g = toBridgeGame(data);
            if (g) cb(g);
        };
        ipcRenderer.on('game:detected', listener);
        return () => ipcRenderer.removeListener('game:detected', listener);
    },
    onGameStopped: (cb: () => void): (() => void) => {
        const listener = () => cb();
        ipcRenderer.on('game:stopped', listener);
        return () => ipcRenderer.removeListener('game:stopped', listener);
    },
    getCurrentGame: async (): Promise<BridgeGame | null> => toBridgeGame(await ipcRenderer.invoke('game:get-current')),
    // A game that normally announces Rich Presence is running, but another
    // Rich Presence app holds the local endpoint (electron/rich-presence.ts
    // HeldHintTracker). Carries the game's name only.
    onRichPresenceHeld: (cb: (data: { name: string }) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, data: unknown) => {
            const name = data && typeof data === 'object' ? bridgeText((data as { name?: unknown }).name, 200) : null;
            if (name) cb({ name });
        };
        ipcRenderer.on('game:rpc-held', listener);
        return () => ipcRenderer.removeListener('game:rpc-held', listener);
    },
    // The detected game's picture + launcher, read from this computer by main
    // (electron/game-art.ts). Checked again here at the bridge: only a small PNG
    // data URL, a known launcher word and a plain Steam app number get through.
    getCurrentGameArt: async (): Promise<{ name: string; icon: string | null; store: string | null; appId: number | null } | null> => {
        const raw: unknown = await ipcRenderer.invoke('game:get-current-art');
        if (!raw || typeof raw !== 'object') return null;
        const r = raw as Record<string, unknown>;
        if (typeof r.name !== 'string' || r.name.length === 0 || r.name.length > 200) return null;
        const stores = ['steam', 'epic', 'riot', 'battlenet', 'xbox', 'ea', 'ubisoft', 'gog'];
        return {
            name: r.name,
            icon: typeof r.icon === 'string' && r.icon.length <= 100_000 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(r.icon) ? r.icon : null,
            store: typeof r.store === 'string' && stores.includes(r.store) ? r.store : null,
            appId: typeof r.appId === 'number' && Number.isInteger(r.appId) && r.appId > 0 && r.appId <= 0x7fffffff ? r.appId : null,
        };
    },

    // "Listening to ..." — what music this machine is playing, from the OS
    // media session (electron/media-session.ts). Asked only while the user has
    // switched sharing on; `mediaStop` ends the Windows helper at once.
    getNowPlaying: (opts: { includeBrowser: boolean; includeWatching?: boolean }): Promise<unknown> =>
        ipcRenderer.invoke('media:now-playing', { includeBrowser: opts?.includeBrowser === true, includeWatching: opts?.includeWatching === true }),
    mediaStop: () => ipcRenderer.send('media:stop'),
    // Before opting in, the renderer gets this and nothing else: is a music app
    // playing, yes or no (electron/music-detect.ts). No track, no app name.
    isMusicPlaying: (): Promise<boolean> => ipcRenderer.invoke('media:music-playing').then((v: unknown) => v === true),
    // Sharing on (opts) / off (null): the main process polls on its own schedule
    // (electron/media-watch.ts), in the background and the tray too, and pushes
    // each read that matters to `onNowPlayingChanged`.
    watchNowPlaying: (opts: { includeBrowser: boolean; includeWatching?: boolean } | null) =>
        ipcRenderer.send('media:watch', opts ? { includeBrowser: opts.includeBrowser === true, includeWatching: opts.includeWatching === true } : null),
    onNowPlayingChanged: (cb: (read: unknown) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, read: unknown) => cb(read);
        ipcRenderer.on('media:now-playing-changed', listener);
        return () => ipcRenderer.removeListener('media:now-playing-changed', listener);
    },

    // Game settings — custom games, ignored processes, and running process list
    getRunningProcesses: (): Promise<string[]> => ipcRenderer.invoke('game:get-processes'),
    setCustomGames: (games: { processName: string; displayName: string }[]) =>
        ipcRenderer.send('game:set-custom-games', games),
    setIgnoredProcesses: (ignored: string[]) =>
        ipcRenderer.send('game:set-ignored', ignored),
    /** Settings → Game activity. Off stops the background process scan in
     *  main entirely; getCurrentGame() still answers on demand. */
    setGameDetectionEnabled: (enabled: boolean) =>
        ipcRenderer.send('game:set-enabled', enabled === true),

    // ── Sender Keys — channel message crypto ─────────────────────────────────
    // All crypto runs in the main process where Node.js's crypto module is
    // available. Channel keys are stored in SecureStore (DPAPI / Keychain).

    /** Encrypt a JSON content string for the current epoch of a text channel. */
    // `sender` (this device's own ids) is bound into the ciphertext (G4).
    encryptChannelMessage: (contentJson: string, channelId: string, sender?: { user_id?: string | null; device_id?: string | null }): Promise<{
        epoch: number;
        nonce_b64: string;
        ciphertext_b64: string;
        signature_b64: string;
    }> => ipcRenderer.invoke('channel:encrypt-message', contentJson, channelId, sender),

    /** Decrypt a channel message; verifies the sender Ed25519 signature first. */
    decryptChannelMessage: (params: {
        channel_id: string;
        epoch: number;
        nonce_b64: string;
        ciphertext_b64: string;
        signature_b64: string;
        sender_identity_pub_b64: string;
        // G4: the server row's own labels, checked against the bound context
        // and (message_id) fed to the replay ledger.
        message_id?: string | null;
        sender_user_id?: string | null;
        sender_device_id?: string | null;
        /** Server row created_at — the unbound-message cutoff reads it. */
        created_at?: string | null;
    }): Promise<string> => ipcRenderer.invoke('channel:decrypt-message', params),

    /** A page of channel rows in one round trip (at most 64, oldest first). One slot per row, in order. */
    decryptChannelMessages: (rows: Array<{
        channel_id: string;
        epoch: number;
        nonce_b64: string;
        ciphertext_b64: string;
        signature_b64: string;
        sender_identity_pub_b64: string;
        message_id?: string | null;
        sender_user_id?: string | null;
        sender_device_id?: string | null;
        created_at?: string | null;
    }>): Promise<Array<{ ok: true; value: string } | { ok: false; error: string }>> => ipcRenderer.invoke('channel:decrypt-messages', rows),

    /**
     * Store a channel key received via a `channel_key` per-recipient envelope.
     * Call this when the renderer decrypts a `channel_key` ClientContent.
     * `replaceIfFingerprintB64` is set only during split-brain repair: pass
     * the server-arbitrated winning fingerprint to allow replacing a locally
     * conflicting key for the same epoch. Returns which of 'stored' |
     * 'duplicate' | 'conflict' happened so the caller can react.
     */
    setChannelKey: (channelId: string, epoch: number, keyB64: string, rotatesAt: string, replaceIfFingerprintB64?: string): Promise<'stored' | 'duplicate' | 'conflict'> =>
        ipcRenderer.invoke('channel:set-key', channelId, epoch, keyB64, rotatesAt, replaceIfFingerprintB64),

    /** Returns the highest epoch we have a key for, or null if no key yet. */
    getLatestChannelEpoch: (channelId: string): Promise<number | null> =>
        ipcRenderer.invoke('channel:get-latest-epoch', channelId),

    /** Own-device transfer: every channel key this device holds (stored form), and install a received set (only epochs we lack). */
    exportAllChannelKeys: (): Promise<Record<string, Record<string, { keyHex: string; rotatesAt: string }>>> =>
        ipcRenderer.invoke('channel:export-all-keys'),
    installTransferredChannelKeys: (channels: Record<string, Record<string, { keyHex: string; rotatesAt: string }>>): Promise<{ installed: number; channels: string[] }> =>
        ipcRenderer.invoke('channel:install-transferred-keys', channels),

    /** ISO `rotatesAt` of the highest epoch held, or null — periodic rotation. */
    getLatestChannelEpochRotatesAt: (channelId: string): Promise<string | null> =>
        ipcRenderer.invoke('channel:get-latest-rotates-at', channelId),

    /** All epoch numbers we hold for this channel (ascending; [] if none).
     *  Used to back-fill FULL history to keyless members, not just latest. */
    listChannelEpochs: (channelId: string): Promise<number[]> =>
        ipcRenderer.invoke('channel:list-epochs', channelId),

    /** RC-10 / Phase 6: tell the main process which epochs a pin references
     *  for this channel, so pruneOldKeys never drops the only local copy of
     *  a key a pinned message needs. Wholesale-replaces the set each call. */
    setProtectedEpochs: (channelId: string, epochs: number[]): Promise<void> =>
        ipcRenderer.invoke('channel:set-protected-epochs', channelId, epochs),

    /**
     * Retrieve a stored channel key as a base64 string (for distribution to
     * a newly joined member). Returns null if the key is not in local storage.
     */
    getChannelKey: (channelId: string, epoch: number): Promise<string | null> =>
        ipcRenderer.invoke('channel:get-key', channelId, epoch),

    /** Key fast paths (electron/key-links.ts): locked bytes in and out, keys stay in main. */
    makeHistoryLink: (channelId: string, olderEpoch: number): Promise<string | null> =>
        ipcRenderer.invoke('keylinks:make-history-link', channelId, olderEpoch),
    openHistoryLink: (channelId: string, olderEpoch: number, linkB64: string, olderFingerprintB64: string, rotatesAtIso?: string): Promise<'stored' | 'duplicate' | 'conflict' | 'failed'> =>
        ipcRenderer.invoke('keylinks:open-history-link', channelId, olderEpoch, linkB64, olderFingerprintB64, rotatesAtIso),
    makeInviteCopy: (secret: string, code: string, channelId: string, epoch: number): Promise<string | null> =>
        ipcRenderer.invoke('keylinks:make-invite-copy', secret, code, channelId, epoch),
    openInviteCopy: (secret: string, code: string, channelId: string, epoch: number, copyB64: string, fingerprintB64: string, rotatesAtIso?: string): Promise<'stored' | 'duplicate' | 'conflict' | 'failed'> =>
        ipcRenderer.invoke('keylinks:open-invite-copy', secret, code, channelId, epoch, copyB64, fingerprintB64, rotatesAtIso),

    /** Server key (electron/server-key.ts): keys derived from the anchor channel key stay in main. */
    serverKeyMint: (serverId: string, channelId: string, anchorChannelId: string, anchorEpoch: number, atEpoch?: number): Promise<{ epoch: number; keyB64: string; rotatesAt: string } | null> =>
        ipcRenderer.invoke('serverkey:mint', serverId, channelId, anchorChannelId, anchorEpoch, atEpoch),
    serverKeyDeriveInstall: (serverId: string, channelId: string, epoch: number, anchorChannelId: string, anchorEpoch: number, fingerprintB64: string, rotatesAtIso?: string): Promise<'stored' | 'duplicate' | 'conflict' | 'failed'> =>
        ipcRenderer.invoke('serverkey:derive-install', serverId, channelId, epoch, anchorChannelId, anchorEpoch, fingerprintB64, rotatesAtIso),
    takeDeepLinkInviteSecret: (code: string): Promise<string | null> => ipcRenderer.invoke('serverkey:take-deeplink-invite-secret', code),
    newInviteSecret: (): Promise<string> => ipcRenderer.invoke('serverkey:new-invite-secret'),
    makeInviteAnchor: (secret: string, code: string, serverId: string, anchorChannelId: string, anchorEpoch: number): Promise<string | null> =>
        ipcRenderer.invoke('serverkey:make-invite-anchor', secret, code, serverId, anchorChannelId, anchorEpoch),
    openInviteAnchor: (code: string, serverId: string, anchorChannelId: string, anchorEpoch: number, lockedB64: string): Promise<string | null> =>
        ipcRenderer.invoke('serverkey:open-invite-anchor', code, serverId, anchorChannelId, anchorEpoch, lockedB64),

    /**
     * SHA-256 fingerprint (base64) of the key held for this epoch, or null.
     * Compared against the server's arbitrated fingerprint to detect a
     * split-brain divergence (two devices minted different keys for the
     * same epoch).
     */
    getChannelKeyFingerprint: (channelId: string, epoch: number): Promise<string | null> =>
        ipcRenderer.invoke('channel:get-fingerprint', channelId, epoch),

    /** epoch → fingerprint for every epoch this device holds. */
    listChannelEpochFingerprints: (channelId: string): Promise<Record<number, string>> =>
        ipcRenderer.invoke('channel:list-fingerprints', channelId),

    /**
     * Bot protocol v1 (apps, task T9). All secrets stay in main: identity and prekey secrets, reply keys, app root
     * pins, channel keys. Every call but setEnabled/isEnabled refuses until apps are turned on (server
     * BOTS_ENABLED). Errors carry `[BOTP:<code>]`. Types: AppsBridge in src/env.d.ts.
     */
    apps: {
        setEnabled: (on: boolean): Promise<boolean> => ipcRenderer.invoke('apps:set-enabled', on),
        isEnabled: (): Promise<boolean> => ipcRenderer.invoke('apps:is-enabled'),
        pinRoot: (appId: string, rootPubB64: string) => ipcRenderer.invoke('apps:pin-root', appId, rootPubB64),
        acceptRootChange: (appId: string, rootPubB64: string) => ipcRenderer.invoke('apps:accept-root-change', appId, rootPubB64),
        certifiedDeviceKeys: (appId: string, devices: unknown[]) => ipcRenderer.invoke('apps:certified-device-keys', appId, devices),
        noteAppDevices: (deviceIds: string[]) => ipcRenderer.invoke('apps:note-app-devices', deviceIds),
        sealInvocation: (req: unknown) => ipcRenderer.invoke('apps:seal-invocation', req),
        bindInteraction: (pendingId: string, interactionId: string) => ipcRenderer.invoke('apps:bind-interaction', pendingId, interactionId),
        discardPending: (pendingId: string) => ipcRenderer.invoke('apps:discard-pending', pendingId),
        openSelfFanout: (req: unknown) => ipcRenderer.invoke('apps:open-self-fanout', req),
        openReply: (req: unknown) => ipcRenderer.invoke('apps:open-reply', req),
        makeInboxKey: (channelId: string, scope: 'server' | 'channel', epoch: number) => ipcRenderer.invoke('apps:make-inbox-key', channelId, scope, epoch),
        verifyInboxKey: (published: unknown) => ipcRenderer.invoke('apps:verify-inbox-key', published),
        openPost: (req: unknown) => ipcRenderer.invoke('apps:open-post', req),
        rootFingerprint: (rootPubB64: string) => ipcRenderer.invoke('apps:root-fingerprint', rootPubB64),
        createSealedWebhookKey: () => ipcRenderer.invoke('apps:create-sealed-webhook-key'),
        stripKeyFragments: (value: unknown) => ipcRenderer.invoke('apps:strip-key-fragments', value),
        /** Speak-only voice bots (spec 20): main derives the bot's send key from its own channel key and seals it. No key crosses. */
        sealVoiceKey: (req: unknown) => ipcRenderer.invoke('apps:seal-voice-key', req),
    },

    /**
     * Discard a locally held epoch key — used by split-brain repair when this
     * device lost the server-side arbitration race for that epoch.
     */
    discardChannelKey: (channelId: string, epoch: number): Promise<void> =>
        ipcRenderer.invoke('channel:discard-key', channelId, epoch),

    /**
     * Discard an epoch key only if it still has this fingerprint, atomically in
     * main (a rotation loser removing its own mint, never a winner's key that
     * was installed over it meanwhile). Resolves true when something was removed.
     */
    discardChannelKeyIfFingerprint: (channelId: string, epoch: number, fingerprintB64: string): Promise<boolean> =>
        ipcRenderer.invoke('channel:discard-key-if-fingerprint', channelId, epoch, fingerprintB64),

    /**
     * Generate a new channel key epoch (for the rotation actor — typically the
     * admin/owner, the create-time minter, or fallback recovery rotation).
     * Returns the new key so it can be distributed to members via
     * per-recipient envelopes before the old epoch is retired.
     * @param atEpoch Explicit target epoch — used only by fallback recovery
     *   rotation to mint at a specific server-known epoch number.
     */
    rotateChannelKey: (channelId: string, atEpoch?: number): Promise<{
        epoch: number;
        keyB64: string;
        rotatesAt: string;
    }> => ipcRenderer.invoke('channel:rotate-key', channelId, atEpoch),

    // Auto-updater — full lifecycle (idle/available/downloading/retrying/
    // failed/ready, plus Linux-only manual). See electron/updater-state.ts:
    // updates complete in the app, with automatic retries and an in-app
    // Retry; only a Linux AppImage that cannot replace itself is ever offered
    // a download link. onUpdateState fires on every transition;
    // getUpdateState covers a renderer that mounted after an earlier
    // transition already happened (same cold-start problem deep links solve
    // below).
    /** The OS woke from sleep (or the screen unlocked). The renderer uses this
     *  to rebuild its WebSocket and re-hydrate, rather than waiting for the
     *  heartbeat-ack timeout to work out that the socket died during suspend. */
    onAppResumed: (cb: () => void): (() => void) => {
        const listener = () => cb();
        ipcRenderer.on('app:resumed', listener);
        return () => ipcRenderer.removeListener('app:resumed', listener);
    },
    /** ONE event per wake episode (see electron/power-events.ts), sent
     *  RESUME_NOTIFY_DELAY_MS after the OS signal so it is not stacked on the
     *  OS's own resume burst. `resume` then `unlock-screen` within a minute is
     *  a single event (reason 'resume+unlock'). Durations only, no ids. */
    onPowerResumed: (cb: (p: {
        reason: 'resume' | 'unlock' | 'resume+unlock' | 'clock-jump';
        asleepMs: number | null;
        lockedMs: number | null;
        at: number;
    }) => void): (() => void) => {
        const listener = (_e: unknown, p: Parameters<typeof cb>[0]) => cb(p);
        ipcRenderer.on('power:resumed', listener);
        return () => ipcRenderer.removeListener('power:resumed', listener);
    },
    /** The main window came back from minimized or hidden (tray), once per
     *  restore (the restore/show/focus burst is coalesced). */
    onWindowRestored: (cb: (p: { from: 'minimized' | 'hidden'; hiddenMs: number | null; at: number }) => void): (() => void) => {
        const listener = (_e: unknown, p: Parameters<typeof cb>[0]) => cb(p);
        ipcRenderer.on('window:restored', listener);
        return () => ipcRenderer.removeListener('window:restored', listener);
    },
    onUpdateState: (cb: (state: UpdateState) => void): (() => void) => {
        const listener = (_e: unknown, state: UpdateState) => cb(state);
        ipcRenderer.on('update:state', listener);
        return () => ipcRenderer.removeListener('update:state', listener);
    },
    getUpdateState: (): Promise<UpdateState> => ipcRenderer.invoke('updater:get-state'),
    quitAndInstall: (): Promise<void> => ipcRenderer.invoke('updater:quit-and-install'),
    /** Force an update check now — the "Check for updates" control in
     *  Settings → Advanced. Resolves true when a real check was dispatched,
     *  false in a build with no updater to ask (dev server / smoke test).
     *  Rejects if the check itself fails, so the caller can show an error
     *  rather than a misleading "you're up to date". The RESULT of the check
     *  arrives on the existing `update:state` stream above, not here —
     *  checkForUpdates() resolves either way and can't tell them apart. */
    checkForUpdatesNow: (): Promise<boolean> => ipcRenderer.invoke('updater:check-now'),
    /** In-app Retry after a failed update attempt: clears the pending
     *  download and starts a fresh one. False in a build with no updater. */
    retryUpdate: (): Promise<boolean> => ipcRenderer.invoke('updater:retry'),
    /** Windows only: tell main whether this install is in the Electron → Cipherline Next move
     *  cohort (decided by the page from the server's client-status; src/utils/nextMoveCohort.ts).
     *  Main picks `<channel>-move.yml` vs `<channel>-next.yml` from it. No-op elsewhere. */
    setNextMoveCohort: (inCohort: boolean): Promise<boolean> => ipcRenderer.invoke('updater:set-next-move-cohort', inCohort === true),
    // For the Linux-only 'manual' phase's download link, reuse the
    // openExternal exposed above (net:fetch-binary section) rather than adding
    // a second path to the same https-only shell:open-external gate (L2).
    // Channel selection — read/persist which update stream this client
    // follows. 'latest' is what real users get; 'staging' is opt-in pre-
    // release builds. See Settings → Advanced for the UI.
    getUpdateChannel: (): Promise<'latest' | 'staging'> =>
        ipcRenderer.invoke('updater:get-channel'),
    setUpdateChannel: (channel: 'latest' | 'staging'): Promise<'latest' | 'staging'> =>
        ipcRenderer.invoke('updater:set-channel', channel),
    // Staging lock — main owns the state and verifies the password (see
    // electron/staging-lock.ts). setUpdateChannel('staging') rejects with an
    // error whose message contains STAGING_LOCKED while this device is locked.
    getStagingLockStatus: (): Promise<StagingLockStatus> =>
        ipcRenderer.invoke('staging-lock:status'),
    unlockStaging: (password: string): Promise<StagingUnlockResult> =>
        ipcRenderer.invoke('staging-lock:unlock', password),
    relockStaging: (): Promise<StagingLockStatus> =>
        ipcRenderer.invoke('staging-lock:relock'),

    // ── Deep-link invite handling ─────────────────────────────────────────────
    // Called by App.tsx on mount. Returns an unsubscribe function.
    // When the user opens a cipherline://invite/<CODE> URL (via the web landing
    // page or a shared link), main sends 'deep-link:invite' with the code.
    onDeepLinkInvite: (cb: (code: string) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, code: string) => cb(code);
        ipcRenderer.on('deep-link:invite', listener);
        return () => ipcRenderer.removeListener('deep-link:invite', listener);
    },

    // Pull-based companion to onDeepLinkInvite.  Handles the cold-start race:
    // if the protocol URL arrived before React mounted and registered the push
    // listener, the code is stored in main-process state so the renderer can
    // fetch it synchronously on startup.  Clears the stored code on first read.
    getPendingDeepLinkCode: (): Promise<string | null> =>
        ipcRenderer.invoke('deep-link:get-pending'),

    // ── Referral deep-link (cipherline://ref/CODE) ───────────────────────────
    // Mirrors the invite-code pattern above but for referral codes, which
    // pre-fill the register form's referral code field.
    onDeepLinkRef: (cb: (code: string) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, code: string) => cb(code);
        ipcRenderer.on('deep-link:ref', listener);
        return () => ipcRenderer.removeListener('deep-link:ref', listener);
    },
    getPendingDeepLinkRef: (): Promise<string | null> =>
        ipcRenderer.invoke('deep-link:get-pending-ref'),

    // ── Theme deep-link (cipherline://theme#clth1.…) ─────────────────────────
    // The website /theme page's "Open in Cipherline". Main checks the shape
    // only; the renderer decodes and previews, and saves nothing on its own.
    onDeepLinkTheme: (cb: (code: string) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, code: string) => cb(code);
        ipcRenderer.on('deep-link:theme', listener);
        return () => ipcRenderer.removeListener('deep-link:theme', listener);
    },
    getPendingDeepLinkTheme: (): Promise<string | null> =>
        ipcRenderer.invoke('deep-link:get-pending-theme'),

    // ── Discover deep-link (cipherline://discover/<name>) ────────────────────
    // The website /s/<name> page's "Open in Cipherline". Main checks the shape; the renderer opens the preview.
    onDeepLinkDiscover: (cb: (slug: string) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, slug: string) => cb(slug);
        ipcRenderer.on('deep-link:discover', listener);
        return () => ipcRenderer.removeListener('deep-link:discover', listener);
    },
    getPendingDeepLinkDiscover: (): Promise<string | null> =>
        ipcRenderer.invoke('deep-link:get-pending-discover'),

    // ── Install hand-off (first launch only) ─────────────────────────────────
    // Resolves to `{ kind: 'ref' | 'invite', code }` when the clipboard holds
    // exactly one of our own landing-page links, else null. Never returns raw
    // clipboard text. The renderer calls it at most once per install and asks
    // the person before using the result (src/utils/signupAttribution.ts).
    peekAttributionClipboard: (): Promise<{ kind: 'ref' | 'invite'; code: string } | null> =>
        ipcRenderer.invoke('attribution:peek-clipboard'),

    // ── File path resolution (Electron 32+) ──────────────────────────────────
    // File.path was removed from the renderer in Electron 32 for security.
    // webUtils.getPathForFile() is the official replacement; it runs in the
    // preload (Node context) and returns '' for in-memory / clipboard files.
    getPathForFile: (file: File): string => {
        // Check the pre-populated cache first (populated by the capture-phase
        // event listeners above, while the File was still a native OS handle).
        const cached = _filePathCache.get(`${file.name}|${file.size}|${file.lastModified}`);
        if (cached) return cached;
        // Direct call as fallback — works if the File was NOT transferred via
        // contextBridge (e.g. called from a preload-side helper in future).
        try {
            const p = webUtils.getPathForFile(file);
            if (p) _registerResolvedPath(p);
            return p;
        } catch { return ''; }
    },

    // ── Large-file streaming upload ───────────────────────────────────────────
    // For files > 200 MB the renderer cannot safely load the full plaintext +
    // ciphertext into the V8 heap (NotReadableError at ~2 GB+). These APIs
    // route encryption and upload through the main process instead.

    /** Stream-encrypt a file from disk to a temp path using Node.js crypto.
     *  Produces the same [IV ‖ ciphertext ‖ auth-tag] format as encryptBlob.
     *  Caller must delete the temp file when done (via deleteFile). */
    encryptFileToTemp: (filePath: string): Promise<{
        tempPath: string;
        keyB64: string;
        ivB64: string;
        encryptedSize: number;
    }> => ipcRenderer.invoke('fs:encrypt-to-temp', filePath),

    /** Stream a local file to a presigned PUT URL from the main process.
     *  Subscribe to onUploadProgress for progress events before calling. */
    streamUpload: (params: {
        url: string;
        filePath: string;
        contentType: string;
        size: number;
    }): Promise<void> => ipcRenderer.invoke('net:stream-upload', params),

    /** Subscribe to upload-progress events fired by streamUpload.
     *  Returns an unsubscribe function — call it when the upload completes. */
    onUploadProgress: (cb: (progress: { uploaded: number; total: number }) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, progress: { uploaded: number; total: number }) => cb(progress);
        ipcRenderer.on('net:upload-progress', listener);
        return () => ipcRenderer.removeListener('net:upload-progress', listener);
    },

    /** Subscribe to encryption-progress events fired by encryptFileToTemp.
     *  Returns an unsubscribe function — call it after encryptFileToTemp resolves. */
    onEncryptProgress: (cb: (progress: { encrypted: number; total: number }) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, progress: { encrypted: number; total: number }) => cb(progress);
        ipcRenderer.on('net:encrypt-progress', listener);
        return () => ipcRenderer.removeListener('net:encrypt-progress', listener);
    },

    // ── Chunk-based streaming encryption ─────────────────────────────────────
    // The renderer reads the File in 16 MB slices (File.slice().arrayBuffer()) and
    // streams each chunk here for AES-256-GCM encryption in the main process.
    // Replaces getPathForFile + encryptFileToTemp — no file-path dependency,
    // works for any file size without risking V8 heap exhaustion.

    /** Open a new encryption session. Returns a sessionId to pass to subsequent calls. */
    chunkEncryptBegin: (): Promise<{ sessionId: string }> =>
        ipcRenderer.invoke('crypto:chunk-encrypt-begin'),

    /** Encrypt and write the next chunk. Call repeatedly for each 16 MB slice. */
    chunkEncryptWrite: (sessionId: string, chunk: Uint8Array): Promise<void> =>
        ipcRenderer.invoke('crypto:chunk-encrypt-write', sessionId, chunk),

    /** Finalise the cipher, flush the temp file, and return key material + path. */
    chunkEncryptEnd: (sessionId: string): Promise<{
        tempPath: string; keyB64: string; ivB64: string; encryptedSize: number;
    }> => ipcRenderer.invoke('crypto:chunk-encrypt-end', sessionId),

    /** Abort and clean up a session after an error. Safe to call even if end was called. */
    chunkEncryptAbort: (sessionId: string): Promise<void> =>
        ipcRenderer.invoke('crypto:chunk-encrypt-abort', sessionId),

    // ── System behavior settings ──────────────────────────────────────────────
    // These are persisted on the main-process side (OS login items / secureStore).
    // The renderer reads on mount and writes on toggle — no server involvement.
    // "Start at login" (all platforms; the name predates mac/Linux support).
    getStartWithWindows: (): Promise<boolean> => ipcRenderer.invoke('app:get-start-with-windows'),
    /** supported=false in dev builds; needsApproval = macOS "allow in Login Items". */
    getLoginItemState: (): Promise<{ supported: boolean; enabled: boolean; needsApproval: boolean }> =>
        ipcRenderer.invoke('app:get-login-item-state'),
    /** Resolves with the state re-read from the OS after the write. */
    setStartWithWindows: (enabled: boolean): Promise<{ supported: boolean; enabled: boolean; needsApproval: boolean }> =>
        ipcRenderer.invoke('app:set-start-with-windows', enabled),
    // Interface size (Settings → Accessibility; electron/ui-scale.ts). The
    // whole scale contract: get, set(step), and a change event (Ctrl/Cmd +
    // = / - / 0, or a display that holds a different maximum). The event
    // payload is re-shaped here so the page only ever sees four plain fields.
    getUiScale: (): Promise<unknown> => ipcRenderer.invoke('ui-scale:get'),
    setUiScale: (percent: number): Promise<unknown> => ipcRenderer.invoke('ui-scale:set', percent),
    onUiScaleChanged: (cb: (state: { percent: number; effective: number; max: number; source: string }) => void): (() => void) => {
        const wrapped = (_e: unknown, raw: unknown) => {
            if (!raw || typeof raw !== 'object') return;
            const r = raw as Record<string, unknown>;
            const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 100);
            cb({ percent: num(r.percent), effective: num(r.effective), max: num(r.max), source: typeof r.source === 'string' ? r.source : 'set' });
        };
        ipcRenderer.on('ui-scale:changed', wrapped);
        return () => { ipcRenderer.removeListener('ui-scale:changed', wrapped); };
    },
    getStartMinimized: (): Promise<boolean> => ipcRenderer.invoke('app:get-start-minimized'),
    setStartMinimized: (enabled: boolean): Promise<void> => ipcRenderer.invoke('app:set-start-minimized', enabled),
    // Theme (electron/theme-boot.ts host contract): the device's theme id.
    getTheme: (): Promise<{ id: string; pref: string }> => ipcRenderer.invoke('theme:get'),
    setTheme: (pref: string): Promise<{ id: string; pref: string }> => ipcRenderer.invoke('theme:set', pref),
    // Custom themes (electron/theme-custom-boot.ts): the device copy of the active one.
    bootCustomTheme,
    setCustomTheme: (payload: unknown): Promise<unknown> => ipcRenderer.invoke('theme:set-custom', payload),
    // Live theme preview (src/theme/engine.ts startThemePreview): main paints the
    // window from the payload and STORES NOTHING; -end repaints the stored theme.
    previewTheme: (payload: unknown): Promise<unknown> => ipcRenderer.invoke('theme:preview', payload),
    endThemePreview: (): Promise<unknown> => ipcRenderer.invoke('theme:preview-end'),
    // Night dive (src/hooks/useNightDive.ts): the caption buttons follow the
    // darkened title bar (electron/night-dive-chrome.ts). A boolean only.
    setNightDive: (active: boolean): void => {
        if (typeof active === 'boolean') ipcRenderer.send('window:night-dive', active);
    },
    onThemeChanged: (cb: (state: { id: string; pref: string; custom?: unknown }) => void): (() => void) => {
        const wrapped = (_e: unknown, state: { id?: unknown; pref?: unknown; custom?: unknown } | null) => {
            const custom = state?.pref === 'custom' && state.custom && typeof state.custom === 'object' ? JSON.parse(JSON.stringify(state.custom)) : undefined;
            cb({ id: String(state?.id ?? 'dark'), pref: String(state?.pref ?? state?.id ?? 'dark'), ...(custom ? { custom } : {}) });
        };
        ipcRenderer.on('theme:changed', wrapped);
        return () => { ipcRenderer.removeListener('theme:changed', wrapped); };
    },
    getMinimizeToTray: (): Promise<boolean> => ipcRenderer.invoke('app:get-minimize-to-tray'),
    setMinimizeToTray: (enabled: boolean): Promise<void> => ipcRenderer.invoke('app:set-minimize-to-tray', enabled),

    // Read plain-text clipboard content via the main process.
    // navigator.clipboard.readText() in the renderer requires a user-gesture
    // permission that isn't reliable in Electron (fails silently on window
    // focus events). The main-process clipboard module has no such restriction.
    readClipboard: (): Promise<string> => ipcRenderer.invoke('clipboard:read'),
    writeClipboard: (text: string): Promise<void> => ipcRenderer.invoke('clipboard:write', text),
    // Put a PNG on the OS clipboard ("Copy image"). Main validates it is a PNG
    // of sane size/dimensions before decoding; anything else is rejected.
    clipboardWriteImage: (png: Uint8Array): Promise<void> => ipcRenderer.invoke('clipboard:write-image', png),
    // Sign an official-build attestation token (null in dev/forks without a secret).
    attestSign: (): Promise<string | null> => ipcRenderer.invoke('attest:sign'),
    // Solve a registration proof-of-work challenge (null if disabled/no solution).
    solvePow: (challenge: string, difficulty: number): Promise<string | null> =>
        ipcRenderer.invoke('pow:solve', challenge, difficulty),
    // Prove possession of this device's Signal identity key for registration.
    getDeviceRegisterProof: (userId: string, proofTs: number): Promise<{ identityPub: string; sig: string } | null> =>
        ipcRenderer.invoke('crypto:device-register-proof', userId, proofTs),

    // ── Device approval (DEVICE_APPROVAL_REQUIRED) — see electron/device-approval-keys.ts.
    // Only public keys and signatures cross this bridge outward; the typed
    // recovery key crosses inward once and is never stored.
    getIdentityPub: (): Promise<string | null> => ipcRenderer.invoke('crypto:identity-pub'),
    signDeviceApproval: (
        userId: string, approverDeviceId: string, pendingDeviceId: string,
        pendingIdentityKeyB64: string, decision: 'approve' | 'deny', ts: number,
        display?: { deviceName: string; platform: string },
    ): Promise<{ identityPub: string; sig: string } | null> =>
        ipcRenderer.invoke('crypto:device-approval-sign', userId, approverDeviceId, pendingDeviceId, pendingIdentityKeyB64, decision, ts, display),
    signLinkApproval: (
        userId: string, approverDeviceId: string, linkId: string, newIdentityKeyB64: string | null, ts: number,
    ): Promise<{ identityPub: string; sig: string } | null> =>
        ipcRenderer.invoke('crypto:link-approval-sign', userId, approverDeviceId, linkId, newIdentityKeyB64, ts),
    /** Sign the exact bytes the rules engine's `signingBytes()` produced for a server rule set (moderation Phase 3b).
     *  Main refuses anything without the rule-set domain prefix. Returns the signature + this device's PUBLIC identity key. */
    signRuleSet: (bytesB64: string): Promise<{ identityPub: string; sig: string } | null> =>
        ipcRenderer.invoke('crypto:ruleset-sign', bytesB64),
    getRecoveryCommitment: (userId: string, deviceId: string, ts: number): Promise<{ recoveryPub: string; identityPub: string; sig: string } | null> =>
        ipcRenderer.invoke('crypto:recovery-commitment', userId, deviceId, ts),
    proveRecoveryKey: (
        typedKeyB64: string, userId: string, pendingDeviceId: string, pendingIdentityKeyB64: string, ts: number,
    ): Promise<{ recoveryPub: string; sig: string } | null> =>
        ipcRenderer.invoke('crypto:recovery-proof', typedKeyB64, userId, pendingDeviceId, pendingIdentityKeyB64, ts),

    // ── QR sign-in (link) — see electron/link-grant.ts for the full design.
    // The ephemeral private key never crosses this bridge in either direction;
    // these calls only ever move the PUBLIC key, a fingerprint, and (once
    // opened) the grant itself.
    // Mint the ephemeral keypair. Pass '' to mint before the server-issued
    // link_id is known (see main.ts's 'link:begin' handler for why), then bind
    // it with linkBind once the POST that creates it returns.
    linkBegin: (linkId: string): Promise<{ ekPubB64: string; fingerprint: string }> =>
        ipcRenderer.invoke('link:begin', linkId),
    linkBind: (linkId: string): Promise<void> => ipcRenderer.invoke('link:bind', linkId),
    // Opens the sealed grant for the in-progress session; rejects on ANY
    // failure (bad envelope, wrong key, tampered ciphertext, mismatched link
    // id) with no fallback path.
    linkOpen: (envelopeB64: string, linkId: string): Promise<LinkGrantPayload> =>
        ipcRenderer.invoke('link:open', envelopeB64, linkId),
    linkEnd: (): Promise<void> => ipcRenderer.invoke('link:end'),
    // The mirror role: THIS desktop is the signed-in device approving a phone
    // that scanned its invite QR. Seals the (token-free, v2) grant to the
    // phone's ephemeral public key. No key material of ours is involved — the
    // seal mints and discards its own one-shot X25519 pair in main.
    linkSeal: (payload: LinkGrantPayload, ekPubB64: string, linkId: string): Promise<string> =>
        ipcRenderer.invoke('link:seal', payload, ekPubB64, linkId),

    // ── Local history transfer between this account's own devices ("near" own-device role) ───────────────────
    // Backed by the near-helper child process (apps/desktop-host/near-helper) through ipcMain (electron/near-bridge.ts,
    // which validates every argument again). ONLY the own-device transfer members exist here: the proximity sign-in
    // members (nearShowStart, nearInviteStart, nearApproverStart, the biometric probes) are deliberately absent, so a page
    // that calls them finds no function. Same member names, types and events as src/types/near.ts. Where main has no
    // helper (a build without it) `nearProbe` answers "not available" and the page keeps today's behaviour.
    nearProbe: (): Promise<unknown> => ipcRenderer.invoke('near:nearProbe').catch(() => ({ available: false, bluetooth: 'unsupported', lan: false, biometric: 'unavailable', gate: 'native_confirm' })),
    nearGetState: (): Promise<unknown> => ipcRenderer.invoke('near:nearGetState').catch(() => ({ seq: 0, role: null, state: 'idle' })),
    onNearState: (cb: (s: unknown) => void): (() => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, s: unknown) => cb(s);
        ipcRenderer.on('near:state', wrapped);
        return () => ipcRenderer.removeListener('near:state', wrapped);
    },
    nearApprove: (): Promise<unknown> => ipcRenderer.invoke('near:nearApprove'),
    nearRefuse: (): Promise<void> => ipcRenderer.invoke('near:nearRefuse').then(() => undefined, () => undefined),
    nearCancel: (): Promise<void> => ipcRenderer.invoke('near:nearCancel').then(() => undefined, () => undefined),
    nearTransferSend: (opts: unknown): Promise<void> => ipcRenderer.invoke('near:nearTransferSend', opts),
    nearTransferReceive: (): Promise<void> => ipcRenderer.invoke('near:nearTransferReceive'),
    nearTransferResult: (): Promise<unknown> => ipcRenderer.invoke('near:nearTransferResult').catch(() => null),
    nearTransferDiscard: (): Promise<void> => ipcRenderer.invoke('near:nearTransferDiscard').then(() => undefined, () => undefined),
    nearTransferPause: (): Promise<void> => ipcRenderer.invoke('near:nearTransferPause'),
    nearTransferResume: (): Promise<void> => ipcRenderer.invoke('near:nearTransferResume'),
    nearTransferRequest: (opts: unknown): Promise<unknown> => ipcRenderer.invoke('near:nearTransferRequest', opts),
    nearOwnDeliver: (a: unknown): Promise<unknown> => ipcRenderer.invoke('near:nearOwnDeliver', a).catch(() => 'ignored'),
    onNearOwnOut: (cb: (m: { to: string; content: Record<string, unknown> }) => void): (() => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, m: { to: string; content: Record<string, unknown> }) => cb(m);
        ipcRenderer.on('near:own-out', wrapped);
        return () => ipcRenderer.removeListener('near:own-out', wrapped);
    },
    nearTransferKey: (): Promise<unknown> => ipcRenderer.invoke('near:nearTransferKey'),
    nearTransferKeepPartial: (): Promise<unknown> => ipcRenderer.invoke('near:nearTransferKeepPartial'),
    nearTrace: (fields: Record<string, number | string>): Promise<void> => ipcRenderer.invoke('near:trace', fields),
    // The holder's approval gate on a computer without a fingerprint / face sign-in (Linux, Windows, a Mac without Touch ID):
    // main asks the page for the account secret, the page hands the typed value back, and MAIN verifies it with the server
    // (the verdict never comes from here).
    onNearGatePrompt: (cb: (p: { ticket: string; method: 'password' | 'totp'; closed?: boolean }) => void): (() => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, p: { ticket: string; method: 'password' | 'totp'; closed?: boolean }) => cb(p);
        ipcRenderer.on('near:gate-prompt', wrapped);
        return () => ipcRenderer.removeListener('near:gate-prompt', wrapped);
    },
    nearGateSubmit: (ticket: string, value: string): Promise<'ok' | 'rejected' | 'rate_limited' | 'unavailable' | 'locked' | 'expired'> =>
        ipcRenderer.invoke('near:gate-submit', ticket, value),
    nearGateCancel: (ticket: string): Promise<void> => ipcRenderer.invoke('near:gate-cancel', ticket).then(() => undefined, () => undefined),

    // Fires when the OS-level BrowserWindow gains focus (user switches back
    // from another app). More reliable than window 'focus' in the renderer.
    onWindowFocus: (cb: () => void): (() => void) => {
        return subscribeNoArgs('window:focus', cb);
    },

    // Continuity (cross-device attention routing) — the immediate,
    // off-cycle "definitely not attentive" signals useRealtime.ts sends a
    // presence:heartbeat{active:false} on. See main.ts's 'blur'/'minimize'
    // BrowserWindow listeners for why these are pushed from main rather than
    // relying solely on the renderer's own window 'blur' DOM event.
    onWindowBlur: (cb: () => void): (() => void) => {
        return subscribeNoArgs('window:blur', cb);
    },
    onWindowMinimize: (cb: () => void): (() => void) => {
        return subscribeNoArgs('window:minimize', cb);
    },
    onWindowHide: (cb: () => void): (() => void) => {
        return subscribeNoArgs('window:hide', cb);
    },
    // Fires from app.on('before-quit') — best-effort last chance to report
    // active:false before the socket dies with the process. See main.ts.
    onBeforeQuit: (cb: () => void): (() => void) => {
        return subscribeNoArgs('app:before-quit', cb);
    },

    // Reliability audit (Phase J): the renderer's main thread has stopped
    // responding to input (frozen UI). This does NOT mean the call/audio is
    // dead — audio worklets run on their own real-time thread — so this is
    // surfaced as an informational banner with an opt-in reload, never an
    // auto-kill.
    onRendererUnresponsive: (cb: () => void): (() => void) => {
        return subscribeNoArgs('main:renderer-unresponsive', cb);
    },
    onRendererResponsive: (cb: () => void): (() => void) => {
        return subscribeNoArgs('main:renderer-responsive', cb);
    },
});

// Native (hardware) screen share, Linux only (or CIPHERLINE_NATIVE_SHARE_ENCODER=1 for the lab). Every call is validated in main
// (electron/native-share-ipc.ts). A MessagePort cannot cross contextBridge, so it is handed to the page with window.postMessage
// (the standard Electron pattern); events are plain data and come through onEvent/onExit. Using it is a renderer decision that is
// off by default (utils/nativeShareSelect.ts).
if (process.platform === 'linux' || process.env.CIPHERLINE_NATIVE_SHARE_ENCODER === '1') {
    contextBridge.exposeInMainWorld('nativeShare', {
        envFlag: process.env.CIPHERLINE_NATIVE_SHARE_ENCODER === '1',
        available: () => ipcRenderer.invoke('native-share:available'),
        start: (args: unknown) => ipcRenderer.invoke('native-share:start', args),
        stop: () => ipcRenderer.invoke('native-share:stop'),
        probe: (args?: unknown) => ipcRenderer.invoke('native-share:probe', args),
        onEvent: (cb: (ev: unknown) => void): (() => void) => {
            const h = (_e: unknown, ev: unknown) => cb(ev);
            ipcRenderer.on('native-share:event', h);
            return () => { ipcRenderer.removeListener('native-share:event', h); };
        },
        onExit: (cb: (x: { code: number; reason: string }) => void): (() => void) => {
            const h = (_e: unknown, x: { code: number; reason: string }) => cb(x);
            ipcRenderer.on('native-share:exit', h);
            return () => { ipcRenderer.removeListener('native-share:exit', h); };
        },
    });
    ipcRenderer.on('native-share:port', (e) => { window.postMessage({ kind: 'cl:native-share-port' }, '*', [...e.ports]); });
    ipcRenderer.on('native-share:exit', (_e, x) => { window.postMessage({ kind: 'cl:native-share-exit', code: x?.code, reason: x?.reason }, '*'); });
}

// Native audio engine ("Strong" noise suppression in a utility process, electron/audio-engine-ipc.ts). The page can only ask three things.
// The MessagePort to the utility process cannot cross contextBridge, so it is handed over with window.postMessage (the standard Electron
// pattern); the page forwards it into its AudioWorklet and nothing else ever touches it.
contextBridge.exposeInMainWorld('audioEngine', {
    available: (): Promise<{ available: boolean; reason?: string }> => ipcRenderer.invoke('audio-engine:available'),
    open: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('audio-engine:open'),
    close: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('audio-engine:close'),
});
ipcRenderer.on('audio-engine:port', (e) => { window.postMessage({ kind: 'cl:audio-engine-port' }, '*', [...e.ports]); });
ipcRenderer.on('audio-engine:exit', (_e, x) => { window.postMessage({ kind: 'cl:audio-engine-exit', reason: typeof x?.reason === 'string' ? x.reason.slice(0, 40) : 'exit' }, '*'); });
