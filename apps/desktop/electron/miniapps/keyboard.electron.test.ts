/**
 * Real-Electron run of contract §4.6: what counts as a click, and whose keyboard it is. Bundles the fixtures with esbuild
 * and runs them in the repo's Electron under xvfb, with xdotool for real key presses and clicks (synthetic Electron events
 * do not take the same path). Skipped where xvfb-run, xdotool or the Electron binary is missing.
 *
 * --no-sandbox for the run only, as in hostile.electron.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const desktop = path.resolve(__dirname, '../..');
const electronBin = path.join(desktop, 'node_modules/.bin/electron');
const has = (tool: string) => spawnSync('which', [tool]).status === 0;
const runnable = has('xvfb-run') && has('xdotool') && fs.existsSync(electronBin);

type Results = Record<string, { pass: boolean; detail: unknown }>;

function run(env: Record<string, string> = {}): Results {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-keyboard-run-'));
    const esbuild = (src: string, out: string, platform: 'node' | 'browser'): void => {
        execFileSync('npx', ['esbuild', src, '--bundle', `--platform=${platform}`, `--format=${platform === 'node' ? 'cjs' : 'iife'}`, '--external:electron', `--alias:@cipherline/shared=${path.resolve(desktop, '../../packages/shared/index.ts')}`, `--outfile=${out}`, '--log-level=error'], { cwd: desktop });
    };
    esbuild('electron/miniapps/__fixtures__/keyboard-harness.ts', path.join(dir, 'harness.cjs'), 'node');
    esbuild('electron/miniapps/__fixtures__/keyboard-preload.ts', path.join(dir, 'preload.cjs'), 'node');
    esbuild('electron/miniapps/__fixtures__/keyboard-host.ts', path.join(dir, 'host.js'), 'browser');
    fs.writeFileSync(path.join(dir, 'host.html'), '<!doctype html><meta charset="utf-8"><body><script src="host.js"></script>');
    const r = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x900x24', electronBin, '--no-sandbox', path.join(dir, 'harness.cjs')], {
        cwd: dir, encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, ...env, KEYBOARD_APP_DIR: path.join(desktop, 'electron/miniapps/__fixtures__/keyboard'), KEYBOARD_PRELOAD: path.join(dir, 'preload.cjs') },
    });
    fs.rmSync(dir, { recursive: true, force: true });
    const line = (r.stdout + r.stderr).split('\n').find((l) => l.startsWith('KEYBOARD_RESULT '));
    if (!line) throw new Error(`no result from the harness:\n${(r.stdout + r.stderr).slice(-2000)}`);
    if (process.env.KEYBOARD_REPORT) fs.appendFileSync(process.env.KEYBOARD_REPORT, `${line}\n`);
    return JSON.parse(line.slice('KEYBOARD_RESULT '.length)) as Results;
}

const failed = (r: Results) => Object.entries(r).filter(([, v]) => !v.pass).map(([name, v]) => `${name}: ${JSON.stringify(v.detail)}`);

describe.skipIf(!runnable)('keyboard and clicks against a hostile app, in real Electron', () => {
    it('every claim of contract §4.6 holds', () => {
        const res = run();
        expect(Object.keys(res).length).toBe(9);
        expect(failed(res)).toEqual([]);
    }, 240_000);

    it('the check itself works: without the checks the attacks succeed', () => {
        const res = run({ KEYBOARD_BROKEN: '1' });
        const broken = Object.entries(res).filter(([, v]) => !v.pass).map(([name]) => name);
        expect(broken).toEqual(expect.arrayContaining([
            'an app cannot take the keyboard from the message box',
            'Space and Enter typed into a field never count',
            'Tab alone is not a press; Enter and Space on the button after it are',
            'after a click, an app that keeps taking the keyboard is closed and gets next to nothing',
            'one grab is handed back and the app stays open',
        ]));
    }, 240_000);
});
