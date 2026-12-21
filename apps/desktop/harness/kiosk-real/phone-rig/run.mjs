// The hostile website on a phone (contract 9.7): serves it on fixed local ports, writes down what the rig app and the pages report.
//   node run.mjs build <scratch folder>          bundle and sign the rig app with $MINIAPPS_RELEASE_KEY (throw-away keys only)
//   node run.mjs serve <site bundle> <folder with k.pem and c.pem> <output folder>
// The phone's core must be a test build: CL_CARGO_FEATURES=dev-release-key CL_WEB_SLOT_TEST=<this computer>:18443 (cipherline-native,
// core/cl-sync/src/miniapps/web.rs). "The local network" of the attack is the phone's own 127.0.0.1:18444, sent here:
//   adb reverse tcp:18444 tcp:18444      or      ssh -R 18443:127.0.0.1:18443 -R 18444:127.0.0.1:18444 <mac>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)); const repo = path.resolve(here, '../../../../..');
const [what, a, certs, out] = process.argv.slice(2);
if (what === 'build') {
    execFileSync('node', [`${repo}/packages/miniapps-builtin/build.mjs`, here, '--out', a], { stdio: 'inherit' });
} else if (what === 'serve') {
    const { startSite, navCases, STATES_WANT } = await import(pathToFileURL(path.resolve(a)).href);
    const cases = navCases(18444);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-web-phone-')); for (const f of ['k.pem', 'c.pem']) fs.copyFileSync(path.join(certs, f), path.join(tmp, f));
    const site = await startSite(path.resolve(here, '../../../electron/miniapps/__fixtures__/web-site'), tmp, cases.map((c) => c[1]));
    const pass = (from, to) => net.createServer((s) => { const t = net.connect(to, '127.0.0.1'); s.pipe(t).pipe(s); for (const x of [s, t]) x.on('error', () => { s.destroy(); t.destroy(); }); }).listen(from, '127.0.0.1');
    const base = Number(process.env.WEB_RIG_PORT ?? 18443); pass(base, site.port); pass(base + 1, site.lanPort);
    fs.mkdirSync(out, { recursive: true });
    let seen = 0; let atSeen = 0; let lastTold = ''; const nav = {}; const states = {};
    const write = () => fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({
        tried: site.reports.map((r) => Object.keys(r).length), through: site.reports.map((r) => Object.entries(r).filter(([, v]) => v.escaped).map(([k, v]) => `${k}: ${v.detail}`)),
        nav, states, lanHits: site.lanHits, udp: site.udp(), evil: site.hits.filter((h) => h.host === 'evil.example.org').map((h) => `${h.method} ${h.path}`), serviceWorker: site.hits.filter((h) => h.path === '/sw.js').length,
        referrers: [...new Set(site.hits.filter((h) => h.path === '/attack').map((h) => h.headers.referer ?? ''))], namesUs: [...new Set(site.hits.flatMap((h) => Object.entries(h.headers).filter(([k, v]) => /cipherline|webview|; wv|x-requested-with/i.test(`${k}: ${v}`)).map(([k, v]) => `${h.method} ${h.path} (${h.headers['sec-fetch-dest'] ?? '?'}) ${k}: ${v}`)))],
        agent: [...new Set(site.hits.map((h) => h.headers['user-agent']))], asked: [...new Set(site.hits.map((h) => h.host))], posts: site.posts, reports: site.reports,
    }, null, 1));
    let where = '';
    setInterval(() => {
        for (; atSeen < site.at.length; atSeen++) { const { host, page } = site.at[atSeen]; const t = JSON.stringify({ host, ...page }); if (!page.url.includes('/note')) where = page.url.replace(/[?&]do=\d+/, ''); if (t !== lastTold) { lastTold = t; console.log('PAGE ' + t); } }
        for (; seen < site.notes.length; seen++) {
            const n = site.notes[seen]; const m = /^nav (\d+)=(.*)$/.exec(n); const s = /^state (.*)=(.*)$/.exec(n);
            if (m) { const [name, , want] = cases[m[1]]; const got = m[2].startsWith('stopped') ? m[2] : where; nav[name] = got; console.log(`${got === want ? 'ok   ' : 'WRONG'} nav ${name}: ${got}${got === want ? '' : `  (want ${want})`}`); }
            else if (s) { states[s[1]] = s[2]; console.log(`${s[2] === STATES_WANT[s[1]] ? 'ok   ' : 'WRONG'} state ${s[1]}: ${s[2]}${s[2] === STATES_WANT[s[1]] ? '' : `  (want ${STATES_WANT[s[1]]})`}`); } else console.log('NOTE ' + n);
            write();
        }
        if (site.reports.length !== (globalThis.said ?? 0)) { globalThis.said = site.reports.length; const r = site.reports.at(-1); console.log(`ATTACK ${Object.keys(r).length} tried, through: ${JSON.stringify(Object.entries(r).filter(([, v]) => v.escaped).map(([k, v]) => `${k}: ${v.detail}`))}`); write(); }
    }, 300);
    console.log(`the hostile website is up on ${base}, "the local network" on ${base + 1}`);
    for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { write(); site.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(0); });
} else { console.error('usage: run.mjs build <folder> | serve <site bundle> <certs> <out>'); process.exit(2); }
