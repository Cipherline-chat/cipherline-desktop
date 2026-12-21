/**
 * Connected apps (apps-store plan 5.1; contract §13): the exact hosts an app may reach. Same rules in the API (upload
 * and install), Electron (`electron/miniapps/domains.ts`) and Next (`src/miniapps/domains.rs`); the shared vectors in
 * `vectors/domains-v1.json` keep the three in step.
 *
 * A domain is a lower-case host name: 2-10 labels of [a-z0-9-] (no leading or trailing hyphen), a letter in the last
 * label (so no IP addresses), at most 253 characters, and optionally ONE leading `*.` that covers sub-domains only
 * (never the bare name, and never fewer than two labels after it: `*.com` is refused). Always https (the hosts build
 * `https://<host>` sources; no scheme, port or path in the manifest). Cipherline's own names and local names are refused.
 */
export const MAX_APP_DOMAINS = 8;

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** Names an outside app may never list: ours (the API, website, media) and local or private names. */
const REFUSED_SUFFIXES = ['cipherline.chat', 'cipherline.app', 'localhost', 'local', 'internal', 'lan', 'home.arpa', 'onion', 'test', 'invalid', 'example'];

export function appDomainError(d: unknown): string | null {
    if (typeof d !== 'string' || d.length === 0 || d.length > 253) return 'must be a host name of 1-253 characters';
    if (d !== d.toLowerCase()) return 'must be lower case';
    const wild = d.startsWith('*.');
    const host = wild ? d.slice(2) : d;
    const labels = host.split('.');
    if (labels.length < 2 || labels.length > 10) return 'needs 2-10 labels (e.g. quiz.example.com)';
    if (labels.some((l) => !LABEL_RE.test(l))) return 'labels may use a-z, 0-9 and inner hyphens only';
    if (!/[a-z]/.test(labels[labels.length - 1])) return 'IP addresses are not allowed';
    for (const s of REFUSED_SUFFIXES) if (host === s || host.endsWith(`.${s}`)) return 'this name is not allowed';
    return null;
}

/** Errors for a whole `domains` list (empty = fine). Connected apps need at least one. */
export function appDomainsErrors(list: unknown): string[] {
    if (!Array.isArray(list) || list.length < 1 || list.length > MAX_APP_DOMAINS) return [`domains: 1-${MAX_APP_DOMAINS} host names`];
    const errs: string[] = [];
    const seen = new Set<string>();
    for (const d of list) {
        const e = appDomainError(d);
        if (e) errs.push(`domains: "${String(d).slice(0, 60)}" ${e}`);
        else if (seen.has(d as string)) errs.push(`domains: "${d}" listed twice`);
        else seen.add(d as string);
    }
    return errs;
}

/** Does `host` (a URL's lower-cased hostname) fall under the pattern? `*.x.com` matches `a.x.com`, never `x.com`. */
export function appDomainMatches(host: string, pattern: string): boolean {
    const h = host.toLowerCase().replace(/\.$/, '');
    if (pattern.startsWith('*.')) {
        const base = pattern.slice(1); // ".x.com"
        return h.length > base.length && h.endsWith(base);
    }
    return h === pattern;
}

/** True when an https URL may be reached by an app that declared `domains`. Anything not https is refused. */
export function appUrlAllowed(url: string, domains: readonly string[]): boolean {
    let u: URL;
    try { u = new URL(url); } catch { return false; }
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    if (u.port !== '' && u.port !== '443') return false;
    return domains.some((d) => appDomainMatches(u.hostname, d));
}

/** Domains in `next` that `approved` does not cover: a new one needs an admin yes again (plan 5.1). */
export function newDomains(approved: readonly string[], next: readonly string[]): string[] {
    const a = new Set(approved);
    return next.filter((d) => !a.has(d));
}
