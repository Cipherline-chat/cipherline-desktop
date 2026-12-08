import { describe, it, expect } from 'vitest';
import * as os from 'os';
import {
    isUncPath, parseLinuxMountinfo, parseMacMount, classifyByMounts, classifyWindowsDriveType, classifyLocation,
    measureWriteSpeed, isNetworkFsType,
} from './storage-network';

const MOUNTINFO = `25 30 0:23 / /sys rw,nosuid shared:7 - sysfs sysfs rw
30 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw
41 30 0:40 / /mnt/nas rw,relatime shared:20 - nfs4 nas:/export rw,vers=4.2
42 30 0:41 / /mnt/My\\040Share rw,relatime shared:21 - cifs //srv/share rw
43 30 0:42 / /home/u/remote rw,nosuid shared:22 - fuse.sshfs u@host:/ rw
44 30 8:17 / /media/u/USB rw shared:23 - vfat /dev/sdb1 rw
45 30 0:43 / /run/user/1000/gvfs rw shared:24 - fuse.gvfsd-fuse gvfsd-fuse rw`;

describe('Linux mountinfo', () => {
    const mounts = parseLinuxMountinfo(MOUNTINFO);
    it.each([
        ['/home/u/Documents', 'local', 'ext4'],
        ['/mnt/nas/data', 'network', 'nfs4'],
        ['/mnt/nas', 'network', 'nfs4'],
        ['/mnt/My Share/x', 'network', 'cifs'],
        ['/home/u/remote/x', 'network', 'fuse.sshfs'],
        ['/media/u/USB/x', 'local', 'vfat'],
        ['/run/user/1000/gvfs/smb-share:server=x', 'network', 'fuse.gvfsd-fuse'],
        ['/mnt/nasty', 'local', 'ext4'], // shares a prefix with /mnt/nas, is not inside it
    ])('%s → %s (%s)', (p, kind, fsType) => {
        expect(classifyByMounts(p, mounts)).toEqual({ kind, fsType });
    });
});

describe('macOS mount', () => {
    const out = `/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
//u@nas._smb._tcp.local/home on /Volumes/home (smbfs, nodev, nosuid, mounted by u)
nas:/export on /Volumes/export (nfs, nodev, nosuid, mounted by u)
/dev/disk4s1 on /Volumes/T7 (exfat, local, nodev, nosuid, noowners, noatime, mounted by u)`;
    const mounts = parseMacMount(out);
    it('classifies smbfs / nfs as network, apfs / exfat as local', () => {
        expect(classifyByMounts('/Volumes/home/Cipher', mounts)).toEqual({ kind: 'network', fsType: 'smbfs' });
        expect(classifyByMounts('/Volumes/export', mounts)).toEqual({ kind: 'network', fsType: 'nfs' });
        expect(classifyByMounts('/Volumes/T7/x', mounts)).toEqual({ kind: 'local', fsType: 'exfat' });
        expect(classifyByMounts('/Users/u', mounts)).toEqual({ kind: 'local', fsType: 'apfs' });
    });
});

describe('Windows', () => {
    it('UNC paths are network; device paths are not', () => {
        expect(isUncPath('\\\\nas\\share')).toBe(true);
        expect(isUncPath('\\\\nas\\share\\sub')).toBe(true);
        expect(isUncPath('//nas/share')).toBe(true);
        expect(isUncPath('\\\\?\\UNC\\nas\\share')).toBe(true);
        expect(isUncPath('\\\\?\\C:\\x')).toBe(false);
        expect(isUncPath('\\\\.\\PhysicalDrive0')).toBe(false);
        expect(isUncPath('C:\\Users')).toBe(false);
        expect(isUncPath('\\\\nas')).toBe(false);
    });
    it('drive types', () => {
        expect(classifyWindowsDriveType(4).kind).toBe('network');
        expect(classifyWindowsDriveType(2).kind).toBe('removable');
        expect(classifyWindowsDriveType(3).kind).toBe('local');
        expect(classifyWindowsDriveType(0).kind).toBe('unknown');
    });
    it('a mapped drive is asked about by letter only, and a UNC path never runs anything', async () => {
        const calls: string[][] = [];
        const run = async (_c: string, args: string[]) => { calls.push(args); return '4\r\n'; };
        expect(await classifyLocation('Z:\\Data', 'win32', { run })).toEqual({ kind: 'network', fsType: 'network drive' });
        expect(calls[0].join(' ')).toContain("DeviceID='Z:'");
        expect(await classifyLocation('\\\\nas\\share', 'win32', { run })).toEqual({ kind: 'network', fsType: 'network share' });
        expect(calls).toHaveLength(1);
    });
    it('a failed probe is unknown, never local', async () => {
        const run = async () => { throw new Error('powershell missing'); };
        expect(await classifyLocation('D:\\', 'win32', { run })).toEqual({ kind: 'unknown', fsType: null });
        expect(await classifyLocation('/x', 'linux', { readFile: async () => { throw new Error('no proc'); } })).toEqual({ kind: 'unknown', fsType: null });
    });
});

describe('misc', () => {
    it('isNetworkFsType', () => {
        expect(isNetworkFsType('NFS')).toBe(true);
        expect(isNetworkFsType('nfs4')).toBe(true);
        expect(isNetworkFsType('ext4')).toBe(false);
        expect(isNetworkFsType('ntfs')).toBe(false);
    });
    it('measureWriteSpeed writes, reads back, cleans up; an unwritable folder is null', async () => {
        const mbps = await measureWriteSpeed(os.tmpdir(), 256 * 1024);
        expect(mbps).not.toBeNull();
        expect(mbps!).toBeGreaterThan(0);
        expect(await measureWriteSpeed('/definitely/not/here', 1024)).toBeNull();
    });
});
