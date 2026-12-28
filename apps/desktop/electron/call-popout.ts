/**
 * The call pop-out window on macOS and Linux (docs/plans/call-popout-2026-12-26.md).
 *
 * The window is an EMPTY page of the app's own renderer (`window.open('about:blank')`): same origin, same process, so the
 * React view in the main window draws straight into it. Keys, tokens, the LiveKit room and every decrypted frame stay in
 * that one process; nothing of a call crosses this file. What this file does: let exactly that window through, take away
 * everything it does not need (no preload, no bridge, no navigation, no windows of its own), place it, and close it when
 * the page it belongs to goes away.
 */
import type { BrowserWindow, BrowserWindowConstructorOptions, Display, IpcMain, WebContents } from 'electron';
import { randomBytes } from 'node:crypto';
import {
    choosePopoutPlace, displayKeys, parsePopoutPlaces, popoutOpenVerdict, rememberPopoutPlace,
    NO_PLACES, POPOUT_MIN, TICKET_PREFIX,
    type OpenRequest, type PopoutPlaces, type Ticket,
} from './call-popout-policy';

export interface PopoutState { open: boolean; alwaysOnTop: boolean; maximized: boolean }

export interface CallPopoutDeps {
    ipcMain: Pick<IpcMain, 'handle' | 'on'>;
    displays: () => Display[];
    displayFor: (r: { x: number; y: number; width: number; height: number }) => Display;
    /** Title bar and background in the theme's colours, the same as the app's own window. */
    chrome: () => Pick<BrowserWindowConstructorOptions, 'frame' | 'titleBarStyle' | 'titleBarOverlay' | 'backgroundColor' | 'icon'>;
    /** Real OS full screen for a page that asks for it (html-fullscreen.ts); true while it is on. */
    fullscreen: (win: BrowserWindow) => { active(): boolean };
    /** The app's interface size applies here too, and nothing else zooms (page-zoom-lock.ts owns both). */
    lockZoom?: (wc: WebContents) => void;
    zoom?: (wc: WebContents) => void;
    read: () => unknown;
    write: (p: PopoutPlaces) => void;
    /** The other windows the page may open (payment-windows.ts). null = not one of those. */
    other?: (r: OpenRequest & { referrer?: { url: string } }) => import('electron').WindowOpenHandlerResponse | null;
    now?: () => number;
    log?: (line: string) => void;
}

export interface CallPopoutHost {
    /** Give it every window the app creates as its main one (also after a crash). */
    attach(main: BrowserWindow): void;
    /** The privacy setting of the main window also covers this one. */
    setContentProtection(on: boolean): void;
    /** The interface size changed. */
    rezoom(): void;
    repaint(): void;
    window(): BrowserWindow | null;
    close(why: string): void;
}

const SAVE_MS = 500;

