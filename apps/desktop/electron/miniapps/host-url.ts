/**
 * The address a self-hosted app's files are downloaded from (docs/plans/apps/hosting.md section 1). The API applies these
 * rules at submission; the host applies them again, because `host_url` is not part of the signed release record.
 * Cipherline Next's twin: `apps/desktop-host/src/miniapps/maker.rs` (same cases in both tests).
 */
import { isIP } from 'node:net';

export const HOST_URL_MAX = 300;

/** `base` has no trailing slash; `hostname` is what the member is shown and what their yes is remembered under. */
export interface HostUrl { base: string; hostname: string }

export function parseHostUrl(v: unknown): HostUrl | null {
    if (typeof v !== 'string' || v.length > HOST_URL_MAX || !/^https:\/\//i.test(v)) return null;
    // Refused as written, before a parser can quietly repair or drop any of it.
    if (/[\u0000- \u007f\\?#]/.test(v) || v.slice(8).split('/')[0].includes('@')) return null;
    let u: URL;
    try { u = new URL(v); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    const hostname = u.hostname.toLowerCase().replace(/\.+$/, '');
    if (!hostname || hostname.startsWith('[') || isIP(hostname)) return null;
    if (hostname === 'localhost' || /\.(localhost|local|internal)$/.test(hostname)) return null;
    if (hostname === 'cipherline.chat' || hostname.endsWith('.cipherline.chat')) return null;
    return { base: `${u.origin}${u.pathname}`.replace(/\/+$/, ''), hostname };
}
