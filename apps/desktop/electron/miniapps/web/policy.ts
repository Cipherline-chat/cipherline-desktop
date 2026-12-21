// GENERATED COPY of packages/shared/miniapps/web.ts (the main process cannot import outside electron/).
// Refresh: node scripts/gen-miniapps-web-policy.mjs. policy.test.ts fails when the two differ.
/**
 * The web slot's rules (contract §9.7): which addresses an admin's site list covers, and what the host does with every
 * navigation, redirect and frame of the page. One reference; Electron (`electron/miniapps/web/policy.ts`), Next
 * (`src/miniapps/web_policy.rs`) and the phones' core keep their own copy, tied together by `vectors/web-v1.json`.
 * No regular expressions over untrusted addresses beyond the host label check: plain word lists compare the same in
 * every language.
 */

/** One row of an install's site list. The server keeps exactly this (never an address). */
export interface WebSiteRule { host: string; subdomains: boolean }
export type WebSiteWhy = 'denied' | 'adult' | 'malware' | 'anything' | 'signin' | 'payment' | 'public_suffix' | 'private' | 'unknown_host' | 'unchecked';
export interface WebSite extends WebSiteRule { state: 'ok' | 'off'; why?: WebSiteWhy }

export type WebLinks = 'page' | 'site' | 'listed';
export type WebInput = 'full' | 'scroll' | 'view';
export type WebWhy = 'declined' | 'not_listed' | 'switched_off' | 'signin' | 'payment' | 'adult' | 'refused' | 'missing' | 'broken' | 'offline' | 'heavy';

export const WebLimits = {
    SITES: 20,
    URL_MAX: 2048,
    WITHIN_MAX: 512,
    BAR_MAX: 200,
    REFRESH_MIN: 1, REFRESH_MAX: 1440,
    IDLE_MIN: 1, IDLE_MAX: 240,
    ZOOM_MIN: 0.5, ZOOM_MAX: 2,
    /** No input for this long and the page counts as not in use (rotation, refresh and idle wait for it). */
    USED_MS: 30_000,
    HIDDEN_MS: 60_000,
    MEMORY_BYTES: 1024 * 1024 * 1024,
    CONNECTIONS: 64,
    /** The site list is read again this often while a page is open; a list older than the second closes the page. */
    LIST_READ_MS: 10 * 60_000, LIST_GOOD_MS: 30 * 60_000,
    PRESS_MS: 1000,
    SHARED_URL_MAX: 512,
} as const;

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** Ours, local and reserved names. `test`, `example` and `invalid` never resolve on the internet. */
const REFUSED_SUFFIXES = ['cipherline.chat', 'cipherline.app', 'localhost', 'local', 'internal', 'intranet', 'lan', 'home', 'corp', 'home.arpa', 'in-addr.arpa', 'ip6.arpa', 'onion', 'test', 'invalid', 'example'];

/** Why a host can never be listed, or null. Lower-case ASCII (punycode) host names only. */
export function webHostError(h: unknown): string | null {
    if (typeof h !== 'string' || h.length < 4 || h.length > 253) return 'must be a website name';
    if (h !== h.toLowerCase()) return 'must be lower case';
    const labels = h.split('.');
    if (labels.length < 2 || labels.length > 10) return 'must be a website name such as example.com';
    if (labels.some((l) => !LABEL_RE.test(l))) return 'has characters a website name cannot have';
    if (!/[a-z]/.test(labels[labels.length - 1])) return 'addresses made of numbers are not allowed';
    for (const s of REFUSED_SUFFIXES) if (h === s || h.endsWith(`.${s}`)) return 'this name is not allowed';
    return null;
}

