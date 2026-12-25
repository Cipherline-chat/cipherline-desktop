/**
 * The system's "from the internet" mark on a file this process wrote itself (contract §32). Chat downloads go through
 * Chromium's download manager, which marks them there; a file streamed by the main process never passes it, so the mark is
 * set here. Linux has no such mark.
 */
import { execFile } from 'node:child_process';
import { promises as fsp } from 'node:fs';

export interface MarkDeps {
    platform: NodeJS.Platform;
    write: (path: string, data: string) => Promise<void>;
    run: (cmd: string, args: string[]) => Promise<void>;
}

const real: MarkDeps = {
    platform: process.platform,
    write: (p, d) => fsp.writeFile(p, d),
    run: (cmd, args) => new Promise((ok, bad) => execFile(cmd, args, { timeout: 10_000 }, (e) => (e ? bad(e) : ok()))),
};

/** Best effort: a disk that keeps no such mark (FAT, some network shares) must not lose the download. */
export async function markFromInternet(file: string, d: MarkDeps = real): Promise<void> {
    try {
        if (d.platform === 'win32') await d.write(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
        else if (d.platform === 'darwin') {
            await d.run('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0081;${Math.floor(Date.now() / 1000).toString(16)};Cipherline;`, file]);
        }
    } catch { /* keep the file */ }
}
