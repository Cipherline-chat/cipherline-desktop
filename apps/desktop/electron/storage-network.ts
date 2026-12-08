/**
 * Is a folder on a network share (or a removable drive)? Used before a storage
 * move so the user is warned that history on a share can be slow and
 * disappears when the share does. See docs/plans/desktop-storage-location.md §6.
 *
 * The parsers are pure; `classifyLocation` wires them to the platform. A probe
 * that fails says 'unknown' — never 'local' — so the generic warning still shows.
 *
 * No `electron` import (storage-network.test.ts).
 */
import * as nodeFs from 'fs';
import * as nodePath from 'path';
import { execFile } from 'child_process';

export type LocationKind = 'local' | 'network' | 'removable' | 'unknown';

export interface LocationClass {
    kind: LocationKind;
    /** Filesystem / drive type as the OS reports it, for the UI ("smbfs", "nfs4", "network drive"). */
    fsType: string | null;
}

/** Linux / macOS filesystem types that are network filesystems. */
const NETWORK_FS = new Set([
    'nfs', 'nfs4', 'cifs', 'smb3', 'smbfs', 'smb', 'afpfs', 'webdav', 'davfs', 'ncpfs',
    '9p', 'afs', 'ceph', 'glusterfs', 'lustre', 'gpfs', 'beegfs', 'orangefs',
    'fuse.sshfs', 'sshfs', 'fuse.rclone', 'fuse.gvfsd-fuse', 'fuse.glusterfs', 'fuse.ceph', 'fuse.s3fs',
    'fuse.davfs', 'fuse.smbnetfs', 'fuse.curlftpfs',
]);

export function isNetworkFsType(t: string): boolean {
    const x = t.toLowerCase();
    return NETWORK_FS.has(x) || x.startsWith('nfs');
}

/** Windows: `\\server\share\...`, `//server/share`, `\\?\UNC\server\share`. Not `\\?\C:\` or `\\.\`. */
export function isUncPath(p: string): boolean {
    if (/^\\\\\?\\UNC\\/i.test(p)) return true;
    if (/^\\\\[?.]\\/.test(p)) return false;
    return /^(\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(p);
}

/** Decode mountinfo's octal escapes (`\040` = space). */
function unescapeMount(s: string): string {
    return s.replace(/\\([0-7]{3})/g, (_m, o) => String.fromCharCode(parseInt(o, 8)));
}

function longestPrefix<T extends { mountPoint: string }>(p: string, mounts: T[]): T | null {
    let best: T | null = null;
    for (const m of mounts) {
        const mp = m.mountPoint;
        const inside = p === mp || mp === '/' || p.startsWith(mp.endsWith('/') ? mp : `${mp}/`);
        if (inside && (!best || mp.length > best.mountPoint.length)) best = m;
    }
    return best;
}

/** Linux `/proc/self/mountinfo`: `id parent maj:min root MOUNTPOINT opts [optional...] - FSTYPE source superopts`. */
export function parseLinuxMountinfo(text: string): { mountPoint: string; fsType: string }[] {
    const out: { mountPoint: string; fsType: string }[] = [];
    for (const line of text.split('\n')) {
        const parts = line.trim().split(' ');
        const dash = parts.indexOf('-');
        if (parts.length < 7 || dash < 6 || dash + 1 >= parts.length) continue;
        out.push({ mountPoint: unescapeMount(parts[4]), fsType: parts[dash + 1] });
    }
    return out;
}

/** macOS `mount`: `//user@host/share on /Volumes/share (smbfs, nodev, nosuid, mounted by me)`. */
export function parseMacMount(text: string): { mountPoint: string; fsType: string }[] {
    const out: { mountPoint: string; fsType: string }[] = [];
    for (const line of text.split('\n')) {
        const m = / on (.+) \(([^,)]+)/.exec(line);
        if (m) out.push({ mountPoint: m[1], fsType: m[2].trim() });
    }
    return out;
}

export function classifyByMounts(p: string, mounts: { mountPoint: string; fsType: string }[]): LocationClass {
    const m = longestPrefix(p, mounts);
    if (!m) return { kind: 'unknown', fsType: null };
    return { kind: isNetworkFsType(m.fsType) ? 'network' : 'local', fsType: m.fsType };
}

/** Win32_LogicalDisk.DriveType: 2 removable, 3 local, 4 network, 5 optical, 6 RAM disk. */
export function classifyWindowsDriveType(code: number): LocationClass {
    switch (code) {
        case 4: return { kind: 'network', fsType: 'network drive' };
        case 2: return { kind: 'removable', fsType: 'removable drive' };
        case 3: case 6: return { kind: 'local', fsType: 'local disk' };
        case 5: return { kind: 'removable', fsType: 'optical drive' };
        default: return { kind: 'unknown', fsType: null };
    }
}

export interface ClassifyDeps {
    readFile?: (p: string) => Promise<string>;
    run?: (cmd: string, args: string[], timeoutMs: number) => Promise<string>;
    realpath?: (p: string) => Promise<string>;
}

function runDefault(cmd: string, args: string[], timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
            if (err) reject(err); else resolve(String(stdout));
        });
    });
}

