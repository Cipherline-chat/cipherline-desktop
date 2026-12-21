#!/usr/bin/env node
// Two people in a REAL LiveKit room (the local dev LiveKit from docker compose, never prod). The speaker talks (a steady tone
// as the mic) and plays a soundboard sound made by the real shelf encoder; the listener's MiniappSoundReceiver follows
// their Soundboard volume. Checks: the sound arrives on its own track, turning the Soundboard off stops the sound but the
// speaker is still heard, and turning it back on brings the sound back.
//
//   node apps/desktop/src/miniapps/callsound/browser/run.mjs --pw <playwright-core dir> --chrome <chromium>
//        [--url ws://127.0.0.1:7880] [--env /home/antigravity/Cipherline/.env] [--e2ee] [--free]
// --e2ee: both people use the call's frame encryption (key provider + worker), as a real call does.
// --free: the speaker's token is the FREE-account grant (canPublishSources microphone + unknown, as calls.service.ts mints it);
//         without `unknown` LiveKit refuses the sound track and the Soundboard showed "internal error".
// LIVEKIT_API_KEY / LIVEKIT_API_SECRET are read from --env (the dev stack's .env) and never printed.
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, '../../../..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const url = arg('--url', 'ws://127.0.0.1:7880');
const envFile = arg('--env', resolve(desktop, '../../.env'));
const req = createRequire(join(desktop, 'package.json'));
const { AccessToken } = req('livekit-server-sdk');
const { chromium } = createRequire(import.meta.url)(arg('--pw'));

const stub = join(here, 'stubs.ts');
const out = await build({
    entryPoints: [join(here, 'page.ts')], bundle: true, write: false, format: 'iife', target: 'chrome120', logLevel: 'error',
    nodePaths: [join(desktop, 'node_modules'), resolve(desktop, '../../node_modules')],
    plugins: [{ name: 'stub', setup(b) { b.onResolve({ filter: /utils\/secureLocalStore$|utils\/audioOutput$|\.\.\/\.\.\/i18n$/ }, () => ({ path: stub })); } }],
});
const js = out.outputFiles[0].text;

const env = Object.fromEntries(readFileSync(envFile, 'utf8').split('\n').filter((l) => /^LIVEKIT_API_(KEY|SECRET)=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^"|"$/g, '')]));
const room = `p8-soundcheck-${Date.now()}`;
const e2ee = process.argv.includes('--e2ee'), free = process.argv.includes('--free');
// A token carrying `unknown` in canPublishSources (livekit-server-sdk cannot write it, so sign by hand like the API does).
const freeTok = (id, sources) => {
    const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'); const h = b({ alg: 'HS256', typ: 'JWT' }); const now = Math.floor(Date.now() / 1000);
    const p = b({ iss: env.LIVEKIT_API_KEY, sub: id, nbf: now - 5, exp: now + 300, video: { roomJoin: true, room, canPublish: true, canSubscribe: true, canPublishSources: sources } });
    return `${h}.${p}.${createHmac('sha256', env.LIVEKIT_API_SECRET).update(`${h}.${p}`).digest('base64url')}`;
};
const tok = async (id) => {
    if (free && id.startsWith('speaker')) return freeTok(id, process.argv.includes('--free-broken') ? ['microphone'] : ['microphone', 'unknown']);
    const t = new AccessToken(env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, { identity: id, ttl: 300 });
    t.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true });
    return t.toJwt();
};

const srv = http.createServer((q, r) => {
    if (q.url === '/e2ee.worker.mjs') { r.setHeader('content-type', 'text/javascript'); r.end(readFileSync(join(desktop, '../../node_modules/livekit-client/dist/livekit-client.e2ee.worker.mjs'))); return; }
    if (q.url === '/page.js') { r.setHeader('content-type', 'text/javascript'); r.end(js); return; }
    r.setHeader('content-type', 'text/html'); r.end('<!doctype html><script src="/page.js"></script>');
}).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const base = `http://localhost:${srv.address().port}/`;
const browser = await chromium.launch({ executablePath: arg('--chrome'), headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const open = async () => { const p = await (await browser.newContext()).newPage(); p.on('pageerror', (e) => console.log('page error:', e.message)); await p.goto(base); return p; };
const A = await open(), B = await open();
await A.evaluate(([u, t, e]) => window.join(u, t, 'speaker', e), [url, await tok('speaker-a'), e2ee]);
await B.evaluate(([u, t, e]) => window.join(u, t, 'listener', e), [url, await tok('listener-b'), e2ee]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (n, ok, d) => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${JSON.stringify(d)}`); };
const HEARD = 0.001;

await wait(2500);
let s = await B.evaluate(() => window.state());
check('listener hears the speaker', s.microphone?.subscribed && s.microphone.level > HEARD, s);

await B.evaluate(() => window.setVol(100));
await A.evaluate(() => window.play());
await wait(1500);
s = await B.evaluate(() => window.state());
check('Soundboard 100: the sound arrives on its own miniapp_sound track', s.miniapp_sound?.subscribed && s.miniapp_sound.level > HEARD, s);
check('Soundboard 100: the speaker is still heard', s.microphone?.level > HEARD, s);

await wait(2500);
await B.evaluate(() => window.setVol(0));
await wait(500);
await A.evaluate(() => window.play());
await wait(1500);
s = await B.evaluate(() => window.state());
check('Soundboard off: the sound track is not received', s.miniapp_sound && !s.miniapp_sound.subscribed, s);
check('Soundboard off: the speaker is still heard', s.microphone?.subscribed && s.microphone.level > HEARD, s);

await wait(2500);
await B.evaluate(() => window.setVol(60));
await wait(300);
await A.evaluate(() => window.play());
await wait(1500);
s = await B.evaluate(() => window.state());
check('Soundboard back to 60: the sound is received again', s.miniapp_sound?.subscribed && s.miniapp_sound.level > HEARD, s);

await A.evaluate(() => window.room.disconnect());
await B.evaluate(() => window.room.disconnect());
await browser.close();
srv.close();
console.log(`${results.filter(Boolean).length}/${results.length} passed (room ${room})`);
process.exit(results.every(Boolean) ? 0 : 1);
