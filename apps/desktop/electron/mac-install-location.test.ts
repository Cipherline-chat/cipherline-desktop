import { describe, it, expect } from 'vitest';
import { bundlePathOf, checkMacInstallLocation, macInstallProblemText } from './mac-install-location';

const exe = (b: string) => `${b}/Contents/MacOS/Cipherline`;
const writable = () => true;

describe('mac install location', () => {
    it('finds the bundle', () => {
        expect(bundlePathOf(exe('/Applications/Cipherline.app'))).toBe('/Applications/Cipherline.app');
        expect(bundlePathOf('/usr/bin/node')).toBeNull();
    });
    it('Applications is fine', () => {
        expect(checkMacInstallLocation({ exePath: exe('/Applications/Cipherline.app'), isWritable: writable })).toEqual({ ok: true });
    });
    it('~/Applications is fine', () => {
        expect(checkMacInstallLocation({ exePath: exe('/Users/a/Applications/Cipherline.app'), isWritable: writable }).ok).toBe(true);
    });
    it('dev run (no .app) is left alone', () => {
        expect(checkMacInstallLocation({ exePath: '/x/node_modules/electron/dist/electron', isWritable: () => false }).ok).toBe(true);
    });
    it('a mounted disk image is refused', () => {
        const r = checkMacInstallLocation({ exePath: exe('/Volumes/Cipherline 0.1.11/Cipherline.app'), isWritable: writable });
        expect(r).toMatchObject({ ok: false, problem: 'disk-image' });
    });
    it('an App Translocation copy is refused', () => {
        const r = checkMacInstallLocation({ exePath: exe('/private/var/folders/ab/xyz/AppTranslocation/1234/d/Cipherline.app'), isWritable: writable });
        expect(r).toMatchObject({ ok: false, problem: 'translocated' });
    });
    it('a read-only parent folder is refused', () => {
        const r = checkMacInstallLocation({ exePath: exe('/Applications/Cipherline.app'), isWritable: (p) => p !== '/Applications' });
        expect(r).toMatchObject({ ok: false, problem: 'not-writable' });
    });
    it('a read-only bundle is refused', () => {
        const r = checkMacInstallLocation({ exePath: exe('/Applications/Cipherline.app'), isWritable: (p) => p === '/Applications' });
        expect(r).toMatchObject({ ok: false, problem: 'not-writable' });
    });
    it('dialog text carries no path', () => {
        for (const p of ['disk-image', 'translocated', 'not-writable'] as const) {
            expect(JSON.stringify(macInstallProblemText(p))).not.toMatch(/\/Users|\/Volumes/);
        }
    });
});

describe('coordinator refuses an install the OS cannot apply', () => {
    it('no marker written, no hand-over, reason=location', async () => {
        const { UpdateInstallCoordinator } = await import('./update-install');
        const files = new Map<string, string>();
        const calls: string[] = [];
        const c = new UpdateInstallCoordinator({
            appVersion: () => '0.1.11', now: () => 1, uptimeMs: () => 1000, inCall: () => false, isQuitting: () => false,
            fs: {
                readFileSync: (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p)!; },
                writeFileSync: (p: string, d: string) => { files.set(p, d); },
                unlinkSync: (p: string) => { files.delete(p); },
            } as never,
            attemptPath: () => '/ud/a.json',
            beginQuit: () => calls.push('beginQuit'), markInstallRequested: () => calls.push('mark'),
            showInstallingUi: () => calls.push('ui'), quitAndInstall: () => calls.push('qai'),
            defer: (fn) => fn(), onInstallStalled: () => calls.push('stalled'),
            installBlocked: () => true,
            log: () => {}, record: () => {},
        });
        expect(c.onUpdateDownloaded({ version: '0.1.12' }, true)).toEqual({ install: false, reason: 'location' });
        expect(files.size).toBe(0);
        expect(calls).toEqual([]);
    });
});
