/**
 * Paying without leaving the app: the windows Stripe needs beyond its own frames (rules: pay-window-rules.ts).
 *
 * Both are plain browsers: no preload, no bridge, sandboxed, no windows of their own, https only. Nothing they say
 * is trusted for money: the page reads the payment back from Stripe, and the server does its own check.
 */
import { BrowserWindow, session, type BrowserWindowConstructorOptions, type IpcMain, type WebContents } from 'electron';
import { lockPageZoom } from './page-zoom-lock';
import { classifyPayNav, isStripePopup, isStripeRedirect } from './pay-window-rules';

export type RedirectOutcome = 'returned' | 'closed' | 'none';

const SIZE = { width: 500, height: 720 } as const;

const chrome = (parent: BrowserWindow): BrowserWindowConstructorOptions => ({
    parent,
    ...SIZE,
    title: 'Payment',
    autoHideMenuBar: true,
    frame: true,
    titleBarStyle: 'default',
});

const locked = { preload: undefined, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false } as const;

function harden(win: BrowserWindow): void {
    const wc = win.webContents;
    win.setMenu(null);
    win.setContentProtection(true);
    lockPageZoom(wc);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    // No address bar, so the title says which site is asking for the password.
    win.on('page-title-updated', (e) => e.preventDefault());
    wc.on('did-navigate', (_e, to) => {
        try { win.setTitle(`Payment · ${new URL(to).hostname}`); } catch { /* keep the old title */ }
    });
}

export function createPaymentWindows(ipcMain: Pick<IpcMain, 'handle'>) {
    let main: BrowserWindow | null = null;
    /** The confirm now waiting to hear about a redirect. */
    let waiting: ((outcome: RedirectOutcome) => void) | null = null;
    let redirect: BrowserWindow | null = null;

    const settle = (outcome: RedirectOutcome) => {
        const done = waiting;
        waiting = null;
        done?.(outcome);
    };

    const openRedirect = (parent: BrowserWindow, url: string) => {
        if (redirect && !redirect.isDestroyed()) { redirect.focus(); return; }
        const ses = session.fromPartition('pay-redirect'); // no "persist:", so memory only
        ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
        const win = new BrowserWindow({ ...chrome(parent), webPreferences: { ...locked, session: ses } });
        redirect = win;
        harden(win);
        let outcome: RedirectOutcome = 'closed';
        const guard = (e: { preventDefault: () => void }, to: string) => {
            const kind = classifyPayNav(to);
            if (kind === 'allow') return;
            e.preventDefault();
            if (kind === 'block') return;
            outcome = 'returned';
            setImmediate(() => { if (!win.isDestroyed()) win.close(); });
        };
        win.webContents.on('will-navigate', (e, to) => guard(e, to));
        win.webContents.on('will-redirect', (e, to) => guard(e, to));
        win.on('closed', () => {
            redirect = null;
            void ses.clearStorageData().catch(() => { /* memory only anyway */ });
            settle(outcome);
        });
        win.loadURL(url).catch(() => { /* an aborted redirect rejects; 'closed' settles the wait */ });
    };

    /** The sender has already passed the bridge guard; this is only ever the main page's business. */
    const fromMain = (sender: WebContents) => !!main && !main.isDestroyed() && sender.id === main.webContents.id;

    ipcMain.handle('pay:redirect-wait', (e) => {
        if (!fromMain(e.sender)) return 'none';
        settle('none');
        return new Promise<RedirectOutcome>((resolve) => { waiting = resolve; });
    });
    ipcMain.handle('pay:redirect-done', (e) => {
        if (fromMain(e.sender) && !(redirect && !redirect.isDestroyed())) settle('none');
    });

    return {
        /** A window.open from the main page: the answer for Stripe's bank sign-in, null for anything else. */
        popup(request: { url: string; referrer?: { url: string } }) {
            if (!main || main.isDestroyed() || !isStripePopup(request.url, request.referrer?.url ?? '')) return null;
            return {
                action: 'allow' as const,
                outlivesOpener: false,
                // The default session, as the opener: Stripe's frame has to hear back from this window.
                overrideBrowserWindowOptions: { ...chrome(main), webPreferences: { ...locked } },
            };
        },
        attach(window: BrowserWindow) {
            settle('none');
            main = window;
            const wc = window.webContents;
            // The window's own guard already stops this navigation; here it gets somewhere to go.
            wc.on('will-navigate', (_e, url) => { if (waiting && isStripeRedirect(url)) openRedirect(window, url); });
            wc.on('did-create-window', (child, details) => {
                if (!isStripePopup(details.url, details.referrer?.url ?? '')) return;
                harden(child);
                const stay = (e: { preventDefault(): void }, to: string) => { if (classifyPayNav(to) === 'block') e.preventDefault(); };
                child.webContents.on('will-navigate', (e, to) => stay(e, to));
                child.webContents.on('will-redirect', (e, to) => stay(e, to));
            });
            window.on('closed', () => { settle('none'); if (main === window) main = null; });
        },
    };
}
