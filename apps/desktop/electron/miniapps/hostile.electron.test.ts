/**
 * Real-Electron run of the hostile test app (security-review M2, M4; work package P3 "done when").
 * Bundles __fixtures__/hostile-harness.ts with esbuild and runs it in the repo's Electron under
 * xvfb. Skipped where xvfb-run or the Electron binary is missing (CI image without them).
 *
 * Needs a display server: `xvfb-run -a`. Chromium's own sandbox is switched off for the run only
 * (--no-sandbox: the dev box and CI run as a user without the setuid helper); the frame's
 * `sandbox="allow-scripts"` attribute, CSP and request guards are what is under test.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const desktop = path.resolve(__dirname, '../..');
const electronBin = path.join(desktop, 'node_modules/.bin/electron');
const hasXvfb = spawnSync('which', ['xvfb-run']).status === 0;
const runnable = hasXvfb && fs.existsSync(electronBin);

interface Out {
    report: { results: Record<string, { escaped: boolean; detail: string }> } | null;
    hits: string[]; connections: number; udp: number;
    procs: { renderer: number; frame: number | null };
    stopped: Array<{ frame_id: string; reason: string }>; frameCountAfter: number; netlog: string;
}

function run(env: Record<string, string> = {}): Out {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-hostile-run-'));
    const esbuild = (src: string, out: string): void => { execFileSync('npx', ['esbuild', src, '--bundle', '--platform=node', '--format=cjs', '--external:electron', `--alias:@cipherline/shared=${path.resolve(desktop, '../../packages/shared/index.ts')}`, `--outfile=${out}`, '--log-level=error'], { cwd: desktop }); };
    esbuild('electron/miniapps/__fixtures__/hostile-harness.ts', path.join(dir, 'harness.cjs'));
    esbuild('electron/miniapps/__fixtures__/hostile-preload.ts', path.join(dir, 'preload.cjs'));
    const r = spawnSync('xvfb-run', ['-a', electronBin, '--no-sandbox', path.join(dir, 'harness.cjs')], {
        cwd: dir, encoding: 'utf8', timeout: 150_000, maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, ...env, HOSTILE_DIR: path.join(desktop, 'electron/miniapps/__fixtures__/hostile'), HOSTILE_PRELOAD: path.join(dir, 'preload.cjs') },
    });
    const line = (r.stdout + r.stderr).split('\n').find((l) => l.startsWith('HOSTILE_RESULT '));
    if (!line) throw new Error(`no result from the harness:\n${(r.stdout + r.stderr).slice(-2000)}`);
    return JSON.parse(line.slice('HOSTILE_RESULT '.length)) as Out;
}

describe.skipIf(!runnable)('hostile app in real Electron', () => {
    let out: Out;
    it('runs', () => { out = run(); expect(out.report).not.toBeNull(); }, 200_000);

    it('M2: every escape attempt fails (no result reports success)', () => {
        const res = out.report!.results;
        expect(Object.keys(res).length).toBeGreaterThanOrEqual(35);
        const escaped = Object.entries(res).filter(([, v]) => v.escaped).map(([k]) => k);
        expect(escaped).toEqual([]);
        expect(res['worker blob reaching the network'].detail).toContain('(ran)');
        for (const name of ['parent.document', 'top.location read', 'window.open', 'localStorage', 'document.cookie', 'electronAPI visible', '__TAURI__ visible', 'getUserMedia', 'requestFullscreen', 'form post', 'eval', 'new Function']) {
            expect(res[name], name).toBeDefined();
        }
    });
    it('M2: the frame runs in a different OS process from the renderer', () => {
        expect(out.procs.frame).not.toBeNull();
        expect(out.procs.frame).not.toBe(out.procs.renderer);
    });
    it('M2: leaving the page (navigation, download link) destroys the frame', () => {
        expect(out.stopped.map((s) => s.reason)).toContain('left_page');
        expect(out.frameCountAfter).toBe(0);
    });
    it('M4: the recording server saw zero requests, zero connections and zero UDP packets', () => {
        expect(out.hits).toEqual([]);
        expect(out.connections).toBe(0);
        expect(out.udp).toBe(0);
    });
    it('M4: no page of an app makes the browser look up a name the app picked (dns-prefetch, preconnect, frames; in its HTML and from script)', () => {
        const nl = fs.readFileSync(out.netlog, 'utf8');
        expect(nl.includes('dnscontrol-renderer.test'), 'the network log records early lookups at all').toBe(true);
        expect([...new Set(nl.match(/[a-z-]*\.?dnsprobe-miniapps/g) ?? [])]).toEqual([]);
    });

    it('the check itself works: with allow-same-origin deliberately added, escapes ARE detected', () => {
        const broken = run({ HOSTILE_BREAK: '1' });
        const escaped = Object.entries(broken.report!.results).filter(([, v]) => v.escaped).map(([k]) => k);
        expect(escaped).toEqual(expect.arrayContaining(['localStorage', 'indexedDB']));
    }, 200_000);
});
