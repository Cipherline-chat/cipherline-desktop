// Create-from-template in the REAL dev Electron (this worktree's main + preload + renderer), signed in through the real login
// screen, against an ISOLATED local API (never the shared dev stack, staging or prod). For each template it creates a server
// and records the result panel ("Your server is ready" + the outcome sentence), then the harness caller checks the database.
//
//   npx tsc -p tsconfig.electron.json
//   VITE_API_HOST=127.0.0.1:<api> npx vite --port <vite> --strictPort --host 127.0.0.1 &
//   OUT=<dir> VITE_PORT=<vite> API_PORT=<api> ACCOUNT=<accounts.json>:<name> TEMPLATES=gaming,support PROFILE=<dir> \
//     xvfb-run -a -s "-screen 0 1600x1000x24" node harness/template-cards-electron.mjs
//
// Every host except loopback resolves to NOTFOUND inside Chromium, so nothing can reach a Cipherline server.
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const { _electron } = require('/home/antigravity/Cipherline/node_modules/playwright-core');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');
const OUT = process.env.OUT;
const VITE = process.env.VITE_PORT ?? '5296';
const API = process.env.API_PORT ?? '13962';
const [ACC_FILE, ACC_NAME] = (process.env.ACCOUNT ?? '').split(':');
const account = JSON.parse(fs.readFileSync(ACC_FILE, 'utf8'))[ACC_NAME];
const TEMPLATES = (process.env.TEMPLATES ?? 'gaming').split(',').filter(Boolean);
const PROFILE = process.env.PROFILE;
if (!OUT || !PROFILE || !account) throw new Error('OUT, PROFILE and ACCOUNT are required');
if (!/^\d+$/.test(API) || !/^\d+$/.test(VITE)) throw new Error('ports must be numbers (loopback only)');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(PROFILE, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const API_LOG = process.env.API_LOG;
/** Every 6-digit code the isolated API "emailed" to `addr`, oldest first (its mail goes to the log when no provider is set). */
const emailCodes = (addr) => {
    if (!API_LOG) return [];
    return fs.readFileSync(API_LOG, 'utf8').split('Email to ').slice(1).filter((b) => b.startsWith(addr))
        .map((b) => b.match(/code is:\s*(\d{6})/)?.[1] ?? b.match(/\b(\d{6})\b/)?.[1]).filter(Boolean);
};

const app = await _electron.launch({
    executablePath: path.join(APP, 'node_modules/electron/dist/electron'),
    args: [APP, '--no-sandbox', `--user-data-dir=${PROFILE}`, '--password-store=basic', '--force-device-scale-factor=1',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'],
    cwd: APP,
    env: { ...process.env, VITE_DEV_SERVER_URL: `http://127.0.0.1:${VITE}`, VITE_API_HOST: `127.0.0.1:${API}`, ELECTRON_ENABLE_LOGGING: '1' },
    timeout: 120000,
});
const answerKeyringDialog = () => {
    try {
        const id = execFileSync('xdotool', ['search', '--name', 'Encryption at rest disabled'], { encoding: 'utf8' }).trim().split('\n')[0];
        if (id) { execFileSync('xdotool', ['windowfocus', '--sync', id]); execFileSync('xdotool', ['key', '--window', id, 'Return']); }
    } catch { /* not up */ }
};
let win = null;
for (let i = 0; i < 240 && !win; i++) {
    win = app.windows().find((w) => w.url().startsWith(`http://127.0.0.1:${VITE}`)) ?? null;
    if (!win) { answerKeyringDialog(); await sleep(500); }
}
if (!win) throw new Error('no main window');
const consoleLog = [];
win.on('console', (m) => consoleLog.push(`[${m.type()}] ${m.text().slice(0, 400)}`));
win.on('pageerror', (e) => consoleLog.push(`[pageerror] ${String(e).slice(0, 400)}`));
const shot = async (name) => { try { await win.screenshot({ path: path.join(OUT, `${name}.png`) }); } catch { /* window gone */ } };
const finish = async (code) => {
    fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
    fs.writeFileSync(path.join(OUT, 'console.log'), consoleLog.join('\n'));
    try { await app.close(); } catch { /* already */ }
    process.exit(code);
};

try {
    await win.setViewportSize?.({ width: 1440, height: 900 }).catch(() => {});
    // Signed in already (a reused profile), or sign in through the real form.
    const rail = win.locator('[title="Create or Join Server"]:visible, [aria-label="Create or Join Server"]:visible').first();
    const email = win.locator('input[placeholder="Email"]').first();
    for (let i = 0; i < 120; i++) {
        answerKeyringDialog();
        if (await rail.isVisible().catch(() => false) || await email.isVisible().catch(() => false)) break;
        await sleep(500);
    }
    if (!(await rail.isVisible().catch(() => false))) {
        const sentBefore = emailCodes(account.email).length;
        let typed = false;
        await email.fill(account.email);
        await win.locator('input[placeholder="Password"]').first().fill(account.password);
        await win.keyboard.press('Enter');
        // A new device signing in gets an emailed 6-digit code: the isolated API prints its mail to API_LOG.
        for (let i = 0; i < 180 && !(await rail.isVisible().catch(() => false)); i++) {
            if (await win.getByText('Two-step verification').isVisible().catch(() => false)) {
                const codes = emailCodes(account.email);
                if (codes.length > sentBefore && !typed) {
                    typed = true;
                    await win.keyboard.type(codes[codes.length - 1], { delay: 60 });
                }
            }
            // A brand-new device has no history: start fresh (the template servers are created on this device).
            const fresh = win.getByText('Start fresh', { exact: true });
            if (await fresh.isVisible().catch(() => false)) await fresh.click();
            await sleep(500);
        }
        await rail.waitFor({ state: 'visible', timeout: 30000 });
    }
    await sleep(4000); // first-run hydration: device registration, key upload
    // First-run dialogs on a new device: storage periods.
    for (let i = 0; i < 20; i++) {
        const rec = win.getByRole('button', { name: 'Use recommended' });
        if (await rec.isVisible().catch(() => false)) { await rec.click(); await sleep(800); continue; }
        if (await rail.isVisible().catch(() => false) && i > 3) break;
        await sleep(500);
    }
    await shot('00-signed-in');

    for (const id of TEMPLATES) {
        // Close anything first-run left open.
        for (let k = 0; k < 3; k++) await win.keyboard.press('Escape').catch(() => {});
        await rail.scrollIntoViewIfNeeded().catch(() => {});
        await rail.click({ force: true });
        await win.locator('button.ctxm-row', { hasText: 'Create Server' }).first().click();
        await win.locator(`[data-testid="tpl-${id}"]`).first().click({ timeout: 20000 });
        const name = `T ${id} ${Date.now() % 100000}`;
        await win.locator('[data-testid="tpl-name"]').fill(name);
        const t0 = Date.now();
        await win.locator('[data-testid="tpl-create"] button').click();
        await win.getByText('Your server is ready').waitFor({ state: 'visible', timeout: 120000 });
        const ms = Date.now() - t0;
        const status = await win.locator('.tpl-note[role="status"]').first().textContent().catch(() => null);
        const steps = await win.locator('[data-testid="tpl-progress"] li').evaluateAll((lis) => lis.map((li) => `${li.getAttribute('data-state')}: ${li.textContent?.trim()}`));
        await shot(`tpl-${id}`);
        results.push({ template: id, name, ms, status, steps });
        console.log(`${id}\t${ms}ms\t${status ?? '(no outcome line)'}\t${steps.join(' | ')}`);
        await win.getByRole('button', { name: 'Open my server' }).click({ force: true, timeout: 5000 }).catch(() => win.keyboard.press('Escape'));
        // Optional: open the card's channel and confirm it renders as a decrypted card, not a key-wait placeholder.
        if (process.env.OPEN_CHANNEL) {
            await sleep(3000);
            await win.getByText(process.env.OPEN_CHANNEL, { exact: true }).first().click({ force: true });
            await sleep(4000);
            const body = await win.locator('main, [role="main"], body').first().innerText().catch(() => '');
            results[results.length - 1].opened = { channel: process.env.OPEN_CHANNEL, waitingForKeys: /waiting for (channel )?keys|can.t be decrypted|couldn.t decrypt/i.test(body) };
            await shot(`tpl-${id}-${process.env.OPEN_CHANNEL}`);
        }
        await sleep(Number(process.env.PACE_MS ?? 21000)); // background mints settle; also stays under the create bucket (3 a minute)
    }
    await shot('zz-end');
    await finish(0);
} catch (e) {
    console.log('HARNESS ERROR', e?.message ?? e);
    console.log(consoleLog.slice(-30).join('\n'));
    await shot('_error');
    await finish(1);
}
