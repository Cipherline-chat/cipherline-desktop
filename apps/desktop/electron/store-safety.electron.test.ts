/**
 * Damaged storage in a real Electron: the app's own storage code and the engine that deletes a store it cannot read. Made-up data.
 * The first case shows what used to happen, so this also notices when the engine changes its mind. Skipped without the Electron binary.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spoil, TestStore } from './__fixtures__/leveldb-writer';

const desktop = path.resolve(__dirname, '..');
const electronBin = path.join(desktop, 'node_modules/electron/dist/electron');
const CHATS = 172;

let tmp = '';
const sh = (file: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<string> => new Promise((ok) => {
    execFile(file, args, { cwd: desktop, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (_e, out, err) => ok(out + err));
});
interface Seen { killed?: boolean; verdict: string; notice: string | null; status: string; chats: number; signedIn: boolean; damaged: number; unreadable: number }
async function electron(args: string[], env: NodeJS.ProcessEnv = {}): Promise<Seen> {
    const out = await sh(electronBin, ['--no-sandbox', '--ozone-platform=headless', '--disable-gpu', path.join(tmp, 'h.cjs'), ...args], env);
    const line = out.split('\n').find(l => l.startsWith('RESULT '));
    if (!line) throw new Error(`no result:\n${out.slice(-1500)}`);
    return JSON.parse(line.slice(7)) as Seen;
}
/** A copy of the used device, damaged. */
function device(name: string, damage: (s: TestStore) => void): string {
    const p = path.join(tmp, name);
    fs.cpSync(path.join(tmp, 'device'), p, { recursive: true });
    damage(new TestStore(p));
    return p;
}
const whole = { verdict: 'ok', status: 'ok', chats: CHATS, signedIn: true, notice: null };

describe.skipIf(!fs.existsSync(electronBin) || process.platform !== 'linux')('damaged storage (real Electron)', () => {
    beforeAll(async () => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-store-safety-'));
        const build = (from: string, to: string, ...more: string[]): Promise<string> => sh('npx', ['esbuild', `electron/__fixtures__/store-safety-${from}.ts`, '--bundle', '--log-level=error', `--outfile=${path.join(tmp, to)}`, ...more]);
        await Promise.all([
            build('harness', 'h.cjs', '--platform=node', '--format=cjs', '--external:electron'),
            build('preload', 'p.cjs', '--platform=node', '--format=cjs', '--external:electron'),
            build('page', 'page.js', '--format=iife', '--define:import.meta.env={}', `--alias:@cipherline/shared=${path.join(desktop, '../../packages/shared/index.ts')}`, '--loader:.svg=text', '--loader:.png=dataurl'),
        ]);
        const p = path.join(tmp, 'device');
        await electron(['fill', p, '160', '2']);
        expect((await electron(['start', p])).chats).toBe(162);
        expect((await electron(['more', p, '1000', '10'])).chats).toBe(CHATS);
        // The two shapes that matter: a table that never changes, and a log that is still written to.
        const s = new TestStore(p);
        expect(s.tables().length).toBeGreaterThan(0);
        expect(fs.statSync(s.file(s.log())).size).toBeGreaterThan(100_000);
    }, 120_000);
    afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

    it('without the safe copy, eight wrong bytes in the index are a silent new install', async () => {
        const p = device('before', s => spoil(s.file(s.index()), 'bytes'));
        expect(await electron(['start', p], { NO_SAFETY: '1' })).toMatchObject({ status: 'ok', chats: 0, signedIn: false });
    }, 60_000);

    it.concurrent.each([
        ['index', (s: TestStore) => spoil(s.file(s.index()), 'bytes', 0.1)],
        ['pointer', (s: TestStore) => spoil(s.file('CURRENT'), 'empty')],
        ['table', (s: TestStore) => spoil(s.file(s.tables()[0]), 'bytes')],
        ['log (the part the copy has)', (s: TestStore) => spoil(s.file(s.log()), 'bytes', 0.3)],
    ] as const)('%s damaged: everything is there, at both starts after it', async (name, damage) => {
        const p = device(name, damage);
        expect(await electron(['start', p])).toMatchObject(whole);
        expect(await electron(['start', p])).toMatchObject(whole);
    }, 60_000);

    it.concurrent.each([['bytes', 0.97], ['cut', 0], ['empty', 0]] as const)('log %s: opens with the rest and says so, at both starts after it', async (how, at) => {
        const p = device(`log-${how}`, s => spoil(s.file(s.log()), how, at));
        const first = await electron(['start', p]);
        expect(first).toMatchObject({ verdict: 'ok', status: 'ok', signedIn: true, notice: 'cut' });
        // Never less than the copy taken before the last session.
        expect(first.chats).toBeGreaterThanOrEqual(162);
        expect(await electron(['start', p])).toMatchObject({ verdict: 'ok', chats: first.chats, signedIn: true, notice: 'cut' });
    }, 60_000);

    it.concurrent('a message file with wrong bytes: that chat is reported, the rest is there', async () => {
        const p = device('message', (s) => {
            const files = fs.readdirSync(s.blob, { recursive: true, encoding: 'utf8' }).map(n => path.join(s.blob, n)).filter(f => fs.statSync(f).isFile());
            spoil(files.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0], 'bytes');
        });
        expect(await electron(['start', p])).toMatchObject({ verdict: 'ok', signedIn: true, chats: CHATS - 1, damaged: 1 });
    }, 60_000);

    it.concurrent.each(['pool:1', 'file:2', 'rename:1'])('killed while the copy is made (%s): nothing is lost, also not by damage after it', async (point) => {
        const p = device(`kill-${point.replace(':', '-')}`, () => {});
        expect(await electron(['start', p], { FAULT: point })).toEqual({ killed: true });
        const s = new TestStore(p);
        spoil(s.file(s.tables()[0]), 'empty');
        expect(await electron(['start', p])).toMatchObject(whole);
    }, 60_000);

    it.concurrent.each(['put:2', 'swap:1', 'swapped:1'])('killed while the copy is put back (%s): the next start finishes it', async (point) => {
        const p = device(`put-${point.replace(':', '-')}`, s => spoil(s.file(s.tables()[0]), 'empty'));
        expect(await electron(['start', p], { FAULT: point })).toEqual({ killed: true });
        expect(await electron(['start', p])).toMatchObject(whole);
        expect(await electron(['start', p])).toMatchObject(whole);
    }, 60_000);

    it.concurrent('a full disk: says so, and has everything back once there is room', async () => {
        const p = device('full', s => spoil(s.file(s.tables()[0]), 'empty'));
        expect(await electron(['start', p], { FAULT: 'put:1:nospace' })).toMatchObject({ verdict: 'lost', chats: 0 });
        expect(await electron(['start', p])).toMatchObject(whole);
    }, 60_000);
});
