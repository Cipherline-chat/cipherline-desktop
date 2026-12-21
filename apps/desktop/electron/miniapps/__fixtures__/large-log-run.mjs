/**
 * How long an app with a very long, unsaved record takes to open, in real Electron (needs xvfb-run on a computer without a screen):
 *
 *   cd apps/desktop && node electron/miniapps/__fixtures__/large-log-run.mjs ['[{"entries":1999,"each":5200,"latency":40,"mbit":50}]']
 *
 * A case: `entries` × `each` bytes, optional `manager`, `mark` (text in every entry), `latency` (ms per request), `mbit` (download) and `usual` (the SDK's
 * own 15 s limit instead of a patient one). `CPU_QUOTA=50%` in front gives all processes together half a processor core (needs systemd).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, '../../..');
const port = 20_000 + Math.floor(Math.random() * 20_000);
const size = [['300 KB', { entries: 1_200, each: 260 }], ['10 MB in 1,999 entries', { entries: 1_999, each: 5_200 }], ['10 MB in 640 entries', { entries: 640, each: 16_200 }], ['10 MB in 10,000 entries', { entries: 10_000, each: 1_040 }]];
const cases = process.argv[2] ? JSON.parse(process.argv[2]) : size.map(([, s]) => s);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-large-log-'));
try {
    const build = (src, out, ...more) => execFileSync('npx', ['esbuild', `electron/miniapps/__fixtures__/${src}`, '--bundle', `--outfile=${path.join(dir, out)}`, '--log-level=error', ...more], { cwd: desktop, stdio: 'inherit' });
    const node = ['--platform=node', '--format=cjs', '--external:electron'];
    const shared = `--alias:@cipherline/shared=${path.resolve(desktop, '../../packages/shared/index.ts')}`;
    build('large-log-harness.ts', 'harness.cjs', ...node, shared);
    build('large-log-preload.ts', 'preload.cjs', ...node);
    build('large-log-server.ts', 'server.cjs', ...node, shared);
    build('large-log-app.ts', 'app.js', '--format=esm');
    build('large-log-page.ts', 'page.js', '--format=iife', shared, '--jsx=automatic', `--define:import.meta.env=${JSON.stringify({ VITE_API_HOST: `127.0.0.1:${port}` })}`);
    const quota = process.env.CPU_QUOTA; // for example 100% = all processes together get one processor core
    const env = { ...process.env, LARGE_LOG_DIR: dir, LARGE_LOG_PORT: String(port), LARGE_LOG_CASES: JSON.stringify(cases) };
    const r = spawnSync(quota ? 'systemd-run' : 'xvfb-run', [...(quota ? ['--user', '--scope', '-q', '-p', `CPUQuota=${quota}`, 'xvfb-run'] : []), '-a', path.join(desktop, 'node_modules/.bin/electron'), '--no-sandbox', path.join(dir, 'harness.cjs')], { cwd: dir, encoding: 'utf8', timeout: 1_200_000, maxBuffer: 64 * 1024 * 1024, env });
    for (const l of `${r.stdout}\n${r.stderr}`.split('\n')) if (l.startsWith('LARGE_LOG')) console.log(l);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
