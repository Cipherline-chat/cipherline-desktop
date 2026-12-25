/**
 * §32.7 with real files in a temporary folder: names, limits, collisions, links, stopping half way, a full disk, a renderer
 * that lies about sizes, and a second frame that tries to use the job.
 */
import { EventEmitter } from 'node:events';
import { existsSync, promises as fsp, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Miniapps } from '@cipherline/shared';
import { registerFilesIpc } from './ipc';
import { SaveMany, type SaveFs } from './saveMany';
import { realTransferDeps } from './transfer';
import type { MiniappRelease } from '../release';

let root = '';
let dir = '';
beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'cl-many-'));
    dir = path.join(root, 'chosen');
    await fsp.mkdir(dir);
});
afterEach(async () => { await fsp.chmod(dir, 0o755).catch(() => {}); await fsp.rm(root, { recursive: true, force: true }); });

const MB = 1024 * 1024;
const bytes = (s: string) => new TextEncoder().encode(s);
const list = () => fsp.readdir(dir).then((n) => n.sort());
const journal = () => path.join(root, 'half.json');

function setup(o: { fs?: Partial<SaveFs>; folder?: () => Promise<string | null> } = {}) {
    const handlers = new Map<string, (e: unknown, a: unknown) => unknown>();
    const sender = Object.assign(new EventEmitter(), { id: 7, send: vi.fn() });
    const releaseOf = (id: string) => ({ release_id: id, manifest: { id: 'cl.t', name: 'T', version: '1', entry: 'i', manifest_version: 1, kind: 'on_device', capabilities: [] } }) as unknown as MiniappRelease;
    const showFolder = vi.fn(o.folder ?? (async () => dir));
    const marked: string[] = [];
    const reg = registerFilesIpc({ handle: (c, f) => handlers.set(c, f as never) }, {
        releaseFor: (wc, id) => (wc === 7 ? releaseOf(id) : null), isRevoked: () => false, showOpen: async () => [], showSave: async () => null,
        showFolder, saveJournal: journal(), saveFs: o.fs,
        transfer: realTransferDeps(async () => {}),
        mark: async (f) => { marked.push(f); },
    });
    const frame = { owner: 'own-1', release_id: 'rel-1', install_id: 'inst-1' };
    const call = async (op: string, args: Record<string, unknown> = {}, f: object = frame, as: unknown = sender) =>
        handlers.get('miniapps:files-many')!({ sender: as }, { op, args: { frame: f, ...args } }) as Promise<{ ok: boolean; value?: any; code?: string; message?: string }>;
    /** Plan and choose the folder. */
    const start = async (files: Array<[string, number]>) => {
        const plan = await call('plan', { files: files.map(([name, size]) => ({ name, size })) });
        expect(plan.ok).toBe(true);
        expect((await call('folder', { job: plan.value.job })).value).toBe(true);
        return plan.value as { job: string; names: string[] };
    };
    const piece = (job: string, file: number, at: number, data: Uint8Array | string) => call('piece', { job, file, at, bytes: typeof data === 'string' ? bytes(data) : data });
    const release = (owner: string) => handlers.get('miniapps:files')!({ sender }, { op: 'release', args: { owner } }) as Promise<unknown>;
    return { reg, call, release, start, piece, frame, sender, showFolder, marked };
}

describe('names', () => {
    it('are cleaned, never a path, and two of the same get different ones', () => {
        expect(Miniapps.planSaveNames(['../../a/b.pdf', 'b.pdf', 'B.PDF', 'b (2).pdf', 'CON.txt', 'x\u202egpj.exe', '..', ''])).toEqual(
            ['b.pdf', 'b (3).pdf', 'B (4).PDF', 'b (2).pdf', 'file CON.txt', 'xgpj.exe', 'file', 'file (2)'],
        );
        const long = Miniapps.planSaveNames([`${'漢'.repeat(250)}.zip`, `${'漢'.repeat(250)}.zip`]);
        for (const n of long) expect(Buffer.byteLength(n)).toBeLessThanOrEqual(246);
        expect(long[0]).not.toBe(long[1]);
        expect(long[0].endsWith('.zip')).toBe(true);
    });
});

