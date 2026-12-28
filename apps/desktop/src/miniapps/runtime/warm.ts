/**
 * Gets an app ready while the member points at its row, so the click only has to open it: this member's view of the
 * install, the manifest, and the bundle on disk (verified exactly as at open time). No frame is made and nothing of the
 * app runs. A "Not reviewed" app is left alone, and so is a self-hosted one the member has not agreed to download:
 * nothing of either is fetched before the member chooses to open it.
 */
import { miniappsHost } from '../host';
import { appRunsOnDesktop } from '../platforms';
import { downloadAllowed, downloadArgs } from '../ui/hostConsentRules';
import { loadInstall } from './installData';

export function warmApp(token: string, installId: string): void {
    const host = miniappsHost();
    if (!host?.warm) return;
    loadInstall(token, installId)
        .then(async (d) => {
            if (!appRunsOnDesktop(d.release.manifest.platforms) || d.me.trust?.tier === 'unreviewed') return;
            // Nothing is fetched from a maker's server before the member agreed to it.
            if (!downloadAllowed(installId, d.release)) return;
            await host.warm!({ release_id: d.me.release_id, token, trust: downloadArgs(installId, d) });
        })
        .catch(() => { /* the click tries again and says what went wrong */ });
}
