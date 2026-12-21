import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { buildExport, clearLeftoverExport, feedChannelFor, releaseChannelOf, isNextHandoverUpdate, readAttempts, runHandover, validateRows, MAX_ATTEMPTS, type HandoverDeps } from './next-handover';

const rows = [{ k: 'cipherline_token', o: 'u1', b: 'AQIDBA==' }, { k: 'theme', o: null, b: 'BQY=' }];

describe('isNextHandoverUpdate', () => {
    const info = (urls: string[]) => ({ version: '0.1.50', path: urls[0], files: urls.map((url) => ({ url })) });
    it('only a Windows feed whose every file is a Next installer', () => {
        expect(isNextHandoverUpdate(info(['cipherline-next-0.1.50-setup.exe']), 'win32')).toBe(true);
        expect(isNextHandoverUpdate(info(['cipherline-next-0.1.50-setup.exe']), 'linux')).toBe(false);
        expect(isNextHandoverUpdate(info(['Cipherline-Setup-0.1.3.exe']), 'win32')).toBe(false);
        expect(isNextHandoverUpdate(info(['cipherline-next-0.1.50-setup.exe', 'Cipherline-Setup-0.1.3.exe']), 'win32')).toBe(false);
        expect(isNextHandoverUpdate(info(['../cipherline-next-0.1.50-setup.exe']), 'win32')).toBe(false);
        expect(isNextHandoverUpdate(info(['cipherline-next-0.2.5-86-setup.exe']), 'win32')).toBe(true);
        expect(isNextHandoverUpdate(info(['cipherline-next-0.2.5-beta-setup.exe']), 'win32')).toBe(false);
        expect(isNextHandoverUpdate(info(['cipherline-next-0.2.5-86-1-setup.exe']), 'win32')).toBe(false);
        expect(isNextHandoverUpdate({ files: [] }, 'win32')).toBe(false);
        expect(isNextHandoverUpdate(null, 'win32')).toBe(false);
    });
});

describe('validateRows / buildExport', () => {
    it('accepts well-formed rows, rejects the whole set on any bad one', () => {
        expect(validateRows(rows)).toEqual(rows);
        expect(validateRows([])).toEqual([]);
        for (const bad of [[{ k: '', o: null, b: 'AA==' }], [{ k: 'a', o: 3, b: 'AA==' }], [{ k: 'a', o: null, b: '%%' }], [{ k: 'a', o: null, b: 'AA==' }, { k: 'a', o: null, b: 'AA==' }], 'x', null]) {
            expect(validateRows(bad)).toBeNull();
        }
    });
    it('hashes the vault bytes exactly', () => {
        const vault = Buffer.from('{"a":1}');
        const e = JSON.parse(buildExport(rows, vault, 123));
        expect(e).toEqual({ v: 1, createdAt: 123, vaultSha256: createHash('sha256').update(vault).digest('hex'), rows });
        expect(JSON.parse(buildExport([], null, 1)).vaultSha256).toBeNull();
    });
    it('attempt counter tolerates garbage', () => {
        expect(readAttempts(null)).toBe(0);
        expect(readAttempts('nope')).toBe(0);
        expect(readAttempts('{"n":2}')).toBe(2);
        expect(readAttempts('{"n":-1}')).toBe(0);
    });
});

function deps(over: Partial<HandoverDeps> = {}) {
    const order: string[] = [];
    const d: HandoverDeps = {
        isBusy: () => false,
        collectRows: async () => { order.push('collect'); return rows; },
        destroyWindows: () => order.push('destroy'),
        flushVaultSync: () => order.push('flush'),
        readVaultSync: () => { order.push('readVault'); return Buffer.from('{}'); },
        readAttemptsSync: () => null,
        writeAttemptsSync: () => order.push('attempts'),
        writeExportSync: () => order.push('export'),
        removeExportSync: () => order.push('removeExport'),
        spawnInstaller: (f, a) => order.push(`spawn ${f} ${a.join(' ')}`),
        exit: () => order.push('exit'),
        now: () => 5,
        log: () => {},
        ...over,
    };
    return { d, order };
}

