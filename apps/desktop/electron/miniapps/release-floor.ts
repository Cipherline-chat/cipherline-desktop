/**
 * The newest release of an app this device has run, per install (contract §3.2, worklog 2026-12-14 gap 4).
 *
 * A signature says who made a release, not that it is the current one: every release ever signed stays correctly signed, so a server
 * could hand out an old one with a bug that was fixed since. This is the device's own memory of how far an install has come. An update
 * moves it up; nothing moves it down (going back to older code means publishing it under a higher version number).
 *
 *   <root>/release-floor.json   { "<install_id>": { app_id, version, signed_at } }   (at most 2000 entries, longest unused dropped)
 *
 * What it cannot do: a device that never ran the app knows nothing. A release with a security bug therefore also goes into the signed
 * revocation list (signing-chain.md section 4).
 */
import { MiniappHostError } from './errors';
import type { PinStorage } from './pins';

const INSTALL_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION_RE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const MAX_INSTALLS = 2000;

export interface ReleaseMark { app_id: string; version: string; signed_at: string }

/** Below 0 when `a` is older than `b`: by version, then by when it was signed. Null when a version is not x.y.z. */
export function compareReleases(a: ReleaseMark, b: ReleaseMark): number | null {
    const x = VERSION_RE.exec(a.version), y = VERSION_RE.exec(b.version);
    if (!x || !y) return null;
    for (let i = 1; i <= 3; i++) if (x[i] !== y[i]) return Number(x[i]) - Number(y[i]);
    return Math.sign(Date.parse(a.signed_at) - Date.parse(b.signed_at));
}

export class ReleaseFloor {
    private marks = new Map<string, ReleaseMark>();
    constructor(private readonly storage: PinStorage) {
        try {
            for (const [k, v] of Object.entries(JSON.parse(storage.read() ?? '{}') as Record<string, ReleaseMark>)) {
                if (INSTALL_RE.test(k) && v && typeof v.app_id === 'string' && VERSION_RE.test(v.version) && !Number.isNaN(Date.parse(v.signed_at))) {
                    this.marks.set(k.toLowerCase(), { app_id: v.app_id, version: v.version, signed_at: v.signed_at });
                }
            }
        } catch { /* unreadable file: start empty, like a new device */ }
    }

    /** For a release whose signature was already checked. Throws when this install ran a newer one, or another app. */
    check(installId: string, rel: ReleaseMark): void {
        if (!INSTALL_RE.test(installId)) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'install_id');
        const have = this.marks.get(installId.toLowerCase());
        if (!have) return;
        if (have.app_id !== rel.app_id) throw new MiniappHostError('MINIAPP_BAD_RELEASE', 'this install is a different app');
        const c = compareReleases(rel, have);
        if (c === null) throw new MiniappHostError('MINIAPP_BAD_RELEASE', 'version');
        if (c < 0) throw new MiniappHostError('MINIAPP_OLDER_RELEASE', `version ${rel.version}, but this device already ran ${have.version}`);
    }

    /** Once the release is complete on this device. */
    record(installId: string, rel: ReleaseMark): void {
        const id = installId.toLowerCase();
        const have = this.marks.get(id);
        if (!INSTALL_RE.test(id) || !VERSION_RE.test(rel.version) || (have && (compareReleases(rel, have) ?? -1) < 0)) return;
        this.marks.delete(id); // to the end: the one unused longest goes first
        this.marks.set(id, { app_id: rel.app_id, version: rel.version, signed_at: rel.signed_at });
        while (this.marks.size > MAX_INSTALLS) this.marks.delete(this.marks.keys().next().value as string);
        try { this.storage.write(JSON.stringify(Object.fromEntries(this.marks))); } catch { /* best effort: kept in memory until the app closes */ }
    }
}