describe('saving', () => {
    it('writes each file whole, marks it, and answers no path', async () => {
        const x = setup();
        const { job } = await x.start([['a.txt', 6], ['empty.bin', 0], ['../b.txt', 2]]);
        expect((await x.piece(job, 0, 0, 'abc')).value).toEqual({ state: 'more' });
        expect((await list())).toHaveLength(1);
        expect((await list())[0]).toMatch(/^\.cl-save-[0-9a-f]{32}\.clpart$/);
        expect((await x.piece(job, 0, 3, 'def')).value).toEqual({ state: 'saved', name: 'a.txt' });
        expect((await x.piece(job, 1, 0, '')).value).toEqual({ state: 'saved', name: 'empty.bin' });
        const last = await x.piece(job, 2, 0, 'hi');
        expect(last.value).toEqual({ state: 'saved', name: 'b.txt' });
        const end = await x.call('end', { job });
        expect(end.value.map((r: any) => r.state)).toEqual(['saved', 'saved', 'saved']);
        expect(await list()).toEqual(['a.txt', 'b.txt', 'empty.bin']);
        expect(readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('abcdef');
        expect(x.marked).toHaveLength(3);
        expect(JSON.stringify([last, end])).not.toContain(root);
        expect(JSON.parse(readFileSync(journal(), 'utf8'))).toEqual([]);
    });

    it('nothing is written before the folder, and a closed folder window ends the job', async () => {
        const x = setup({ folder: async () => null });
        const plan = await x.call('plan', { files: [{ name: 'a', size: 1 }] });
        expect((await x.piece(plan.value.job, 0, 0, 'a')).ok).toBe(false);
        expect((await x.call('folder', { job: plan.value.job })).value).toBe(false);
        expect((await x.piece(plan.value.job, 0, 0, 'a')).code).toBe('MINIAPP_BAD_HANDLE');
        expect(await list()).toEqual([]);
    });

    it('never replaces what is there', async () => {
        writeFileSync(path.join(dir, 'name.pdf'), 'mine');
        writeFileSync(path.join(dir, 'name (2).pdf'), 'mine too');
        const x = setup();
        const { job } = await x.start([['name.pdf', 1], ['name (3).pdf', 1]]);
        // (3) belongs to another file of the list, so the first goes past it.
        expect((await x.piece(job, 0, 0, 'n')).value.name).toBe('name (4).pdf');
        expect((await x.piece(job, 1, 0, 'm')).value.name).toBe('name (3).pdf');
        expect(readFileSync(path.join(dir, 'name.pdf'), 'utf8')).toBe('mine');
        expect(readFileSync(path.join(dir, 'name (2).pdf'), 'utf8')).toBe('mine too');
    });

    it('does not go through a link out of the folder, whether it points somewhere or nowhere', async () => {
        const outside = path.join(root, 'outside.txt');
        writeFileSync(outside, 'keep');
        await fsp.symlink(outside, path.join(dir, 'a.txt'));
        await fsp.symlink(path.join(root, 'nowhere'), path.join(dir, 'b.txt'));
        const x = setup();
        const { job } = await x.start([['a.txt', 1], ['b.txt', 1]]);
        expect((await x.piece(job, 0, 0, 'x')).value.name).toBe('a (2).txt');
        expect((await x.piece(job, 1, 0, 'y')).value.name).toBe('b (2).txt');
        expect(readFileSync(outside, 'utf8')).toBe('keep');
        expect(existsSync(path.join(root, 'nowhere'))).toBe(false);
    });

    it('works on a disk without hard links, still without replacing', async () => {
        writeFileSync(path.join(dir, 'a.txt'), 'mine');
        const x = setup({ fs: { link: async () => { throw Object.assign(new Error('no links here'), { code: 'ENOTSUP' }); } } });
        const { job } = await x.start([['a.txt', 3]]);
        expect((await x.piece(job, 0, 0, 'new')).value).toEqual({ state: 'saved', name: 'a (2).txt' });
        expect(await list()).toEqual(['a (2).txt', 'a.txt']);
        expect(readFileSync(path.join(dir, 'a (2).txt'), 'utf8')).toBe('new');
    });
});

describe('when it goes wrong', () => {
    it('a full disk fails that file, leaves nothing of it, and the next one is still saved', async () => {
        let full = true;
        const x = setup({
            fs: {
                open: (async (p: string, flags: string) => {
                    const fd = await fsp.open(p, flags);
                    if (!full) return fd;
                    full = false;
                    fd.write = (async () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); }) as typeof fd.write;
                    return fd;
                }) as typeof fsp.open,
            },
        });
        const { job } = await x.start([['big.bin', 4], ['small.bin', 1]]);
        expect((await x.piece(job, 0, 0, 'ab')).value).toEqual({ state: 'failed', reason: 'disk_full' });
        expect((await x.piece(job, 0, 2, 'cd')).value).toEqual({ state: 'failed', reason: 'disk_full' });
        expect((await x.piece(job, 1, 0, 's')).value.state).toBe('saved');
        expect(await list()).toEqual(['small.bin']);
    });

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder that may not be written says so', async () => {
        const x = setup();
        const { job } = await x.start([['a', 1]]);
        await fsp.chmod(dir, 0o555);
        expect((await x.piece(job, 0, 0, 'a')).value).toEqual({ state: 'failed', reason: 'no_permission' });
    });

    it('cancel half way keeps the whole files and no half one', async () => {
        const x = setup();
        const { job } = await x.start([['one', 1], ['two', 4], ['three', 1]]);
        await x.piece(job, 0, 0, '1');
        await x.piece(job, 1, 0, '22');
        expect((await x.call('cancel', { job })).value.map((r: any) => r.state)).toEqual(['saved', 'canceled', 'canceled']);
        expect(await list()).toEqual(['one']);
        expect((await x.piece(job, 1, 2, '22')).value).toEqual({ state: 'canceled' });
        expect((await x.call('end', { job })).value.map((r: any) => r.state)).toEqual(['saved', 'canceled', 'canceled']);
        expect((await x.call('end', { job })).code).toBe('MINIAPP_BAD_HANDLE');
    });

    it('closing the frame or reloading the window stops the job and takes the half file', async () => {
        for (const close of ['release', 'reload'] as const) {
            const x = setup();
            const { job } = await x.start([['a', 4]]);
            await x.piece(job, 0, 0, 'ab');
            await x.release('own-2'); // another frame closing takes nothing of this one
            expect(await list()).toHaveLength(1);
            if (close === 'release') await x.release('own-1');
            else x.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
            await vi.waitFor(async () => expect(await list()).toEqual([]));
            expect((await x.piece(job, 0, 2, 'cd')).code).toBe('MINIAPP_BAD_HANDLE');
        }
    });

    it('quitting takes the half file at once', async () => {
        const x = setup();
        const { job } = await x.start([['a', 4]]);
        await x.piece(job, 0, 0, 'ab');
        await x.reg.closeAll();
        expect(await list()).toEqual([]);
    });

    it('after a crash the half files of the note are removed at the next start, and nothing else', async () => {
        const temp = path.join(dir, `.cl-save-${'0'.repeat(32)}.clpart`);
        const other = path.join(dir, 'precious.txt');
        writeFileSync(temp, 'half');
        writeFileSync(other, 'x');
        writeFileSync(journal(), JSON.stringify([temp, other, 'relative', 5]));
        await new SaveMany({ mark: async () => {}, journal: journal() }).sweep();
        expect(await list()).toEqual(['precious.txt']);
        expect(JSON.parse(readFileSync(journal(), 'utf8'))).toEqual([]);
    });
});

