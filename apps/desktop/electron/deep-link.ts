/**
 * `cipherline://` deep-link parsing (invite / referral), shared by the
 * cold-start argv path, macOS `open-url`, `second-instance` and the loopback
 * handoff endpoint.
 *
 * Every one of those sources is attacker-reachable in some form — any web page
 * can navigate to a `cipherline://` URL, any local process can launch the app
 * with one — so the code is validated here, at the parse site, against the
 * same charset the clipboard/argv attribution parser uses
 * (attribution-link.ts): base64url, 4-64 characters. Anything else is not one
 * of our links and is dropped before it reaches the renderer.
 *
 * No `electron` import (unit-testable).
 */

/** Invite and referral codes: base64url, as the API generates them. */
export const DEEP_LINK_CODE_RE = /^[A-Za-z0-9_-]{4,64}$/;

/** No real deep link is anywhere near this long. */
export const MAX_DEEP_LINK_LENGTH = 512;

/** The invite secret of `cipherline://invite/<code>#k=<secret>`: exactly `#k=` + 43 base64url characters, else null. */
export const INVITE_SECRET_FRAGMENT_RE = /^#k=([A-Za-z0-9_-]{43})$/;

function codeFor(url: unknown, host: 'invite' | 'ref'): string | null {
    if (typeof url !== 'string' || url.length > MAX_DEEP_LINK_LENGTH) return null;
    try {
        const u = new URL(url);
        if (u.protocol !== 'cipherline:') return null;
        if (u.host !== host) return null;
        // An invite may carry exactly one strictly formed `#k=` secret (it is dropped by parseInviteUrl's caller path
        // when malformed: a bad fragment makes the whole link not ours, as before). Nothing else may follow.
        if (u.search || u.username || u.password || u.port) return null;
        if (u.hash && !(host === 'invite' && INVITE_SECRET_FRAGMENT_RE.test(u.hash))) return null;
        const code = u.pathname.replace(/^\/+/, '').replace(/\/+$/, '').trim();
        return DEEP_LINK_CODE_RE.test(code) ? code : null;
    } catch {
        return null;
    }
}

/** `cipherline://invite/<CODE>` → the invite code, or null. */
export function parseInviteUrl(url: unknown): string | null {
    return codeFor(url, 'invite');
}

/** The `#k=` secret of a `cipherline://invite/...` link, or null. Never log the result. */
export function parseInviteSecretFromUrl(url: unknown): string | null {
    if (typeof url !== 'string' || url.length > MAX_DEEP_LINK_LENGTH || !parseInviteUrl(url)) return null;
    try { return INVITE_SECRET_FRAGMENT_RE.exec(new URL(url).hash)?.[1] ?? null; } catch { return null; }
}

/** `cipherline://ref/<CODE>` → the referral code (upper-cased), or null. */
export function parseReferralUrl(url: unknown): string | null {
    const code = codeFor(url, 'ref');
    return code ? code.toUpperCase() : null;
}

/** Discover page names: lower-case letters, digits and dashes, 3-32, no dash at either end (the API's slug rule). */
export const DISCOVER_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

/**
 * `cipherline://discover/<name>` → the listing's page name, or null. The website's /s/<name> "Open in Cipherline".
 * Opens that server's Discover preview; joining is still the person's click in the ordinary join dialog.
 */
export function parseDiscoverUrl(url: unknown): string | null {
    if (typeof url !== 'string' || url.length > MAX_DEEP_LINK_LENGTH) return null;
    try {
        const u = new URL(url);
        if (u.protocol !== 'cipherline:' || u.host !== 'discover') return null;
        if (u.search || u.hash || u.username || u.password || u.port) return null;
        const slug = u.pathname.replace(/^\/+/, '').replace(/\/+$/, '');
        return DISCOVER_SLUG_RE.test(slug) ? slug : null;
    } catch {
        return null;
    }
}

/**
 * Theme links carry a whole (small) theme in the fragment, so they get their
 * own, larger cap. A normalised theme encodes to at most ~520 characters
 * (src/theme/themeLink.ts THEME_LINK_CODE_MAX = 1024 is the renderer's cap).
 */
export const THEME_DEEP_LINK_CODE_MAX = 1024;
const THEME_DEEP_LINK_RE = /^cipherline:\/\/theme\/?#(clth1\.[A-Za-z0-9_-]+)$/i;
export const MAX_THEME_DEEP_LINK_LENGTH = 'cipherline://theme/#'.length + THEME_DEEP_LINK_CODE_MAX;

/**
 * `cipherline://theme#clth1.<code>` → the share code, or null. SHAPE ONLY
 * (prefix, base64url, length): main never decodes a theme. The renderer
 * decodes it with the import dialog's validator and shows a preview; nothing
 * is saved or applied without the user pressing Save.
 */
export function parseThemeDeepLink(url: unknown): string | null {
    if (typeof url !== 'string' || url.length > MAX_THEME_DEEP_LINK_LENGTH) return null;
    const m = THEME_DEEP_LINK_RE.exec(url);
    if (!m || m[1].length > THEME_DEEP_LINK_CODE_MAX) return null;
    // `clth1.` is case-sensitive in the code itself.
    return m[1].startsWith('clth1.') ? m[1] : null;
}

/**
 * The first `cipherline://` argument in a process argv (Windows/Linux pass the
 * URL as an argument on a protocol launch). Only an argument that is itself a
 * plausible URL is returned; switches are never interpreted here.
 */
export function extractDeepLinkFromArgv(argv: readonly unknown[]): string | null {
    for (const arg of argv) {
        if (typeof arg !== 'string') continue;
        if (!arg.startsWith('cipherline://')) continue;
        const max = /^cipherline:\/\/theme[/#]/i.test(arg) ? MAX_THEME_DEEP_LINK_LENGTH : MAX_DEEP_LINK_LENGTH;
        if (arg.length > max || /[\s"]/.test(arg)) continue;
        return arg;
    }
    return null;
}

/**
 * What `shell:open-external` hands to the OS: the PARSED href, so the string
 * that was validated is the string that is launched. https and mailto only.
 */
export function externalUrlToOpen(raw: unknown): string | null {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 8192) return null;
    let parsed: URL;
    try { parsed = new URL(raw); } catch { return null; }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:') return null;
    if (parsed.protocol === 'https:' && (parsed.username || parsed.password)) return null;
    return parsed.href;
}
