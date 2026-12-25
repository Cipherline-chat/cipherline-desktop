/**
 * Pure frame policy (contract §4.3; security-review M2, M4). The Electron half that
 * wires these decisions to sessions and webContents is `frame-guards.ts`.
 */
import { CLAPP_SCHEME } from './clapp-handler';
import { appUrlAllowed } from './domains';

export function clappHostOf(url: string | undefined | null): string | null {
    if (!url) return null;
    try {
        const u = new URL(url);
        return u.protocol === `${CLAPP_SCHEME}:` ? u.hostname : null;
    } catch { return null; }
}

/**
 * M4: a request issued BY an app frame (its `frameUrl` is a clapp: document) may reach
 * only its own bundle host, or a `data:`/`blob:` URL (no network). Everything else —
 * http(s), ws(s), ftp, another clapp host, file, chrome-extension, devtools — is blocked
 * at the network layer, on top of the CSP the document carries.
 * Requests whose initiating frame is NOT an app frame are none of this policy's business.
 */
export function decideFrameRequest(facts: { url: string; frameUrl: string | undefined | null; domainsFor?: (host: string) => readonly string[] }): 'allow' | 'block' | 'not_app_frame' {
    const own = clappHostOf(facts.frameUrl);
    if (own === null) return 'not_app_frame';
    let u: URL;
    try { u = new URL(facts.url); } catch { return 'block'; }
    if (u.protocol === 'data:' || u.protocol === 'blob:') return 'allow';
    if (u.protocol === `${CLAPP_SCHEME}:` && u.hostname === own) return 'allow';
    // Connected apps (apps-store plan 5.1): https to the signed, approved domains of THIS frame's bundle, nothing else
    // (§34: `wss:` to the same hosts; never ws:, http: or another port). On-device apps have none, so this changes nothing for them (M4).
    const domains = facts.domainsFor?.(own) ?? [];
    if (domains.length && appUrlAllowed(u.protocol === 'wss:' ? `https:${u.href.slice(4)}` : facts.url, domains)) return 'allow';
    return 'block';
}

/** Permission requests from an app frame (or an opaque origin) are always denied. */
export function isAppFramePermissionRequest(facts: { requestingUrl?: string; securityOrigin?: string; embeddingOrigin?: string }): boolean {
    for (const s of [facts.requestingUrl, facts.securityOrigin]) {
        if (clappHostOf(s) !== null) return true;
        if (s === 'null') return true; // an opaque (sandboxed) origin serialises as "null"
    }
    return false;
}

export type FrameNavDecision = { action: 'allow' } | { action: 'block'; destroy: boolean; reason: 'left_page' };

/**
 * `will-frame-navigate` for an app frame. The ONE navigation allowed is the host loading
 * the entry document into a frame that has no document yet. A frame that is already at a
 * clapp: URL and navigates again (to anything, including its own bundle) is destroyed.
 * A top-level (main frame) navigation initiated by a clapp: frame is blocked too.
 */
export function decideFrameNavigation(facts: { url: string; frameUrl: string | undefined | null; initiatorUrl: string | undefined | null; isMainFrame: boolean }): FrameNavDecision {
    const frameIsApp = clappHostOf(facts.frameUrl) !== null;
    const initiatorIsApp = clappHostOf(facts.initiatorUrl) !== null;
    if (facts.isMainFrame) return initiatorIsApp ? { action: 'block', destroy: true, reason: 'left_page' } : { action: 'allow' };
    if (frameIsApp || initiatorIsApp) return { action: 'block', destroy: true, reason: 'left_page' };
    return { action: 'allow' };
}
