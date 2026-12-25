/**
 * The web slot in Electron (contract §9.7): one website an admin listed, shown in its own view over the app's window.
 *
 * The page never shares anything with Cipherline: its own in-memory session per opening, no preload, no bridge, its own
 * process, and one way out, a loopback proxy with a password that only goes to public addresses on port 443. Everything that
 * matters is decided here, outside the page: addresses (policy.ts, at the request AND at the commit), permissions,
 * downloads, windows, input. Two scripts inside the page add to that (page-scripts.ts).
 *
 * Nothing here logs an address. What the renderer hears is a state, never the page's content.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { BaseWindow, Session, WebContents, WebContentsView as WebContentsViewT } from 'electron';
import { assertPublicHttpUrl } from '../../net-guard';
import { startSnapshotProxy, type SnapshotProxy } from '../../unfurl/snapshot-proxy';
import { pressZoom } from '../pointer-zoom';
import { accountKind, navDecision, presentedUrl, showsOthers, siteFor, strictSearchHost, webHostError, webUrl, WebLimits, type WebInput, type WebLinks, type WebSiteRule, type WebWhy } from './policy';
import { BLINK_OFF, FACTS_SCRIPT, guardScript, HARDEN_SCRIPT, PERMISSIONS_POLICY, SANDBOX, USER_CSS } from './page-scripts';

export interface WebOpen {
    slot: string; url: string; sites: WebSiteRule[]; links: WebLinks; within?: string; input: WebInput;
    sound: boolean; zoom: number; layout: 'desktop' | 'mobile'; dark: boolean;
    /** How far down the page to begin, in percent. */
    start?: number;
}
export interface WebRect { x: number; y: number; width: number; height: number; radius?: number }
export type WebSlotEvent = { slot: string } & (
    | { type: 'state'; state: 'loading' | 'ready' | 'stopped' | 'closed'; why?: WebWhy; host?: string; can_back: boolean; can_forward: boolean; at_start: boolean }
    | { type: 'used' } | { type: 'escape' }
    | { type: 'blocked'; why: 'not_listed' | 'signin' | 'payment' | 'download' }
    | { type: 'followed'; url: string });

export interface WebSlotDeps {
    WebContentsView: typeof WebContentsViewT;
    fromPartition: (partition: string, o: { cache: boolean }) => Session;
    /** Process memory in bytes by pid (app.getAppMetrics). */
    memory: () => Map<number, number>;
    isOnline: () => boolean;
    chromeVersion: string;
    platform: NodeJS.Platform;
    /** Tests only: resolver and ports of the proxy, and a session hook (local certificates). */
    proxy?: { resolve?: (h: string) => Promise<{ ip: string; port?: number }>; ports?: number[]; connectTimeoutMs?: number };
    prepareSession?: (s: Session) => void | Promise<void>;
    /** A view nobody sees, to take a picture of (snapshot.ts): it lies under the app's own view at this size. */
    behind?: { width: number; height: number };
}