describe('runHandover', () => {
    it('collect → destroy → final flush → hash → export → installer /S /R → exit, in that order', async () => {
        const { d, order } = deps();
        expect(await runHandover('C:\\u\\next.exe', d)).toBe('started');
        expect(order).toEqual(['collect', 'destroy', 'flush', 'readVault', 'attempts', 'export', 'spawn C:\\u\\next.exe /S /R', 'exit']);
    });
    it('never cuts a call, before or after collecting', async () => {
        const a = deps({ isBusy: () => true });
        expect(await runHandover('x', a.d)).toBe('busy');
        expect(a.order).toEqual([]);
        let n = 0;
        const b = deps({ isBusy: () => n++ > 0 });
        expect(await runHandover('x', b.d)).toBe('busy');
        expect(b.order).toEqual(['collect']);
    });
    it('a page that does not answer, or answers garbage, leaves Electron running', async () => {
        const a = deps({ collectRows: async () => { throw new Error('timeout'); } });
        expect(await runHandover('x', a.d)).toBe('no_rows');
        expect(a.order).toEqual([]);
        const b = deps({ collectRows: async () => [{ k: '' }] });
        expect(await runHandover('x', b.d)).toBe('no_rows');
        expect(b.order).toEqual([]);
    });
    it('an installer that fails to start removes the export (no orphan for a later install to adopt)', async () => {
        const { d, order } = deps({ spawnInstaller: () => { throw new Error('ENOENT'); } });
        expect(await runHandover('x', d)).toBe('failed');
        expect(order).toContain('removeExport');
        expect(order).not.toContain('exit');
    });
    it('gives up after MAX_ATTEMPTS un-adopted tries', async () => {
        const { d, order } = deps({ readAttemptsSync: () => JSON.stringify({ n: MAX_ATTEMPTS }) });
        expect(await runHandover('x', d)).toBe('gave_up');
        expect(order).toEqual([]);
    });
    it('counts the attempt before the installer runs', async () => {
        const writes: string[] = [];
        const { d } = deps({ readAttemptsSync: () => '{"n":1}', writeAttemptsSync: (b) => writes.push(b) });
        await runHandover('x', d);
        expect(JSON.parse(writes[0]).n).toBe(2);
    });
});

describe('clearLeftoverExport', () => {
    it('removes an export found at startup and says so', () => {
        const removed: string[] = [];
        const log: string[] = [];
        expect(clearLeftoverExport({ exists: () => true, remove: () => { removed.push('x'); }, log: (m) => log.push(m) })).toBe(true);
        expect(removed).toHaveLength(1);
        expect(log[0]).toContain('leftover export');
    });
    it('does nothing when there is none, and never throws', () => {
        expect(clearLeftoverExport({ exists: () => false, remove: () => { throw new Error('no'); }, log: () => {} })).toBe(false);
        expect(clearLeftoverExport({ exists: () => { throw new Error('io'); }, remove: () => {}, log: () => {} })).toBe(false);
        const log: string[] = [];
        expect(clearLeftoverExport({ exists: () => true, remove: () => { throw new Error('locked'); }, log: (m) => log.push(m) })).toBe(false);
        expect(log[0]).toContain('locked');
    });
});

describe('feedChannelFor / releaseChannelOf (Windows-only move feed)', () => {
    it('Windows reads <channel>-next.yml; macOS and Linux keep their usual feed', () => {
        expect(feedChannelFor('latest', 'win32')).toBe('latest-next');
        expect(feedChannelFor('staging', 'win32')).toBe('staging-next');
        expect(feedChannelFor('latest', 'win32', false)).toBe('latest-next');
        // Only the move cohort reads the feed that names Cipherline Next.
        expect(feedChannelFor('latest', 'win32', true)).toBe('latest-move');
        expect(feedChannelFor('staging', 'win32', true)).toBe('staging-move');
        for (const p of ['darwin', 'linux']) expect(feedChannelFor('latest', p, true)).toBe('latest');
        for (const p of ['darwin', 'linux']) {
            expect(feedChannelFor('latest', p)).toBe('latest');
            expect(feedChannelFor('staging', p)).toBe('staging');
        }
    });
    it('maps every feed back to the release channel whose keys sign it', () => {
        expect(releaseChannelOf('latest-next')).toBe('latest');
        expect(releaseChannelOf('staging-next')).toBe('staging');
        expect(releaseChannelOf('latest-move')).toBe('latest');
        expect(releaseChannelOf('staging-move')).toBe('staging');
        expect(releaseChannelOf('staging')).toBe('staging');
        expect(releaseChannelOf('latest')).toBe('latest');
        expect(releaseChannelOf(null)).toBe('latest');
    });
});
