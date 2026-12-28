/**
 * PayPal's approval page in a window of the app's own, so paying with PayPal never leaves Cipherline.
 *
 * The window is a plain browser: no preload, no Node, sandboxed, its own in-memory session (nothing about
 * the PayPal sign-in is kept). It only ever shows https pages, and closes the moment PayPal sends the
 * customer back to our account page; that page is never loaded here. The app's server then checks the
 * approval with PayPal itself, so nothing this window reports is trusted for money.
 */
import { BrowserWindow, session } from 'electron';
import { lockPageZoom } from './page-zoom-lock';

export type PayPalOutcome = 'approved' | 'cancelled';

/** Only PayPal's own pages may start the window. */
export function isPayPalStartUrl(url: unknown): url is string {
    if (typeof url !== 'string') return false;
    try {
        const u = new URL(url);
        return u.protocol === 'https:' && !u.username && !u.password
            && (u.hostname === 'paypal.com' || u.hostname.endsWith('.paypal.com'));
    } catch {
        return false;
    }
}

/** What a navigation inside the window means: the way back to us, a page to show, or something to refuse. */
export function classifyPayPalNav(url: string): PayPalOutcome | 'allow' | 'block' {
    let u: URL;
    try { u = new URL(url); } catch { return 'block'; }
    if (u.protocol !== 'https:') return url === 'about:blank' ? 'allow' : 'block';
    const ours = u.hostname === 'cipherline.chat' || u.hostname.endsWith('.cipherline.chat');
    if (!ours) return 'allow';
    const flag = u.pathname.replace(/\/$/, '') === '/account' ? u.searchParams.get('paypal') : null;
    if (flag === 'return' || flag === 'update') return 'approved';
    if (u.pathname.replace(/\/$/, '') === '/account' && u.searchParams.get('boosts') === 'paypal') return 'approved';
    if (u.pathname.replace(/\/$/, '') === '/account' && u.searchParams.get('gifts') === 'paypal') return 'approved';
    return 'cancelled';
}

let open: BrowserWindow | null = null;

export function approveAtPayPal(parent: BrowserWindow, url: string): Promise<PayPalOutcome> {
    if (open && !open.isDestroyed()) {
        open.focus();
        return Promise.resolve('cancelled');
    }
    const ses = session.fromPartition('paypal-approval'); // no "persist:", so memory only
    ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    const win = new BrowserWindow({
        parent,
        width: 500,
        height: 720,
        title: 'PayPal',
        autoHideMenuBar: true,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    open = win;
    win.setMenu(null);
    win.setContentProtection(true);
    lockPageZoom(win.webContents);
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    // No address bar, so the title says which site is asking for the password.
    win.on('page-title-updated', (e) => e.preventDefault());
    wc.on('did-navigate', (_e, to) => {
        try { win.setTitle(`PayPal · ${new URL(to).hostname}`); } catch { /* keep the old title */ }
    });

    return new Promise<PayPalOutcome>((resolve) => {
        let outcome: PayPalOutcome = 'cancelled';
        const guard = (e: { preventDefault: () => void }, to: string) => {
            const kind = classifyPayPalNav(to);
            if (kind === 'allow') return;
            e.preventDefault();
            if (kind === 'block') return;
            outcome = kind;
            setImmediate(() => { if (!win.isDestroyed()) win.close(); });
        };
        wc.on('will-navigate', (e, to) => guard(e, to));
        wc.on('will-redirect', (e, to) => guard(e, to));
        win.on('closed', () => {
            open = null;
            void ses.clearStorageData().catch(() => { /* memory only anyway */ });
            resolve(outcome);
        });
        win.loadURL(url).catch(() => { /* an aborted redirect rejects; 'closed' settles the promise */ });
    });
}