export function createCallPopout(d: CallPopoutDeps): CallPopoutHost {
    const now = d.now ?? Date.now;
    const log = d.log ?? (() => {});
    let main: BrowserWindow | null = null;
    let win: BrowserWindow | null = null;
    let ticket: Ticket | null = null;
    // On until the renderer has said otherwise, like the main window itself.
    let contentProtection = true;
    let places: PopoutPlaces = NO_PLACES;
    let loaded = false;
    const known = () => { if (!loaded) { loaded = true; try { places = parsePopoutPlaces(d.read()); } catch { places = NO_PLACES; } } return places; };

    const alive = (w: BrowserWindow | null): w is BrowserWindow => !!w && !w.isDestroyed();
    const state = (): PopoutState => ({ open: alive(win), alwaysOnTop: known().alwaysOnTop, maximized: alive(win) && win.isMaximized() });
    const tell = () => { if (alive(main) && !main.webContents.isDestroyed()) main.webContents.send('call-popout:state', state()); };
    /** The bridge guard has checked the origin; this window is only ever the main page's business. */
    const fromMain = (e: { sender: WebContents; senderFrame: Electron.WebFrameMain | null }) =>
        alive(main) && e.sender.id === main.webContents.id && e.senderFrame === main.webContents.mainFrame;

    const layout = () => {
        const all = d.displays();
        const keys = displayKeys(all.map(x => ({ label: x.label ?? '', ...x.bounds })));
        const home = alive(main) ? d.displayFor(main.getBounds()).id : null;
        return all.map((x, i) => ({ key: keys[i], work: x.workArea, app: x.id === home, id: x.id }));
    };

    const save = (w: BrowserWindow, full: { active(): boolean }) => {
        if (w.isDestroyed() || w.isFullScreen() || full.active() || w.isMinimized()) return;
        const b = w.getNormalBounds();
        const id = d.displayFor(b).id;
        const at = layout().find(x => x.id === id);
        if (!at) return;
        places = rememberPopoutPlace(known(), at.key, { x: b.x - at.work.x, y: b.y - at.work.y, width: b.width, height: b.height, maximized: w.isMaximized() });
        try { d.write(places); } catch { /* the window simply opens at its default place next time */ }
    };

    const close = (why: string) => {
        ticket = null;
        if (!alive(win)) return;
        log(`[CallPopout] closed: ${why}`);
        win.destroy();
    };

    const options = (): BrowserWindowConstructorOptions => {
        const all = layout();
        const pick = choosePopoutPlace(known(), all);
        const at = pick && all.find(x => x.key === pick.key);
        const chrome = d.chrome();
        return {
            ...chrome,
            title: 'Cipherline call',
            ...(pick && at ? { x: at.work.x + pick.place.x, y: at.work.y + pick.place.y, width: pick.place.width, height: pick.place.height } : {}),
            minWidth: POPOUT_MIN.width, minHeight: POPOUT_MIN.height,
            // Not a child of the main window: a child minimizes with it and always stays above it.
            show: true, frame: chrome.frame ?? false, autoHideMenuBar: true, fullscreenable: true, resizable: true, movable: true,
            alwaysOnTop: known().alwaysOnTop,
            webPreferences: {
                // Said in full: these win over the opener's own preferences and over anything in the feature string.
                preload: undefined, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false,
                nodeIntegrationInWorker: false, webviewTag: false, webSecurity: true, allowRunningInsecureContent: false,
                navigateOnDragDrop: false, spellcheck: false,
                // Minimized or covered, it reports itself hidden: the tiles then stop asking the server for video.
                backgroundThrottling: true,
            },
        };
    };

    const adopt = (w: BrowserWindow) => {
        win = w;
        const wc = w.webContents;
        wc.setWindowOpenHandler(() => ({ action: 'deny' }));
        const stop = (e: { preventDefault(): void }) => e.preventDefault();
        wc.on('will-navigate', stop);
        wc.on('will-redirect', stop);
        wc.on('will-frame-navigate', stop);
        wc.on('will-attach-webview', stop);
        d.lockZoom?.(wc);
        d.zoom?.(wc);
        try { w.setContentProtection(contentProtection); } catch { /* not on this system */ }
        const full = d.fullscreen(w);
        const pick = choosePopoutPlace(known(), layout());
        if (pick?.place.maximized) w.maximize();
        let t: ReturnType<typeof setTimeout> | null = null;
        const soon = () => { if (t) clearTimeout(t); t = setTimeout(() => { t = null; save(w, full); }, SAVE_MS); };
        w.on('move', soon); w.on('resize', soon);
        w.on('maximize', () => { soon(); tell(); }); w.on('unmaximize', () => { soon(); tell(); });
        w.on('close', () => { if (t) { clearTimeout(t); t = null; } save(w, full); });
        w.on('closed', () => { if (t) clearTimeout(t); if (win === w) win = null; tell(); });
        tell();
    };

    d.ipcMain.handle('call-popout:ticket', (e) => {
        if (!fromMain(e)) return null;
        ticket = { name: TICKET_PREFIX + randomBytes(18).toString('base64url'), at: now() };
        return ticket.name;
    });
    d.ipcMain.handle('call-popout:state', () => state());
    d.ipcMain.on('call-popout:control', (e, what: unknown, on: unknown) => {
        if (!fromMain(e)) return;
        if (what === 'close') return close('asked');
        if (what === 'always-on-top') {
            places = { ...known(), alwaysOnTop: on === true };
            try { d.write(places); } catch { /* only this run */ }
            if (alive(win)) win.setAlwaysOnTop(on === true, 'floating');
            return tell();
        }
        // "Go to Cipherline" and "Show window": one of our own two windows comes to the front, nothing else.
        const w = what === 'show-app' ? main : what === 'show' ? win : null;
        if (!alive(w)) return;
        if (w.isMinimized()) w.restore();
        w.show(); w.focus();
    });

    return {
        attach(m) {
            close('new main window');
            main = m;
            const wc = m.webContents;
            wc.setWindowOpenHandler((r) => {
                const other = d.other?.(r);
                if (other) return other;
                const held = ticket;
                const v = popoutOpenVerdict(r, held, now(), alive(win));
                // One try per ticket, whatever came of it. A stranger's attempt does not use up ours.
                if (v !== 'no_ticket' && v !== 'wrong_name') ticket = null;
                if (v !== 'allow') return { action: 'deny' };
                return { action: 'allow', outlivesOpener: false, overrideBrowserWindowOptions: options() };
            });
            wc.on('did-create-window', (w, details) => {
                if (details && details.url !== 'about:blank') return; // another window's own rules (deps.other)
                // Only an allowed request gets here; a second window would mean the rule above is broken.
                if (alive(win)) { w.destroy(); return; }
                adopt(w);
            });
            // The page that draws into the window is gone or going: so is the window. (A route change is `isSameDocument`.)
            wc.on('did-start-navigation', (e) => { if (e.isMainFrame && !e.isSameDocument) close('the app reloaded'); });
            wc.on('render-process-gone', () => close('the app stopped'));
            m.on('closed', () => { close('the app closed'); if (main === m) main = null; });
        },
        setContentProtection(on) { contentProtection = on; if (alive(win)) try { win.setContentProtection(on); } catch { /* not on this system */ } },
        rezoom() { if (alive(win)) d.zoom?.(win.webContents); },
        repaint() {
            if (!alive(win)) return;
            const c = d.chrome();
            if (c.backgroundColor) win.setBackgroundColor(c.backgroundColor);
            if (c.titleBarOverlay && typeof c.titleBarOverlay === 'object') try { win.setTitleBarOverlay(c.titleBarOverlay); } catch { /* none here */ }
        },
        window: () => (alive(win) ? win : null),
        close,
    };
}