/** Classify the folder at `p` (it, or its nearest existing parent, must exist). */
export async function classifyLocation(p: string, platform: NodeJS.Platform, deps: ClassifyDeps = {}): Promise<LocationClass> {
    const run = deps.run ?? runDefault;
    const readFile = deps.readFile ?? ((f: string) => nodeFs.promises.readFile(f, 'utf8'));
    const realpath = deps.realpath ?? ((f: string) => nodeFs.promises.realpath(f));
    try {
        if (platform === 'win32') {
            if (isUncPath(p)) return { kind: 'network', fsType: 'network share' };
            const drive = /^([A-Za-z]):/.exec(p)?.[1];
            if (!drive) return { kind: 'unknown', fsType: null };
            // The drive letter is a single validated char: no injection into the filter.
            const out = await run('powershell.exe', [
                '-NoProfile', '-NonInteractive', '-Command',
                `(Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive.toUpperCase()}:'").DriveType`,
            ], 8000);
            const code = parseInt(out.trim(), 10);
            return Number.isFinite(code) ? classifyWindowsDriveType(code) : { kind: 'unknown', fsType: null };
        }
        const real = await realpath(p).catch(() => nodePath.resolve(p));
        if (platform === 'linux') return classifyByMounts(real, parseLinuxMountinfo(await readFile('/proc/self/mountinfo')));
        if (platform === 'darwin') return classifyByMounts(real, parseMacMount(await run('/sbin/mount', [], 5000)));
    } catch {
        /* fall through */
    }
    return { kind: 'unknown', fsType: null };
}

/** Below this a location is called slow, whatever its type says. */
export const SLOW_WRITE_MBPS = 20;

/**
 * Write 4 MiB + fsync into `dir`, read it back, delete it. Returns MB/s, or
 * null if the probe could not run. Also proves the folder is writable.
 */
export async function measureWriteSpeed(dir: string, bytes = 4 * 1024 * 1024, now: () => number = () => performance.now()): Promise<number | null> {
    const file = nodePath.join(dir, `.cipherline-probe-${process.pid}-${Date.now()}`);
    const buf = Buffer.alloc(bytes, 0x5a);
    const t0 = now();
    try {
        const fh = await nodeFs.promises.open(file, 'wx', 0o600);
        try {
            await fh.write(buf, 0, bytes, 0);
            await fh.sync();
        } finally {
            await fh.close();
        }
        const back = await nodeFs.promises.readFile(file);
        if (back.length !== bytes) return null;
        const secs = Math.max((now() - t0) / 1000, 0.001);
        return (bytes / (1024 * 1024)) / secs;
    } catch {
        return null;
    } finally {
        await nodeFs.promises.rm(file, { force: true }).catch(() => {});
    }
}
