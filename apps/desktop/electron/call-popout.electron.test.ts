/**
 * The call pop-out in a real Electron under a private display: the one window that may open does, with nothing in it that it
 * should not have, and everything else that asks is refused. Skipped where xvfb or the Electron binary is missing.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const desktop = path.resolve(__dirname, '..');
const electronBin = path.join(desktop, 'node_modules/.bin/electron');
const runnable = fs.existsSync(electronBin) && spawnSync('which', ['xvfb-run']).status === 0;

function run(): Record<string, unknown> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-popout-run-'));
    try {
        for (const [from, to] of [['call-popout-harness.ts', 'h.cjs'], ['call-popout-preload.ts', 'p.cjs']]) {
            execFileSync('npx', ['esbuild', path.join(desktop, 'electron/__fixtures__', from), '--bundle', '--platform=node', '--format=cjs', '--external:electron', `--outfile=${dir}/${to}`, '--log-level=error'], { cwd: desktop });
        }
        const r = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x800x24', electronBin, '--no-sandbox', path.join(dir, 'h.cjs')], {
            cwd: dir, encoding: 'utf8', timeout: 100_000, maxBuffer: 16 * 1024 * 1024,
            env: { ...process.env, POPOUT_PRELOAD: path.join(dir, 'p.cjs'), XDG_CONFIG_HOME: dir },
        });
        const line = (r.stdout + r.stderr).split('\n').find((l) => l.startsWith('POPOUT_RESULT '));
        if (!line) throw new Error(`no result from the harness:\n${(r.stdout + r.stderr).slice(-2000)}`);
        return JSON.parse(line.slice(14)) as Record<string, unknown>;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

describe.skipIf(!runnable)('the call pop-out (real Electron)', () => {
    let o: Record<string, unknown> = {};
    beforeAll(() => { o = run(); }, 120_000);

    it('ran to the end', () => { expect(o.error).toBeUndefined(); });

    it('refuses every other window: no ticket, a guessed or used name, a website, extra features, a link', () => {
        for (const k of ['noTicket', 'prefixOnly', 'website', 'usedUp', 'features', 'link']) expect(o[k], k).toBe('null/0');
        expect(o.windowsAfterRefusals).toBe(1);
    });
    it('refuses windows for an app frame and for a website frame, even one allowed to open pop-ups', () => {
        const frames = o.frames as { frame: string; out: Record<string, string>; bridge: string }[];
        expect(frames.map((f) => f.frame).sort()).toEqual(['app', 'embed']);
        for (const f of frames) {
            expect(f.bridge, f.frame).toBe('none');
            for (const [k, v] of Object.entries(f.out)) expect(v, `${f.frame} ${k}`).not.toBe('opened');
        }
    });
    it('opens the one that may, in the same process, with no bridge and no node in it', () => {
        expect(o.opened).toBe('opened/1');
        expect(o.prefs).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false, webviewTag: false, webSecurity: true, preload: null });
        expect(o.kidGlobals).toEqual({ electronAPI: 'undefined', require: 'undefined', process: 'undefined', module: 'undefined', url: 'about:blank' });
        expect(o.sameProcess).toBe(true);
        expect(o.reachable).toBe('hi');
    });
    it('opens only one, and that one opens nothing and goes nowhere', () => {
        expect(o.second).toBe('null/0');
        expect(o.kidOpens).toEqual(['null', 'null', 'null']);
        expect([o.kidWindows, o.kidUrl, o.kidStill]).toEqual([0, 'about:blank', true]);
    });
    it('gets full screen and no microphone', () => {
        expect(o.kidFull).toBe(true);
        expect(o.kidMedia).toBe('NotAllowedError');
        expect(o.asked).toEqual(expect.arrayContaining(['media', 'fullscreen']));
        expect(o.guardRefusesBlank).toBe(true);
    });
    it('stays on top when asked, remembers its place, follows the privacy setting', () => {
        expect(o.onTop).toEqual([true, true]);
        expect(o.placeSaved).toEqual([700, 420, 40, 50]);
        expect(o.samePlace).toMatchObject({ x: 40, y: 50, width: 700, height: 420 });
        expect(o.protections).toEqual([true, false]);
    });
    it('goes away with whatever draws into it, and not before', () => {
        expect([o.closedByMember, o.told]).toEqual([true, [false, true]]);
        expect([o.again, o.routeChangeKeeps, o.closedByApp]).toEqual(['opened/1', true, true]);
        expect([o.closedByReload, o.afterReload, o.closedByCrash]).toEqual([true, 'opened/1', true]);
        expect([o.newMain, o.closedWithApp]).toEqual(['opened/1', true]);
    });
});
