/**
 * Connected apps (apps-store plan 5.1): the https hosts an app may reach. Electron's copy of
 * `packages/shared/miniapps/domains.ts` (this folder does not import the shared package: it is compiled by
 * tsconfig.electron.json on its own). `domains.test.ts` runs the SHARED vectors, so the copies cannot drift.
 */
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const REFUSED_SUFFIXES = ['cipherline.chat', 'cipherline.app', 'localhost', 'local', 'internal', 'lan', 'home.arpa', 'onion', 'test', 'invalid', 'example'];
export const MAX_APP_DOMAINS = 8;

export function isValidAppDomain(d: unknown): d is string {
    if (typeof d !== 'string' || d.length === 0 || d.length > 253 || d !== d.toLowerCase()) return false;
    const host = d.startsWith('*.') ? d.slice(2) : d;
    const labels = host.split('.');
    if (labels.length < 2 || labels.length > 10) return false;
    if (labels.some((l) => !LABEL_RE.test(l))) return false;
    if (!/[a-z]/.test(labels[labels.length - 1])) return false;
    return !REFUSED_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

export function isValidDomainList(list: unknown): list is string[] {
    return Array.isArray(list) && list.length >= 1 && list.length <= MAX_APP_DOMAINS
        && list.every(isValidAppDomain) && new Set(list).size === list.length;
}

export function appDomainMatches(host: string, pattern: string): boolean {
    const h = host.toLowerCase().replace(/\.$/, '');
    if (pattern.startsWith('*.')) { const base = pattern.slice(1); return h.length > base.length && h.endsWith(base); }
    return h === pattern;
}

/** https only, default port, no credentials, host under one of the domains. */
export function appUrlAllowed(url: string, domains: readonly string[]): boolean {
    let u: URL;
    try { u = new URL(url); } catch { return false; }
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    if (u.port !== '' && u.port !== '443') return false;
    return domains.some((d) => appDomainMatches(u.hostname, d));
}

/** The domains a VERIFIED release may reach: [] for on-device apps. */
export function releaseDomains(manifest: Record<string, unknown>): string[] {
    return manifest.kind === 'connected' && isValidDomainList(manifest.domains) ? [...manifest.domains] : [];
}

/** CSP source list for the domains (`https://a.example.org https://*.cdn.example.org`). */
export const cspSources = (domains: readonly string[]): string => domains.map((d) => `https://${d}`).join(' ');