describe('a renderer that lies', () => {
    it('about how many, how large, or how large together is refused before any window', async () => {
        const x = setup();
        const plan = (files: unknown) => x.call('plan', { files });
        expect((await plan([])).ok).toBe(false);
        expect((await plan(Array.from({ length: 51 }, () => ({ name: 'a', size: 1 })))).ok).toBe(false);
        expect(await plan([{ name: 'a', size: 100 * MB + 1 }])).toMatchObject({ ok: false, code: 'MINIAPP_TOO_LARGE' });
        expect(await plan(Array.from({ length: 6 }, () => ({ name: 'a', size: 100 * MB })))).toMatchObject({ ok: false, code: 'MINIAPP_TOO_LARGE' });
        for (const size of [-1, 1.5, Number.NaN, '5']) expect((await plan([{ name: 'a', size }])).ok).toBe(false);
        expect((await plan(Array.from({ length: 50 }, () => ({ name: 'a', size: 10 * MB })))).ok).toBe(true);
        expect(x.showFolder).not.toHaveBeenCalled();
    });

    it('sends more than it said, a large piece, or pieces out of order', async () => {
        const x = setup();
        const { job } = await x.start([['a', 2], ['b', 8 * MB], ['c', 1]]);
        expect((await x.piece(job, 1, 0, 'x')).ok).toBe(false);
        expect((await x.piece(job, 0, 1, 'x')).ok).toBe(false);
        expect(await x.piece(job, 0, 0, 'abc')).toMatchObject({ ok: false, code: 'MINIAPP_TOO_LARGE' });
        expect((await x.piece(job, 0, 0, 'ab')).value).toEqual({ state: 'failed', reason: 'write' });
        expect(await x.piece(job, 1, 0, new Uint8Array(4 * MB + 1))).toMatchObject({ ok: false, code: 'MINIAPP_TOO_LARGE' });
        expect((await x.piece(job, 2, 0, 'c')).ok).toBe(false);
        expect(await list()).toEqual([]);
    });

    it('cannot name a folder, and cannot choose it twice', async () => {
        const x = setup();
        const { job } = await x.start([['a', 1]]);
        expect((await x.call('folder', { job, dir: root })).ok).toBe(false);
        await x.piece(job, 0, 0, 'a');
        expect(await list()).toEqual(['a']);
        expect((await x.call('folder', { job })).ok).toBe(false);
    });
});

