/**
 * Not reviewed apps (apps-store S5, plan §5.1-5.2): the small rules the screens share, kept free of React so they are
 * tested on their own. The server enforces every one of these again (owner switch, adults-only, pinned key, domains);
 * what lives here only decides what to SHOW.
 */
import { Miniapps } from '@cipherline/shared';
import type { InstallTrust } from '../api';

/** Install link tokens, as the API accepts them (`miniapp_install_links.token`). */
const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{22,64}$/;

/**
 * The token of an app install link a member pasted: a bare token, or any link whose last path segment is one
 * (`https://cipherline.chat/app/<token>`, `cipherline://app/<token>`). Query strings and fragments are ignored.
 * Null when it is not one.
 */
export function parseAppLinkToken(input: string): string | null {
    const s = input.trim();
    if (LINK_TOKEN_RE.test(s)) return s;
    if (s.length > 512) return null;
    // An app link (contract §9.5: `/app/<install id>#o=…&t=…`) opens an installed app; it is not an install link.
    if (Miniapps.parseAppLink(s)) return null;
    const noTail = s.split(/[?#]/)[0].replace(/\/+$/, '');
    if (!/^(https?:\/\/|cipherline:\/\/)/i.test(noTail)) return null;
    const last = noTail.slice(noTail.lastIndexOf('/') + 1);
    return LINK_TOKEN_RE.test(last) ? last : null;
}

/** API refusals that mean "you may not open this here" (draw "Ask a server admin", never a retry). */
export const TRUST_BLOCK_CODES = ['MINIAPP_UNREVIEWED_OFF', 'MINIAPP_ADULTS_ONLY', 'MINIAPP_KEY_CHANGED'] as const;
export const isTrustBlock = (code: string | null | undefined): boolean => !!code && (TRUST_BLOCK_CODES as readonly string[]).includes(code);

/** Short, stable digest of a domain list (order does not matter). Not security: it only keys a remembered "yes". */
export function domainsDigest(domains: readonly string[]): string {
    let h = 0x811c9dc5;
    for (const ch of [...domains].sort().join(',')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
}

/**
 * What the member's "Open app" answer is remembered under (plan §5.2): adults once per app (again only if the
 * websites it reaches change), members under 18 or of unknown age for every new version too. Null = no warning
 * (a Cipherline or reviewed app).
 */
export function firstOpenConsent(trust: InstallTrust | null | undefined, releaseId: string): string | null {
    if (!trust || trust.tier !== 'unreviewed') return null;
    const d = domainsDigest(trust.approved_domains ?? []);
    return trust.viewer_adult === true ? `unreviewed:d=${d}` : `unreviewed:v=${releaseId}:d=${d}`;
}

/**
 * What the platform host verifies the release with: always the install (it remembers the newest version each one ran and refuses an older
 * one), for a Not reviewed app the developer key pinned for it, for a connected app the approved websites.
 */
export function hostTrustArgs(installId: string, trust: InstallTrust | null | undefined): { developer_key?: string; install_id: string; approved_domains?: string[] } {
    const out: { developer_key?: string; install_id: string; approved_domains?: string[] } = { install_id: installId };
    if (!trust) return out;
    if (trust.tier === 'unreviewed' && trust.developer_key) out.developer_key = trust.developer_key;
    if (trust.kind === 'connected') out.approved_domains = [...(trust.approved_domains ?? [])];
    return out;
}

/** Websites a waiting version reaches that the install has not approved yet (its admin must approve them by name). */
export function newDomainsOf(approved: readonly string[], manifest: { kind?: unknown; domains?: unknown }): string[] {
    if (manifest.kind !== 'connected' || !Array.isArray(manifest.domains)) return [];
    return manifest.domains.filter((d): d is string => typeof d === 'string' && !approved.includes(d));
}
