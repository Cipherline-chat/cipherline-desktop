/**
 * §32 trust checks at the IPC boundary: the renderer can only speak for an open frame, capability and sites come from
 * the signed release, handles stay with their frame, paths never come back. Everything answered is also checked against
 * the shared contract's schemas, which is what the bridge does before an app sees it.
 */
import { EventEmitter } from 'node:events';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Miniapps } from '@cipherline/shared';
import { registerFilesIpc } from './ipc';
import { markFromInternet } from './mark';
import { realTransferDeps } from './transfer';
import type { MiniappRelease } from '../release';

let dir = '';
beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cl-fipc-')); });
afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }); });

const release = (caps: string[], domains?: string[]) => ({
    release_id: 'rel-1', manifest: { id: 'cl.t', version: '1', entry: 'i', manifest_version: 1, kind: domains ? 'connected' : 'on_device', capabilities: caps, ...(domains ? { domains } : {}) },
}) as unknown as MiniappRelease;

function setup(opts: { caps?: string[]; domains?: string[]; open?: string[]; save?: string | null } = {}) {
    const handlers = new Map<string, (e: unknown, a: unknown) => unknown>();
    const sender = Object.assign(new EventEmitter(), { id: 7, send: vi.fn() });
    let rec: MiniappRelease | null = release(opts.caps ?? ['files.pick', 'net.transfer'], opts.domains ?? ['files.clfixture.org']);
    const showOpen = vi.fn(async () => opts.open ?? []);
    const showSave = vi.fn(async () => (opts.save === undefined ? path.join(dir, 'saved.bin') : opts.save));
    const marked: string[] = [];
    const reg = registerFilesIpc({ handle: (c, f) => handlers.set(c, f as never) }, {
        releaseFor: (wc, id) => (wc === 7 && id === 'rel-1' ? rec : null), isRevoked: () => false, showOpen, showSave,
        transfer: { ...realTransferDeps(async () => {}), guard: async () => { throw new Error('no network here'); } },
        mark: async (f) => { marked.push(f); },
    });
    const frame = { owner: 'own-1', release_id: 'rel-1', install_id: 'inst-1' };
    const call = async (op: string, args?: unknown, as: unknown = sender) => handlers.get('miniapps:files')!({ sender: as }, { op, args }) as Promise<{ ok: boolean; value?: any; code?: string; message?: string }>;
    const drop = async (paths: unknown, f: unknown = frame) => handlers.get('miniapps:files-drop')!({ sender }, { frame: f, paths }) as Promise<{ ok: boolean; value?: any; code?: string }>;
    return { reg, call, drop, frame, sender, showOpen, showSave, marked, close: () => { rec = null; } };
}
const put = async (name: string, data: string | Buffer = 'hello') => { const p = path.join(dir, name); await fsp.writeFile(p, data); return p; };
const valid = (m: string, result: unknown) => expect(Miniapps.validateResult(m, result)).toEqual([]);

describe('who may ask', () => {
    it('only a frame that is open in that window, with the capability in its signed release', async () => {
        const x = setup({ caps: ['files.pick'], open: [await put('a.txt')] });
        expect(await x.call('pick', { frame: x.frame }, Object.assign(new EventEmitter(), { id: 8, send: vi.fn() }))).toMatchObject({ ok: false, code: 'MINIAPP_NOT_ALLOWED' });
        expect(await x.call('download', { frame: x.frame, app_name: 'T', url: 'https://files.clfixture.org/a' })).toMatchObject({ ok: false, code: 'MINIAPP_NOT_ALLOWED' });
        x.close();
        expect(await x.call('pick', { frame: x.frame })).toMatchObject({ ok: false, code: 'MINIAPP_NOT_ALLOWED' });
        expect(x.showOpen).not.toHaveBeenCalled();
    });

    it('answers never carry a path, and messages carry no code prefix', async () => {
        const x = setup({ open: [await put('notes.txt')] });
        const r = await x.call('pick', { frame: x.frame, multiple: true });
        valid('files.pick', r.value);
        expect(JSON.stringify(r)).not.toContain(dir);
        const bad = await x.call('read', { frame: x.frame, h: 'f-nothing-here', at: 0, len: 1 });
        expect(bad).toEqual({ ok: false, code: 'MINIAPP_BAD_HANDLE', message: 'that file is no longer open' });
    });
});