/** What an admin typed (an address or a bare name) as a host and the address to open, or null. */
export function parseTypedSite(raw: string): { host: string; url: string } | null {
    const s = raw.trim();
    if (!s || s.length > WebLimits.URL_MAX || /\s/.test(s)) return null;
    let u: URL;
    try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`); } catch { return null; }
    if (u.protocol === 'http:') u.protocol = 'https:';
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    if (webHostError(host)) return null;
    return { host, url: u.href };
}

const bare = (h: string): string => (h.startsWith('www.') ? h.slice(4) : h);

/** The rule that covers a host: the host itself, its `www.` twin, or (with `subdomains`) any name below it. */
export function siteFor(host: string, sites: readonly WebSiteRule[]): WebSiteRule | null {
    const h = host.toLowerCase();
    if (webHostError(h)) return null;
    for (const r of sites) {
        if (webHostError(r.host)) continue;
        if (bare(h) === bare(r.host)) return r;
        if (r.subdomains && h.endsWith(`.${bare(r.host)}`)) return r;
    }
    return null;
}

/** Sign-in and payment services, whatever the path. Covers every name below them. */
const SIGNIN_HOSTS = ['accounts.google.com', 'login.microsoftonline.com', 'login.live.com', 'login.microsoft.com', 'account.microsoft.com', 'account.live.com', 'appleid.apple.com', 'idmsa.apple.com', 'account.apple.com', 'login.yahoo.com', 'signin.aws.amazon.com', 'auth.atlassian.com', 'id.atlassian.com', 'login.salesforce.com', 'sso.godaddy.com', 'accounts.spotify.com', 'signin.ebay.com', 'id.twitch.tv', 'okta.com', 'auth0.com', 'onelogin.com', 'duosecurity.com', 'accounts.youtube.com', 'myaccount.google.com', 'passwords.google.com'];
const PAYMENT_HOSTS = ['paypal.com', 'paypal.me', 'checkout.stripe.com', 'buy.stripe.com', 'billing.stripe.com', 'pay.google.com', 'payments.google.com', 'wallet.google.com', 'cash.app', 'venmo.com', 'klarna.com', 'checkout.shopify.com', 'shop.app', 'pay.amazon.com', 'squareup.com', 'square.link', 'wise.com', 'revolut.com', 'revolut.me'];
const SIGNIN_FIRST_LABELS = ['login', 'signin', 'sign-in', 'sso', 'auth', 'accounts', 'account', 'idp', 'secure-login', 'myaccount', 'passport'];
const PAYMENT_FIRST_LABELS = ['checkout', 'pay', 'payment', 'payments', 'billing'];
const SIGNIN_SEGMENTS = ['login', 'log-in', 'log_in', 'signin', 'sign-in', 'sign_in', 'logon', 'sign-on', 'servicelogin', 'interactivelogin', 'signup', 'sign-up', 'sign_up', 'create-account', 'createaccount', 'forgot-password', 'forgotpassword', 'reset-password', 'resetpassword', 'password-reset', 'oauth', 'oauth2', 'authorize', 'saml', 'saml2', 'sso', 'auth', 'account', 'accounts', 'my-account', 'myaccount', 'wp-login', 'wp-admin', 'two-factor', '2fa', 'mfa'];
const PAYMENT_SEGMENTS = ['checkout', 'checkouts', 'payment', 'payments', 'pay', 'billing', 'place-order', 'purchase'];

const under = (h: string, list: readonly string[]) => list.some((s) => h === s || h.endsWith(`.${s}`));

/** The words of a path and of a `#/route`: lower case, percent-decoded, without a file ending. */
function words(u: URL): string[] {
    const route = /^#!?\//.test(u.hash) ? u.hash.replace(/^#!?/, '').split('?')[0] : '';
    return `${u.pathname}/${route}`.split('/').filter(Boolean).slice(0, 64).map((w) => {
        let d = w;
        try { d = decodeURIComponent(w); } catch { /* keep it as it is */ }
        return d.toLowerCase().split(';')[0].replace(/\.(?:php|aspx?|jsp|html?|do|action)$/, '');
    });
}

/** Sign-in, account or payment address. Word lists, so a page that calls it something else is not recognised. */
export function accountKind(u: URL): 'signin' | 'payment' | null {
    const h = u.hostname.toLowerCase();
    const first = h.split('.')[0];
    const w = words(u);
    if (under(h, PAYMENT_HOSTS) || PAYMENT_FIRST_LABELS.includes(first) || w.some((x) => PAYMENT_SEGMENTS.includes(x))) return 'payment';
    if (under(h, SIGNIN_HOSTS) || SIGNIN_FIRST_LABELS.includes(first) || w.some((x) => SIGNIN_SEGMENTS.includes(x))) return 'signin';
    return null;
}

/** An https address without user info, on the default port, or null. A trailing dot is another name for the same host: refused. */
export function webUrl(raw: string): URL | null {
    if (typeof raw !== 'string' || raw.length > WebLimits.URL_MAX) return null;
    let u: URL;
    try { u = new URL(raw); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port || webHostError(u.hostname)) return null;
    return u;
}

/** `within`: the path itself or anything below it. Compared as the browser writes the path. */
export function withinPath(u: URL, within: string | undefined): boolean {
    if (!within || within === '/') return true;
    const w = within.endsWith('/') ? within.slice(0, -1) : within;
    return u.pathname === w || u.pathname.startsWith(`${w}/`);
}
export const isWithin = (w: unknown): w is string => typeof w === 'string' && w.length <= WebLimits.WITHIN_MAX && /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@%/]*$/.test(w) && !/(?:^|\/)\.{1,2}(?:\/|$)|%2e/i.test(w);

