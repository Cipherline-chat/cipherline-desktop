/**
 * The page's spool of an outgoing local history transfer lives in the backup staging dir as `near-history-<ms>.enc` (plus `.partial`
 * while it is being written): the container sealed per record under the transfer key `K_xfer`. The page deletes it on every ordinary
 * exit, but a renderer that crashed or was reloaded mid-build never gets to. `K_xfer` dies with the session, so a leftover is
 * unreadable - but it is still hundreds of MB of dead weight, so main removes it when the page is lost and at start-up.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const SPOOL_NAME = /^near-history-\d+\.enc(\.partial)?$/;

export function isNearSpoolName(name: string): boolean {
    return SPOOL_NAME.test(name);
}

/** Delete leftover spool files in `dir`. Returns how many were removed. A file that cannot be removed (still open) is left for the next sweep. */
export async function sweepNearSpool(dir: string): Promise<number> {
    let names: string[];
    try { names = await fs.promises.readdir(dir); } catch { return 0; }
    let removed = 0;
    for (const name of names) {
        if (!isNearSpoolName(name)) continue;
        try { await fs.promises.unlink(path.join(dir, name)); removed++; } catch { /* busy or already gone */ }
    }
    return removed;
}