describe('handles', () => {
    it('reads in pieces, stays with its frame, dies on release and on reload', async () => {
        const x = setup({ open: [await put('d.bin', 'abcdefghij')] });
        const [f] = (await x.call('pick', { frame: x.frame })).value.files;
        const piece = await x.call('read', { frame: x.frame, h: f.h, at: 4, len: 4 });
        valid('files.read', piece.value);
        expect(Buffer.from(piece.value.bytes).toString()).toBe('efgh');
        expect((await x.call('read', { frame: x.frame, h: f.h, at: 8, len: 100 })).value.eof).toBe(true);
        expect((await x.call('read', { frame: x.frame, h: f.h, at: 0, len: 5 * 1024 * 1024 })).ok).toBe(false);
        expect((await x.call('read', { frame: { ...x.frame, owner: 'own-2' }, h: f.h, at: 0, len: 1 })).code).toBe('MINIAPP_BAD_HANDLE');
        await x.call('release', { owner: 'own-1' });
        expect((await x.call('read', { frame: x.frame, h: f.h, at: 0, len: 1 })).code).toBe('MINIAPP_BAD_HANDLE');
        const [again] = (await x.call('pick', { frame: x.frame })).value.files;
        x.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
        expect((await x.call('read', { frame: x.frame, h: again.h, at: 0, len: 1 })).code).toBe('MINIAPP_BAD_HANDLE');
    });

    it('too large for the app, folders and missing files are not handed over', async () => {
        await fsp.mkdir(path.join(dir, 'folder'));
        const big = await put('big.bin', Buffer.alloc(100));
        const x = setup({ open: [big] });
        expect(await x.call('pick', { frame: x.frame, max_bytes: 10 })).toMatchObject({ ok: false, code: 'MINIAPP_TOO_LARGE' });
        const r = await x.drop([path.join(dir, 'folder'), path.join(dir, 'gone'), 'relative.txt', big]);
        expect(r.value).toMatchObject({ skipped: 3 });
        expect(Miniapps.validateEvent('files.dropped', { files: r.value.files })).toEqual([]);
    });

    it('a drop needs the capability', async () => {
        const x = setup({ caps: ['net.transfer'] });
        expect(await x.drop([await put('a.txt')])).toMatchObject({ ok: false, code: 'MINIAPP_NOT_ALLOWED' });
    });
});

describe('saving', () => {
    it('cleans the name, writes and marks the place the member chose; a ticket works once, for its frame', async () => {
        const x = setup();
        const t = (await x.call('save-pick', { frame: x.frame, name: '../../.bashrc\u202etxt.exe' })).value;
        expect(t.name).toBe('saved.bin');
        expect((x.showSave.mock.calls[0] as unknown[])[1]).toMatchObject({ name: 'bashrctxt.exe' });
        expect((await x.call('save-bytes', { frame: { ...x.frame, owner: 'own-2' }, ticket: t.ticket, bytes: new ArrayBuffer(2) })).ok).toBe(false);
        expect((await x.call('save-bytes', { frame: x.frame, ticket: t.ticket, bytes: new TextEncoder().encode('hi').buffer })).ok).toBe(true);
        expect(await fsp.readFile(path.join(dir, 'saved.bin'), 'utf8')).toBe('hi');
        expect(x.marked).toEqual([path.join(dir, 'saved.bin')]);
        expect((await x.call('save-bytes', { frame: x.frame, ticket: t.ticket, bytes: new ArrayBuffer(2) })).ok).toBe(false);
    });

    it('writes a large file in pieces under a temporary name, and marks it when it is whole', async () => {
        const x = setup();
        const t = (await x.call('save-pick', { frame: x.frame, name: 'big.bin' })).value;
        const part = (at: number, text: string, last: boolean, frame = x.frame) => x.call('save-part', { frame, ticket: t.ticket, at, bytes: new TextEncoder().encode(text).buffer, last });
        expect((await part(0, 'ab', false)).ok).toBe(true);
        await expect(fsp.readFile(path.join(dir, 'saved.bin'))).rejects.toThrow();
        expect((await part(2, 'zz', false, { ...x.frame, owner: 'own-2' })).ok).toBe(false);
        expect((await part(9, 'zz', false)).ok).toBe(false);
        expect((await part(2, 'cd', true)).ok).toBe(true);
        expect(await fsp.readFile(path.join(dir, 'saved.bin'), 'utf8')).toBe('abcd');
        expect(x.marked).toHaveLength(1);
        expect((await fsp.readdir(dir)).filter((f) => f.endsWith('.clpart'))).toEqual([]);
        expect((await part(4, 'e', true)).ok).toBe(false);
    });

    it('a download from a site that was not approved is refused before any window opens', async () => {
        const x = setup();
        expect(await x.call('save-pick', { frame: x.frame, name: 'a', for: 'download', url: 'https://evil.clfixture.org/a' })).toMatchObject({ ok: false, code: 'MINIAPP_SITE_NOT_APPROVED' });
        expect(x.showSave).not.toHaveBeenCalled();
    });
});