export interface WebNav {
    url: string;
    sites: readonly WebSiteRule[];
    links: WebLinks;
    /** The address the host was asked to open. */
    start: string;
    within?: string;
    /** `open` = the host's own load and its redirects; `link` = anything the page or the member started; `frame` = a frame of the page. */
    kind: 'open' | 'link' | 'frame';
}
export type WebDecision = { ok: true; host: string } | { ok: false; why: 'not_listed' | 'signin' | 'payment' };

/** The one decision for every navigation, redirect and frame. Anything it does not know is refused. */
export function navDecision(n: WebNav): WebDecision {
    const no = (why: 'not_listed' | 'signin' | 'payment'): WebDecision => ({ ok: false, why });
    if (n.kind === 'frame' && (n.url === 'about:blank' || n.url === 'about:srcdoc')) return { ok: true, host: '' };
    const u = webUrl(n.url);
    if (!u) return no('not_listed');
    const acc = accountKind(u);
    const rule = siteFor(u.hostname, n.sites);
    if (!rule) return no(acc ?? 'not_listed');
    if (acc) return no(acc);
    if (showsOthers(u)) return no('not_listed');
    if (n.kind === 'frame') return { ok: true, host: rule.host };
    const s = webUrl(n.start);
    const home = s && siteFor(s.hostname, n.sites);
    if (!s || !home) return no('not_listed');
    const sameSite = rule.host === home.host;
    if (n.links !== 'listed' && !sameSite) return no('not_listed');
    if (sameSite && !withinPath(u, n.within)) return no('not_listed');
    if (n.links === 'page' && n.kind === 'link' && !(u.hostname === s.hostname && u.pathname === s.pathname && u.search === s.search)) return no('not_listed');
    return { ok: true, host: rule.host };
}

/**
 * Strict-search addresses: the host connects to the second name for every name on the left (TLS still checks the left
 * name). Only these names of a search engine may be listed at all; the server refuses its other names, because they have
 * no strict address (`html.duckduckgo.com`, `cn.bing.com`, `images.google.com`).
 */
const STRICT_SEARCH: ReadonlyArray<readonly [string, string]> = [
    ['youtube.com', 'restrict.youtube.com'], ['m.youtube.com', 'restrict.youtube.com'], ['youtube-nocookie.com', 'restrict.youtube.com'],
    ['youtubei.googleapis.com', 'restrict.youtube.com'], ['youtube.googleapis.com', 'restrict.youtube.com'],
    ['bing.com', 'strict.bing.com'], ['duckduckgo.com', 'safe.duckduckgo.com'],
];
/** `google.de`, `google.co.uk`, `google.com.au`, `google.cat`: Google's own country spellings. */
const isGoogle = (h: string): boolean => /^google\.(?:com|cat|[a-z]{2}|com?\.[a-z]{2})$/.test(h);
export function strictSearchHost(host: string): string {
    const h = bare(host.toLowerCase());
    if (isGoogle(h)) return 'forcesafesearch.google.com';
    return STRICT_SEARCH.find(([n]) => n === h)?.[1] ?? host;
}

/** Pages of an allowed site that show a page or file of any other site under their own name. */
export function showsOthers(u: URL): boolean {
    const h = bare(u.hostname.toLowerCase());
    const first = words(u)[0] ?? '';
    if (isGoogle(h)) return first === 'amp' || first === 'imgres' || first === 'translate';
    if (h === 'docs.google.com') return first === 'viewer' || first === 'viewerng' || first === 'gview';
    return false;
}

/**
 * While presenting: the address others follow, or null. Only a link the presenter really clicked counts: the engine says
 * the navigation came from a link AND the host saw a press in the page within the last second (a script can click a link by
 * itself). Once anything was typed in this profile nothing is passed on by itself any more, because any later address can
 * carry it; `web.share` asks the presenter, who then sees the whole address.
 */
export function presentedUrl(url: string, how: { link: boolean; press_ms: number | null; typed: boolean }, sites: readonly WebSiteRule[]): string | null {
    if (!how.link || how.typed || how.press_ms === null || how.press_ms < 0 || how.press_ms > WebLimits.PRESS_MS) return null;
    const u = webUrl(url);
    return u && u.href.length <= WebLimits.SHARED_URL_MAX && siteFor(u.hostname, sites) && !accountKind(u) && !showsOthers(u) ? u.href : null;
}
