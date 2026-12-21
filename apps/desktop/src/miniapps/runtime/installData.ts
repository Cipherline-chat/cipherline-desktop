/**
 * What the host needs before it can draw an app view: this member's view of the install (`/installs/:id/me`) and the
 * release's manifest (`/releases/:id`). Cached per install for the session; dropped on `actions.changed`-style
 * pushes (`invalidateInstall`) and on the kill switch.
 */
import { miniappsApi, MiniappsApiError, type InstallMe, type ReleaseRecord } from '../api';

export interface InstallData { me: InstallMe; release: ReleaseRecord }

const cache = new Map<string, Promise<InstallData>>();
/** The settled values of `cache`, for synchronous reads (a context menu deciding whether to offer App settings). */
const settled = new Map<string, InstallData>();

/** This member's view of the install if it is already loaded, else null. Never fetches. */
export function peekInstall(installId: string): InstallData | null {
    return settled.get(installId) ?? null;
}
const releases = new Map<string, Promise<ReleaseRecord>>();

export function loadInstall(token: string, installId: string): Promise<InstallData> {
    let p = cache.get(installId);
    if (!p) {
        p = (async () => {
            const me = await miniappsApi.me(token, installId);
            let r = releases.get(me.release_id);
            if (!r) { r = miniappsApi.release(token, me.release_id); releases.set(me.release_id, r); }
            const release = await r.catch(e => { releases.delete(me.release_id); throw e; });
            if (release.app_id !== me.app_id) throw new MiniappsApiError('MINIAPP_RELEASE_MISMATCH', null);
            return { me, release };
        })();
        cache.set(installId, p);
        const mine = p;
        p.then(d => { if (cache.get(installId) === mine) settled.set(installId, d); }, () => cache.delete(installId));
    }
    return p;
}

export function invalidateInstall(installId?: string): void {
    if (installId) { cache.delete(installId); settled.delete(installId); } else { cache.clear(); settled.clear(); }
}