const GUARD_WORLD = 'cl-web-guard';
const FACTS_WORLD_ID = 1998;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Space']);
/** Ctrl / Cmd combinations a page may have in "full": copy, select all, undo, redo, word and line movement. Not paste, print, save, find, reload. */
const CTRL_OK = new Set(['a', 'c', 'x', 'z', 'y', 'arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'home', 'end', 'backspace', 'delete']);
const RTA = /\badult\b|RTA-5042-1996-1400-1577-RTA/i;

export function webUserAgent(platform: NodeJS.Platform, chrome: string, layout: 'desktop' | 'mobile'): string {
    const v = `${chrome.split('.')[0]}.0.0.0`;
    if (layout === 'mobile') return `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v} Mobile Safari/537.36`;
    const os = platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : platform === 'linux' ? 'X11; Linux x86_64' : 'Windows NT 10.0; Win64; x64';
    return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v} Safari/537.36`;
}

/** What one request may do, by kind. Documents follow the site list; pictures, styles and scripts may come from any public https host. */
export function requestDecision(url: string, type: string, nav: (kind: 'frame' | 'main') => { ok: true; host: string } | { ok: false; why: 'not_listed' | 'signin' | 'payment' }): 'allow' | 'upgrade' | 'refuse' {
    if (type === 'mainFrame' || type === 'subFrame') {
        if (/^http:\/\//i.test(url)) return 'upgrade';
        return nav(type === 'mainFrame' ? 'main' : 'frame').ok ? 'allow' : 'refuse';
    }
    let u: URL;
    try { u = new URL(url); } catch { return 'refuse'; }
    if (u.protocol === 'data:' || u.protocol === 'blob:') return 'allow';
    if (u.protocol !== 'https:' && u.protocol !== 'wss:') return 'refuse';
    return u.port || u.username || u.password || webHostError(u.hostname.toLowerCase().replace(/\.$/, '')) ? 'refuse' : 'allow';
}

/** May this key reach the page? */
export function keyAllowed(mode: WebInput, k: { key: string; control: boolean; meta: boolean; alt: boolean; shift: boolean }): boolean {
    if (mode === 'view') return false;
    const mod = k.control || k.meta;
    if (mode === 'scroll') return !mod && !k.alt && SCROLL_KEYS.has(k.key);
    if (mod && k.alt && !k.meta) return k.key.length === 1; // AltGr types letters on many keyboards
    if (mod) return CTRL_OK.has(k.key.toLowerCase());
    if (k.shift && k.key === 'Insert') return false; // paste
    return !/^F\d+$/.test(k.key) && !/^(?:Browser|Launch|Media|Print)/.test(k.key);
}

const isText = (k: { key: string; control: boolean; meta: boolean; alt: boolean }) => ((k.key.length === 1 && !((k.control || k.meta) && !k.alt)) || ['Process', 'Dead', 'Unidentified', 'Backspace'].includes(k.key)) && k.key !== ' ';

export class WebSlot {
    private view: WebContentsViewT | null = null;
    private proxy: SnapshotProxy | null = null;
    private ses: Session | null = null;
    private gone = false;
    private opt: WebOpen;
    /** Set while a load the host itself started is on its way; its redirects are judged as `open`. */
    private opening = false;
    private everReady = false;
    private navigated = false;
    private reason: 'form' | 'other' = 'other';
    private press: number | null = null;
    /** How long after the last real press the navigation now under way began. A slow website answers much later. */
    private pressAge: number | null = null;
    private typed = false;
    private usedSent = 0;
    /** For each address this view came to by itself: was it a link somebody pressed, or something the page did? */
    private clicked = new Map<string, boolean>();
    private sessions = new Set<string>(['']);
    private scriptIds = new Map<string, string>();
    private timers: NodeJS.Timeout[] = [];
    private undo: Array<() => void> = [];
    private lastRefusal = '';
    private stateNow: 'loading' | 'ready' | 'stopped' | 'closed' = 'closed';
    private hiddenSince: number | null = Date.now();
    private cred = { user: randomBytes(12).toString('hex'), pass: randomBytes(24).toString('hex') };

    constructor(private readonly owner: WebContents, private readonly window: BaseWindow, o: WebOpen, private readonly d: WebSlotDeps, private readonly emit: (e: WebSlotEvent) => void) {
        this.opt = o;
    }

    get id(): string { return this.opt.slot; }
    get contents(): WebContents | null { return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : null; }

    private decide(url: string, kind: 'open' | 'link' | 'frame') {
        return navDecision({ url, sites: this.opt.sites, links: this.opt.links, start: this.opt.url, within: this.opt.within, kind });
    }

    // ── open ──

    async open(): Promise<void> {
        const first = this.decide(this.opt.url, 'open');
        if (!first.ok) { this.stop(first.why); return; }
        this.state('loading');
        const ses = this.d.fromPartition(`cl-web-${randomUUID()}`, { cache: true }); // no `persist:`: memory only
        this.ses = ses;
        this.proxy = await startSnapshotProxy({
            maxBytes: Number.POSITIVE_INFINITY, maxTunnels: WebLimits.CONNECTIONS, idleMs: 120_000, auth: this.cred, ports: this.d.proxy?.ports, connectTimeoutMs: this.d.proxy?.connectTimeoutMs ?? 8000,
            resolve: async (h) => {
                if (webHostError(h)) throw new Error('private');
                const to = strictSearchHost(h);
                // The final dot keeps the computer's own search suffixes out of it.
                return this.d.proxy?.resolve ? this.d.proxy.resolve(to) : assertPublicHttpUrl(`https://${to}./`);
            },
            onRefused: (_h, why) => { this.lastRefusal = why; },
        });
        if (this.gone) { await this.wipe(); return; }
        await this.guardSession(ses, this.proxy.port);
        await this.d.prepareSession?.(ses);
        if (this.gone) { await this.wipe(); return; }
        const view = new this.d.WebContentsView({
            webPreferences: {
                session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false, webviewTag: false, webSecurity: true, allowRunningInsecureContent: false,
                plugins: false, experimentalFeatures: false, spellcheck: false, disableDialogs: true, safeDialogs: true, ...(this.d.behind ? { focusOnNavigation: false } : {}), autoplayPolicy: this.opt.sound ? 'no-user-gesture-required' : 'document-user-activation-required', navigateOnDragDrop: false, devTools: false, backgroundThrottling: true,
                disableBlinkFeatures: BLINK_OFF,
            },
        });
        this.view = view;
        view.setBackgroundColor(this.opt.dark ? '#111111' : '#ffffff');
        view.setVisible(false);
        const wc = view.webContents;
        // The debugger only answers once there is a document: an empty one, dropped from the history at the first real page.
        await wc.loadURL('about:blank').catch(() => undefined);
        if (this.gone || !this.view) return;
        this.guardContents(wc);
        await this.attach(wc);
        if (this.gone || !this.view) return;
        if (this.d.behind) {
            this.window.contentView.addChildView(view, 0); // lowest: Cipherline's own view is drawn over all of it
            view.setBounds({ x: 0, y: 0, ...this.d.behind });
            view.setVisible(true); this.hiddenSince = null;
        } else this.window.contentView.addChildView(view);
        this.timers.push(setInterval(() => this.watch(), 5000));
        this.load(this.opt.url);
    }

    private load(url: string): void {
        const wc = this.contents;
        if (!wc) return;
        this.opening = true; this.reason = 'other'; this.press = this.pressAge = null;
        this.state('loading');
        this.waitForPage();
        void wc.loadURL(url, { userAgent: this.ua() }).catch(() => undefined); // did-fail-load tells
    }

    /** A page that hangs keeps the next one of the same site from starting: after 30 s without an answer the view goes, process and all. */
    private waitForPage(): void {
        clearTimeout(this.answer);
        this.answer = setTimeout(() => this.stop('broken'), 30_000);
    }
    private answer: NodeJS.Timeout | undefined;

    private ua(): string { return webUserAgent(this.d.platform, this.d.chromeVersion, this.opt.layout); }

    // ── the session ──

    private async guardSession(ses: Session, port: number): Promise<void> {
        await ses.setProxy({ mode: 'fixed_servers', proxyRules: `127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' });
        ses.setPermissionRequestHandler((_w, _p, cb) => cb(false));
        ses.setPermissionCheckHandler(() => false);
        ses.setDevicePermissionHandler(() => false);
        ses.setDisplayMediaRequestHandler((_r, cb) => cb({}));
        ses.setUserAgent(this.ua(), 'en-US,en');
        ses.on('will-download', (e, item) => { e.preventDefault(); try { item.cancel(); } catch { /* gone */ } if (this.opening) this.stop('broken'); else this.emit({ slot: this.id, type: 'blocked', why: 'download' }); });
        for (const ev of ['select-hid-device', 'select-serial-port', 'select-usb-device'] as const) ses.on(ev as 'select-hid-device', ((e: Electron.Event, _x: unknown, cb: unknown) => { e.preventDefault(); if (typeof cb === 'function') (cb as (id: string) => void)(''); }) as never);
        ses.webRequest.onBeforeRequest((details, cb) => {
            const r = requestDecision(details.url, details.resourceType, (k) => this.decide(details.url, k === 'frame' ? 'frame' : this.opening ? 'open' : 'link'));
            if (r === 'upgrade') { cb({ redirectURL: details.url.replace(/^http:/i, 'https:') }); return; }
            cb(r === 'allow' ? {} : { cancel: true });
        });
        ses.webRequest.onBeforeSendHeaders((details, cb) => {
            const h = details.requestHeaders;
            // Service workers outlive a page and answer for it: their script is never fetched.
            if (Object.keys(h).some((k) => /^(?:service-worker|sec-shared-storage-writable|sec-browsing-topics)$/i.test(k))) { cb({ cancel: true }); return; }
            cb({ requestHeaders: h });
        });
        ses.webRequest.onHeadersReceived((details, cb) => {
            if (details.resourceType !== 'mainFrame' && details.resourceType !== 'subFrame') { cb({}); return; }
            const out: Record<string, string[]> = {};
            let adult = false;
            for (const [k, v] of Object.entries(details.responseHeaders ?? {})) {
                const n = k.toLowerCase();
                if (n === 'rating' && v.some((x) => RTA.test(x))) adult = true;
                if (n === 'permissions-policy' || n === 'feature-policy' || n === 'origin-trial' || n === 'report-to' || n === 'reporting-endpoints' || n === 'nel') continue;
                out[k] = v;
            }
            if (adult) { cb({ cancel: true }); if (details.resourceType === 'mainFrame') this.stop('adult'); return; }
            const csp = Object.keys(out).find((k) => k.toLowerCase() === 'content-security-policy');
            out[csp ?? 'Content-Security-Policy'] = [...(csp ? out[csp] : []), SANDBOX, "object-src 'none'"];
            out['Permissions-Policy'] = [PERMISSIONS_POLICY];
            cb({ responseHeaders: out });
        });
    }

    // ── the page ──

    private guardContents(wc: WebContents): void {
        wc.setUserAgent(this.ua());
        wc.setAudioMuted(!this.opt.sound);
        wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
        wc.setIgnoreMenuShortcuts(true);
        void wc.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
        wc.setWindowOpenHandler(({ url }) => {
            // Never a window. A link that wanted one loads here, under the same rules.
            setImmediate(() => { if (!this.contents) return; const d = this.decide(url, 'link'); if (d.ok) { this.leaves(); void wc.loadURL(url, { userAgent: this.ua() }).catch(() => undefined); } else this.refused(d.why); });
            return { action: 'deny' };
        });
        wc.on('login', (e, _d, info, cb) => {
            e.preventDefault();
            if (info.isProxy && info.host === '127.0.0.1' && info.port === this.proxy?.port && info.realm === 'cipherline-web-slot') cb(this.cred.user, this.cred.pass);
            else cb(); // a website's own sign-in box: never shown
        });
        wc.on('select-client-certificate', (e, _u, _l, cb) => { e.preventDefault(); (cb as (c?: unknown) => void)(); });
        wc.on('select-bluetooth-device', (e, _l, cb) => { e.preventDefault(); cb(''); });
        wc.on('will-prevent-unload', (e) => e.preventDefault());
        wc.on('will-attach-webview', (e) => e.preventDefault());

        const judge = (e: { url: string; isMainFrame: boolean; preventDefault: () => void }) => {
            const url = e.isMainFrame ? e.url.replace(/^http:/i, 'https:') : e.url;
            const d = this.decide(url, e.isMainFrame ? (this.opening ? 'open' : 'link') : 'frame');
            if (d.ok) return;
            e.preventDefault();
            if (!e.isMainFrame) return;
            if (this.opening && !this.everReady) { this.stop(d.why); return; }
            this.refused(d.why);
            if (this.opening) { this.opening = false; clearTimeout(this.answer); this.state('ready'); } // a reload sent elsewhere: the page before is still there
        };
        wc.on('will-frame-navigate', (e) => { if (e.isMainFrame) this.leaves(); judge(e); });
        wc.on('will-redirect', (e) => judge(e));
        wc.on('did-navigate', (_e, url, code) => this.committed(wc, url, code));
        wc.on('did-navigate-in-page', (_e, url, main) => {
            if (!main) return;
            // A page that only changes its address (`#/login`) makes no request.
            const u = webUrl(url);
            const kind = u && (accountKind(u) ?? (showsOthers(u) ? 'signin' : null));
            if (kind) { this.stop(kind); return; }
            this.leaves();
            this.follow(url);
            this.state(this.stateNow === 'loading' ? 'loading' : 'ready');
        });
        wc.on('did-fail-load', (_e, code, _desc, _url, main) => {
            if (!main || code === -3) return; // -3: another load took over
            if (this.stateNow === 'stopped') return;
            if (!this.d.isOnline() || code === -106 || code === -21) this.stop('offline');
            else this.stop(this.lastRefusal && this.lastRefusal !== 'private' && /ENOTFOUND|EAI_AGAIN/.test(this.lastRefusal) ? 'broken' : code === -20 ? 'not_listed' : 'broken');
        });
        wc.on('dom-ready', () => { void this.facts(wc); });
        wc.on('did-finish-load', () => { if (this.stateNow === 'loading') this.state('ready'); });
        wc.on('render-process-gone', () => this.stop('broken'));
        let hung: NodeJS.Timeout | undefined;
        wc.on('unresponsive', () => { hung ??= setTimeout(() => this.stop('heavy'), 10_000); });
        wc.on('responsive', () => { if (hung) { clearTimeout(hung); hung = undefined; } });

        // Input. `view` never gets this far (Input.setIgnoreInputEvents); these are for `scroll` and `full`.
        wc.on('before-mouse-event', (e, m) => {
            const move = m.type === 'mouseMove' || m.type === 'mouseEnter' || m.type === 'mouseLeave';
            if (this.opt.input === 'view') { e.preventDefault(); return; }
            if (this.opt.input === 'scroll') { if (m.type !== 'mouseWheel') e.preventDefault(); else this.used(); return; }
            if (m.button === 'middle') { e.preventDefault(); return; } // pastes the selection on Linux
            if (m.type === 'mouseDown') this.press = Date.now();
            if (!move) this.used();
        });
        wc.on('before-input-event', (e, k) => {
            const key = { key: k.key, control: k.control, meta: k.meta, alt: k.alt, shift: k.shift };
            if (k.key === 'Escape' && k.type === 'keyDown') { if (!this.owner.isDestroyed()) this.owner.focus(); this.emit({ slot: this.id, type: 'escape' }); if (this.opt.input !== 'full') e.preventDefault(); return; }
            // Alt+Left / Alt+Right / Alt+Home, as in a browser, where this page may be moved around in.
            const move = k.alt && !k.control && !k.meta && !k.shift ? ({ ArrowLeft: 'back', ArrowRight: 'forward', Home: 'start' } as const)[k.key as 'Home'] : undefined;
            if (move && this.opt.input === 'full' && this.opt.links !== 'page') { e.preventDefault(); if (k.type === 'keyDown') this.go(move); return; }
            if (!keyAllowed(this.opt.input, key)) { e.preventDefault(); return; }
            if (k.type !== 'keyDown') return;
            this.used();
            if (k.key === 'Enter') this.press = Date.now();
            else if (isText(key)) this.typed = true;
        });
        // A click on a page that may only be looked at must not take the keyboard from the chat box. The click moves the focus
        // after this event, so it is handed back one step later, and once more for a slow window system.
        const back = () => { if (this.opt.input === 'view' && !this.gone && this.hiddenSince === null && !this.owner.isDestroyed() && !this.owner.isFocused() && !this.window.isDestroyed() && this.window.isFocused()) this.owner.focus(); };
        const soon = () => { setTimeout(back, 0); setTimeout(back, 60); };
        wc.on('focus', soon);
        this.owner.on('blur', soon); // the page's view says nothing when its input is off
        this.undo.push(() => { if (!this.owner.isDestroyed()) this.owner.off('blur', soon); });
        wc.on('destroyed', () => { if (!this.gone) this.stop('broken'); });
    }

    private committed(wc: WebContents, url: string, code: number): void {
        // Second look at what is really there now, whatever the events above said.
        const d = this.decide(url, this.opening || this.opt.links !== 'page' ? 'open' : 'link');
        if (!d.ok) { this.stop(d.why); return; }
        const own = this.opening;
        this.opening = false;
        clearTimeout(this.answer);
        wc.setZoomFactor(this.opt.zoom);
        void wc.insertCSS(USER_CSS, { cssOrigin: 'user' }).catch(() => undefined);
        if (own && code >= 400) { this.stop(code === 401 || code === 403 || code === 451 || code === 407 || code === 429 ? 'refused' : code === 404 || code === 410 ? 'missing' : 'broken'); return; }
        if (own && this.opt.start && this.atStart(url)) { const y = this.opt.start / 100; wc.once('did-finish-load', () => { void wc.executeJavaScriptInIsolatedWorld(FACTS_WORLD_ID, [{ code: `scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * ${y})` }]).catch(() => undefined); }); }
        if (!own) this.follow(url);
        if (!this.everReady && !this.navigated) { this.navigated = true; try { wc.navigationHistory.clear(); } catch { /* ignore */ } }
        this.everReady = true;
        this.state(own ? 'loading' : 'ready');
    }

    private async facts(wc: WebContents): Promise<void> {
        const f = await wc.executeJavaScriptInIsolatedWorld(FACTS_WORLD_ID, [{ code: FACTS_SCRIPT }]).catch(() => null) as { adult?: unknown } | null;
        if (f && f.adult === true && !this.gone) this.stop('adult');
    }

    private leaves(): void { this.pressAge = this.press === null ? null : Date.now() - this.press; }
    private follow(url: string): void {
        const u = webUrl(url);
        if (u) this.clicked.set(u.href, this.reason !== 'form' && this.pressAge !== null && this.pressAge >= 0 && this.pressAge <= WebLimits.PRESS_MS);
        if (this.clicked.size > 200) this.clicked.delete(this.clicked.keys().next().value as string);
        const out = presentedUrl(url, { link: this.reason !== 'form', press_ms: this.pressAge, typed: this.typed }, this.opt.sites);
        this.reason = 'other';
        if (out) this.emit({ slot: this.id, type: 'followed', url: out });
    }
    private refused(why: 'not_listed' | 'signin' | 'payment'): void { this.emit({ slot: this.id, type: 'blocked', why }); }
    private used(): void { const n = Date.now(); if (n - this.usedSent > 1000) { this.usedSent = n; this.emit({ slot: this.id, type: 'used' }); } }
    private atStart(url: string): boolean { const a = webUrl(url), b = webUrl(this.opt.url); return !!a && !!b && a.href === b.href; }

    private state(state: 'loading' | 'ready' | 'stopped' | 'closed', why?: WebWhy): void {
        this.stateNow = state;
        const wc = this.contents;
        const url = wc?.getURL() ?? '';
        const u = webUrl(url);
        this.emit({
            slot: this.id, type: 'state', state, ...(why ? { why } : {}), host: (u && siteFor(u.hostname, this.opt.sites)?.host) || siteFor(webUrl(this.opt.url)?.hostname ?? '', this.opt.sites)?.host,
            can_back: !!wc && wc.navigationHistory.canGoBack(), can_forward: !!wc && wc.navigationHistory.canGoForward(), at_start: !wc || !u || this.atStart(url),
        });
    }

    // ── CDP: view-only, scripts before the page's own, file pickers, dark, cross-site frames ──

    private cdp(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> {
        const wc = this.contents;
        if (!wc || !wc.debugger.isAttached()) return Promise.reject(new Error('not attached'));
        return wc.debugger.sendCommand(method, params, sessionId || undefined);
    }

    private async attach(wc: WebContents): Promise<void> {
        wc.debugger.attach('1.3');
        wc.debugger.on('detach', () => { if (!this.gone) this.stop('broken'); }); // without it view-only would not hold
        wc.debugger.on('message', (_e, method, params: Record<string, unknown>, sessionId: string) => {
            if (method === 'Page.frameRequestedNavigation') this.reason = /^formSubmission/.test(String(params.reason)) ? 'form' : 'other';
            else if (method === 'Target.attachedToTarget') {
                const s = String(params.sessionId);
                const type = (params.targetInfo as { type?: string } | undefined)?.type;
                if (type === 'iframe') { this.sessions.add(s); void this.dress(s).catch(() => undefined).finally(() => this.cdp('Runtime.runIfWaitingForDebugger', {}, s).catch(() => undefined)); }
                else if (type === 'service_worker' || type === 'shared_worker') void this.cdp('Target.closeTarget', { targetId: (params.targetInfo as { targetId?: string }).targetId }).catch(() => undefined);
                else void this.cdp('Runtime.runIfWaitingForDebugger', {}, s).catch(() => undefined);
            } else if (method === 'Target.detachedFromTarget') { const s = String(params.sessionId); this.sessions.delete(s); this.scriptIds.delete(s); }
            void sessionId;
        });
        await this.dress('');
        await this.cdp('Input.setIgnoreInputEvents', { ignore: this.opt.input === 'view' });
    }

    /** One page or cross-site frame target: scripts, no file picker, and the same for frames below it. */
    private async dress(s: string): Promise<void> {
        await this.cdp('Page.enable', {}, s);
        await this.cdp('Page.addScriptToEvaluateOnNewDocument', { source: HARDEN_SCRIPT, runImmediately: true }, s);
        await this.setGuard(s);
        await this.cdp('Page.setInterceptFileChooserDialog', { enabled: true }, s).catch(() => undefined);
        await this.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: this.opt.dark ? 'dark' : 'light' }] }, s).catch(() => undefined);
        await this.cdp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, s);
    }

    private async setGuard(s: string): Promise<void> {
        const r = await this.cdp('Page.addScriptToEvaluateOnNewDocument', { source: guardScript(this.opt.input), worldName: GUARD_WORLD, runImmediately: true }, s) as { identifier?: string };
        const old = this.scriptIds.get(s);
        if (r.identifier) this.scriptIds.set(s, r.identifier);
        if (old) await this.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: old }, s).catch(() => undefined);
    }

    // ── what the app may change ──

    async set(p: { input?: WebInput; sound?: boolean; zoom?: number; dark?: boolean; sites?: WebSiteRule[] }): Promise<void> {
        const wc = this.contents;
        this.opt = { ...this.opt, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) };
        if (!wc) return;
        if (p.input !== undefined) {
            await this.cdp('Input.setIgnoreInputEvents', { ignore: p.input === 'view' });
            if (p.input !== 'full' && wc.isFocused() && !this.owner.isDestroyed()) this.owner.focus();
            for (const s of [...this.sessions]) await this.setGuard(s).catch(() => undefined);
        }
        if (p.sound !== undefined) wc.setAudioMuted(!p.sound);
        if (p.zoom !== undefined) wc.setZoomFactor(p.zoom);
        if (p.dark !== undefined) { this.view?.setBackgroundColor(p.dark ? '#111111' : '#ffffff'); for (const s of [...this.sessions]) await this.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: p.dark ? 'dark' : 'light' }] }, s).catch(() => undefined); }
        if (p.sites !== undefined) {
            // Taken off the list, or switched off by us: the page closes now, not at its next click.
            const d = this.decide(wc.getURL() || this.opt.url, 'open');
            if (!d.ok && this.stateNow !== 'stopped') this.stop('switched_off');
        }
    }

    go(to: 'back' | 'forward' | 'reload' | 'start'): void {
        const wc = this.contents;
        if (!wc) return;
        if (to === 'start') { this.load(this.opt.url); return; }
        if (to === 'reload') { this.opening = true; this.state('loading'); this.waitForPage(); wc.reload(); return; }
        const h = wc.navigationHistory;
        const i = h.getActiveIndex() + (to === 'back' ? -1 : 1);
        const entry = i >= 0 && i < h.length() ? h.getEntryAtIndex(i) : null;
        if (!entry || !this.decide(entry.url, 'open').ok) return; // the list may have changed since
        this.opening = true; this.press = this.pressAge = null;
        this.waitForPage();
        if (to === 'back') h.goBack(); else h.goForward();
    }

    /** The same view, another page of the app (a tab, the next one in a rotation). The profile stays until the app starts again. */
    async navigate(o: WebOpen): Promise<void> {
        const { input, sound, zoom, dark } = o;
        const layout = this.opt.layout;
        this.opt = { ...this.opt, ...o };
        const first = this.decide(o.url, 'open');
        if (!first.ok) { this.stop(first.why); return; }
        if (layout !== o.layout) { this.ses?.setUserAgent(this.ua(), 'en-US,en'); this.contents?.setUserAgent(this.ua()); }
        await this.set({ input, sound, zoom, dark });
        this.everReady = false; this.typed = false;
        this.load(o.url);
    }

    /** null hides the page (a dialog of Cipherline is over it, or the app wants the space). */
    place(r: WebRect | null): void {
        const v = this.view;
        if (!v || this.gone) return;
        if (!r || r.width < 1 || r.height < 1) { v.setVisible(false); this.hiddenSince ??= Date.now(); if (this.contents?.isFocused() && !this.owner.isDestroyed()) this.owner.focus(); return; }
        const z = pressZoom(this.owner);
        v.setBounds({ x: Math.round(r.x * z), y: Math.round(r.y * z), width: Math.round(r.width * z), height: Math.round(r.height * z) });
        if (r.radius !== undefined) { try { v.setBorderRadius(Math.round(r.radius * z)); } catch { /* not on this platform */ } }
        v.setVisible(true); this.hiddenSince = null;
    }

    /** A picture of the page for the moment something of Cipherline has to be drawn over it. */
    async still(): Promise<Uint8Array | null> {
        const wc = this.contents;
        if (!wc) return null;
        const img = await wc.capturePage().catch(() => null);
        if (!img || img.isEmpty()) return null;
        const b = img.toJPEG(82);
        return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    }

    /** Keyboard into the page, asked for by the member in our own window. Esc brings it back. */
    focus(): void { if (this.opt.input !== 'view' && this.hiddenSince === null) this.contents?.focus(); }

    /** `web.share`: the address on screen now, or null when it is not one the app may hand on. */
    address(): string | null {
        const url = this.contents?.getURL() ?? '';
        const u = webUrl(url);
        return u && this.decide(url, 'open').ok && !accountKind(u) ? u.href : null;
    }

    /**
     * `web.pickStart`: the address on screen and what is known about how it came to be, for the warnings Cipherline shows
     * before an app may have it. `link`: somebody pressed a link (or it is the address the page was opened with).
     * `typed`: something was typed in this view, so any later address may carry it.
     */
    picked(): { url: string; link: boolean; typed: boolean } | null {
        const url = this.address();
        return url ? { url, link: this.clicked.get(url) ?? this.atStart(url), typed: this.typed } : null;
    }

    /** The view has a document of the site in it (perhaps still loading). */
    get committedPage(): boolean { return this.everReady; }
    phase(): 'loading' | 'ready' | 'stopped' | 'closed' { return this.stateNow; }

    /** Runs a script of ours beside the page's own, where the page cannot see or change it. */
    async look<T>(code: string): Promise<T | null> {
        return (await this.contents?.executeJavaScriptInIsolatedWorld(FACTS_WORLD_ID, [{ code }]).catch(() => null) ?? null) as T | null;
    }
    async adult(): Promise<boolean> { return (await this.look<{ adult?: unknown }>(FACTS_SCRIPT))?.adult === true; }

    private watch(): void {
        const wc = this.contents;
        if (!wc) return;
        if (this.hiddenSince !== null && Date.now() - this.hiddenSince > WebLimits.HIDDEN_MS && this.stateNow !== 'stopped') { this.close(); return; }
        const mem = this.d.memory();
        let sum = 0;
        try { for (const pid of new Set(wc.mainFrame.framesInSubtree.map((f) => f.osProcessId))) sum += mem.get(pid) ?? 0; } catch { return; }
        if (sum > WebLimits.MEMORY_BYTES) this.stop('heavy');
    }

    /** The page goes away, with a reason the member sees. The slot itself stays until the app closes it or opens again. */
    stop(why: WebWhy): void {
        if (this.gone || this.stateNow === 'stopped') return;
        this.state('stopped', why);
        this.teardown();
    }
    close(): void { if (this.gone) return; this.teardown(); this.state('closed'); }

    private teardown(): void {
        if (this.gone) return;
        this.gone = true;
        for (const t of this.timers) clearInterval(t);
        clearTimeout(this.answer);
        for (const f of this.undo.splice(0)) f();
        const v = this.view;
        this.view = null;
        if (v) {
            try { if (!this.owner.isDestroyed() && v.webContents.isFocused()) this.owner.focus(); } catch { /* gone */ }
            try { if (!this.window.isDestroyed()) this.window.contentView.removeChildView(v); } catch { /* gone */ }
            // Not inside one of the view's own events.
            setImmediate(() => { try { if (!v.webContents.isDestroyed()) v.webContents.close({ waitForBeforeUnload: false }); } catch { /* gone */ } void this.wipe(); });
        } else void this.wipe();
    }

    private async wipe(): Promise<void> {
        const ses = this.ses; const proxy = this.proxy;
        this.ses = null; this.proxy = null;
        await proxy?.close().catch(() => undefined);
        if (!ses) return;
        try { ses.webRequest.onBeforeRequest((_d, cb) => cb({ cancel: true })); } catch { /* ignore */ } // whatever is left in it reaches nothing
        await ses.closeAllConnections().catch(() => undefined);
        await ses.clearData().catch(() => undefined);
        await ses.clearAuthCache().catch(() => undefined);
    }
}
