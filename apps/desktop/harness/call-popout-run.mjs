// The call pop-out in a real Electron, with a real end-to-end encrypted LiveKit call.
//   node harness/call-popout-run.mjs <out dir> [--no-build] [--only fps,theme] [--no-switches] [--scale 1.5]
//   ... --app [--kind group] [--theme light]   the whole call (CallPane) in the app's frame, call-popout-app-main.tsx
//   ... --app --only joined,sharpInBoth [--no-congestion-control]   how long a large video stays coarse, in both windows in turn
// Starts its OWN throw-away LiveKit container on 127.0.0.1 (removed at the end) and its own X display with a window manager.
// Needs: docker, Xvfb, xfwm4, xdotool.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { AccessToken } from 'livekit-server-sdk';

const here = path.dirname(fileURLToPath(import.meta.url)), desktop = path.resolve(here, '..');
const args = process.argv.slice(2), flag = (n) => args.includes(n), val = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const outDir = path.resolve(args[0]); const dist = path.join(outDir, 'dist'), shots = path.join(outDir, 'shots');
fs.mkdirSync(shots, { recursive: true });
const sh = (c, a, o = {}) => execFileSync(c, a, { cwd: desktop, encoding: 'utf8', ...o });
if (!flag('--no-build')) sh('npx', ['vite', 'build', ...(flag('--dev') ? ['--mode', 'development'] : []), '--config', flag('--app') ? 'harness/call-popout-app.vite.config.ts' : 'harness/call-popout.vite.config.ts'], { env: { ...process.env, OUT_DIR: dist }, stdio: 'inherit' });
sh('npx', ['esbuild', 'harness/call-popout-electron.ts', '--bundle', '--platform=node', '--format=cjs', '--external:electron', `--outfile=${outDir}/main.cjs`, '--log-level=error']);
sh('npx', ['esbuild', 'electron/__fixtures__/call-popout-preload.ts', '--bundle', '--platform=node', '--format=cjs', '--external:electron', `--outfile=${outDir}/preload.cjs`, '--log-level=error']);

const [P, T, U] = [26880, 26881, 26882], name = `callpopout-livekit-${process.pid}`, KEY = 'devkey', SECRET = randomBytes(24).toString('hex');
sh('docker', ['run', '-d', '--rm', '--name', name, '-p', `127.0.0.1:${P}:${P}`, '-p', `127.0.0.1:${T}:${T}`, '-p', `127.0.0.1:${U}:${U}/udp`, 'livekit/livekit-server:v1.13.11',
    '--config-body', `port: ${P}\nrtc: {tcp_port: ${T}, udp_port: ${U}, use_external_ip: false, node_ip: 127.0.0.1, enable_loopback_candidate: false${flag('--no-congestion-control') ? ', congestion_control: {enabled: false}' : ''}}\nkeys: {${KEY}: ${SECRET}}\n`]);
const kids = [];
let code = 1;
try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${P}/`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 250)); }
    const token = (id, nm) => { const t = new AccessToken(KEY, SECRET, { identity: id, name: nm, ttl: '1h' }); t.addGrant({ room: 'popout', roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true }); return t.toJwt(); };
    const peers = {}; for (const [id, nm] of flag('--app') ? [['elena', 'Elena'], ['kenji', 'kenji'], ['mira', 'mira_b'], ['sam', 'Sam']] : [['bob', 'Bob Okoye'], ['amy', 'Amy 🌊'], ['cat', 'Catarina van den Berg-Hollister'], ['dan', 'Dan']]) peers[id] = await token(id, nm);
    const conf = { lk: `ws://127.0.0.1:${P}`, key: randomBytes(32).toString('base64'), me: await token('me', flag('--app') ? 'Robin' : 'Me'), peers };
    // Two monitors next to each other and a strip for the process that plays the other people.
    const display = await new Promise((ok, no) => { const x = spawn('Xvfb', ['-displayfd', '1', '-screen', '0', '4240x1080x24', '-nolisten', 'tcp'], { stdio: ['ignore', 'pipe', 'ignore'] }); kids.push(x); x.stdout.once('data', (d) => ok(`:${String(d).trim()}`)); x.once('error', no); });
    const env = { ...process.env, DISPLAY: display, XDG_CONFIG_HOME: path.join(outDir, 'config'), CONF: JSON.stringify(conf), DIST: dist, SHOTS: shots, PRELOAD: `${outDir}/preload.cjs`, APP_SWITCHES: flag('--no-switches') ? '0' : '1', ...(val('--only') ? { ONLY: val('--only') } : {}), ...(flag('--app') ? { SCENE: 'app', KIND: val('--kind') ?? 'server', THEME: val('--theme') ?? 'dark' } : {}) };
    delete env.WAYLAND_DISPLAY; delete env.DBUS_SESSION_BUS_ADDRESS;
    for (const a of [['left', '1920/500x1080/280+0+0', 'screen'], ['right', '1920/500x1080/280+1920+0', 'none'], ['side', '400/100x1080/280+3840+0', 'none']]) spawnSync('xrandr', ['--setmonitor', ...a], { env });
    kids.push(spawn('xfwm4', ['--compositor=off', '--sm-client-disable'], { env, stdio: 'ignore' }));
    await new Promise((r) => setTimeout(r, 1_000));
    const r = spawn(path.join(desktop, 'node_modules/.bin/electron'), ['--no-sandbox', ...(flag('--app') ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] : []), ...(val('--scale') ? [`--force-device-scale-factor=${val('--scale')}`] : []), `${outDir}/main.cjs`], { env, cwd: outDir });
    kids.push(r);
    let text = ''; for (const s of [r.stdout, r.stderr]) s.on('data', (d) => { text += d; process.stdout.write(String(d).split('\n').filter((l) => l.startsWith('# ')).map((l) => `${l}\n`).join('')); });
    await new Promise((d) => r.once('exit', d));
    const line = text.split('\n').find((l) => l.startsWith('CALLPOP '));
    if (!line) console.log(text.slice(-3000)); else { const o = JSON.parse(line.slice(8)); fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(o, null, 1)); console.log(o.error ?? 'finished', 'console errors:', JSON.stringify(o.consoleErrors ?? null)); code = o.error ? 1 : 0; }
} finally {
    for (const k of kids.reverse()) try { k.kill(); } catch { /* gone */ }
    spawnSync('docker', ['rm', '-f', name]);
}
process.exit(code);
