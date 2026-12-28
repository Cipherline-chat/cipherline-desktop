/**
 * Self-hosted apps (docs/plans/apps/hosting.md section 2): their files come from the maker's own server, which then sees
 * the member's internet address, so nothing is downloaded from it before they agreed. The yes is remembered per install
 * and hostname with the other consents. The platform host enforces the same: it downloads only from `approved_host`.
 */
import { miniappsStore } from '../store';
import type { InstallData } from '../runtime/installData';
import { hostTrustArgs } from './unreviewedRules';

/** The hostname a release is downloaded from, or null when Cipherline serves it (or the address is not one: the host refuses that). */
export function downloadHost(release: { host_url?: string | null }): string | null {
    if (!release.host_url) return null;
    try { return new URL(release.host_url).hostname.toLowerCase().replace(/\.+$/, '') || null; } catch { return null; }
}

export const hostConsentKey = (hostname: string): string => `host:${hostname}`;

/** May this release be fetched now without asking the member anything? */
export function downloadAllowed(installId: string, release: { host_url?: string | null }): boolean {
    const host = downloadHost(release);
    return !host || miniappsStore.hasConsent(installId, hostConsentKey(host));
}

/** `hostTrustArgs`, plus the hostname the member agreed to. */
export function downloadArgs(installId: string, d: InstallData): ReturnType<typeof hostTrustArgs> & { approved_host?: string } {
    const host = downloadHost(d.release);
    const args = hostTrustArgs(installId, d.me.trust);
    return host && miniappsStore.hasConsent(installId, hostConsentKey(host)) ? { ...args, approved_host: host } : args;
}