describe('another frame', () => {
    it('cannot use, cancel, end or choose for the job: not another frame, release, install or window', async () => {
        const x = setup();
        const { job } = await x.start([['a', 2]]);
        const others = [{ ...x.frame, owner: 'own-2' }, { ...x.frame, release_id: 'rel-2' }, { ...x.frame, install_id: 'inst-2' }];
        for (const f of others) {
            expect((await x.call('piece', { job, file: 0, at: 0, bytes: bytes('ab') }, f)).code).toBe('MINIAPP_BAD_HANDLE');
            for (const op of ['folder', 'cancel', 'end']) expect((await x.call(op, { job }, f)).code).toBe('MINIAPP_BAD_HANDLE');
        }
        const elsewhere = Object.assign(new EventEmitter(), { id: 8, send: vi.fn() });
        expect((await x.call('end', { job }, x.frame, elsewhere)).code).toBe('MINIAPP_NOT_ALLOWED');
        expect((await x.piece(job, 0, 0, 'ab')).value.state).toBe('saved');
    });

    it('one job at a time per frame', async () => {
        const x = setup();
        await x.start([['a', 2]]);
        expect((await x.call('plan', { files: [{ name: 'b', size: 1 }] })).code).toBe('MINIAPP_RATE_LIMITED');
    });
});