describe('transfers', () => {
    it('the events the app gets fit the contract; another window cannot touch them', async () => {
        const x = setup({ open: [await put('u.bin')] });
        const [f] = (await x.call('pick', { frame: x.frame })).value.files;
        const r = await x.call('upload', { frame: x.frame, app_name: 'T', h: f.h, url: 'https://files.clfixture.org/u', method: 'PUT' });
        valid('net.upload', r.value);
        await vi.waitFor(() => expect(x.reg.transfers.list()[0].state).toBe('failed'));
        const v = x.reg.transfers.list()[0];
        expect(Miniapps.validateEvent('transfer.progress', { transfer: v.id, state: v.state, done: v.done, total: v.total, resumable: v.resumable })).toEqual([]);
        const other = Object.assign(new EventEmitter(), { id: 9, send: vi.fn() });
        expect((await x.call('cancel', { id: v.id }, other)).ok).toBe(false);
        expect((await x.call('list', {}, other)).value).toEqual([]);
        expect((await x.call('cancel', { id: v.id, install_id: 'inst-2' })).ok).toBe(false);
        expect((await x.call('cancel', { id: v.id, install_id: 'inst-1' })).ok).toBe(true);
    });

    it('closing the app stops what the member did not keep', async () => {
        const x = setup();
        const kept = x.reg.transfers;
        const cancel = vi.spyOn(kept, 'cancelWhere');
        await x.call('app-closed', { install_id: 'inst-1' });
        expect(cancel).toHaveBeenCalled();
    });
});

describe('the "from the internet" mark', () => {
    const run = async (platform: NodeJS.Platform) => {
        const writes: string[][] = [];
        const runs: string[][] = [];
        await markFromInternet('/x/a.exe', { platform, write: async (p, d) => { writes.push([p, d]); }, run: async (c, a) => { runs.push([c, ...a]); } });
        return { writes, runs };
    };
    it('Windows: the zone stream; macOS: quarantine; Linux has none', async () => {
        expect((await run('win32')).writes).toEqual([['/x/a.exe:Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n']]);
        const mac = await run('darwin');
        expect(mac.runs[0].slice(0, 3)).toEqual(['/usr/bin/xattr', '-w', 'com.apple.quarantine']);
        expect(mac.runs[0][3]).toMatch(/^0081;[0-9a-f]+;Cipherline;$/);
        expect(await run('linux')).toEqual({ writes: [], runs: [] });
    });
    it('a disk that keeps no mark does not lose the file', async () => {
        await expect(markFromInternet('/x/a', { platform: 'win32', write: async () => { throw new Error('FAT'); }, run: async () => {} })).resolves.toBeUndefined();
    });
});
