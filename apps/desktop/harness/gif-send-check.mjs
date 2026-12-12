// Drives gif-send-main.tsx: every server step is held for DELAY ms; the picked GIF must be on screen well before that.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5391/harness/gif-send.html';
const OUT = process.env.OUT ?? '/tmp';
const DELAY = 2500;
const gif = Buffer.from('R0lGODlhAQABAIAAAP8AAP///yH5BAEAAAEALAAAAAABAAEAAAICRAEAOw==', 'base64');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const check = (n, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${extra}`); };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
for (const [w, h, kind, failUpload] of [[1000, 720, 'library', false], [1366, 768, 'klipy', false], [1920, 1080, 'library', true]]) {
    const page = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage();
    const posts = []; const errs = []; let puts = 0; let failNext = failUpload; const asked = [];
    page.on('pageerror', e => errs.push(e.message));
    await page.route('**/*', async route => {
        const req = route.request(); const u = req.url();
        if (u.startsWith(new URL(BASE).origin) || u.startsWith('blob:') || u.startsWith('data:')) return route.continue();
        if (u.includes('static.klipy.com')) return route.fulfill({ body: gif, contentType: 'image/gif', headers: cors });
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        asked.push(`${req.method()} ${u}`);
        const json = b => route.fulfill({ contentType: 'application/json', body: JSON.stringify(b), headers: cors });
        if (u.endsWith('/attachments/initiate')) { await sleep(DELAY); return json({ attachment_id: 'att-real', upload_url: 'http://127.0.0.1:9/put' }); }
        if (u.endsWith('/put')) { puts++; if (failNext) { failNext = false; return route.fulfill({ status: 500, headers: cors }); } return route.fulfill({ status: 200, headers: cors }); }
        if (u.includes('/channels/') && u.endsWith('/messages') && req.method() === 'POST') {
            await sleep(DELAY); posts.push(JSON.parse(Buffer.from(req.postDataJSON().ciphertext_b64, 'base64').toString()));
            return json({ id: 'server-row', sender_user_id: 'a0000000-0000-4000-8000-000000000001', created_at: new Date().toISOString() });
        }
        return route.abort();
    });
    await page.goto(BASE, { timeout: 60000 });
    await page.waitForFunction(() => window.__booted, null, { timeout: 60000 });
    await page.click('button[title="GIF"]');
    await page.getByRole('tab', { name: /favorites/i }).click().catch(() => {});
    const grid = page.getByRole('grid', { name: /favorite GIFs/i });
    await grid.waitFor();
    await page.waitForTimeout(700);
    // Newest first: the KLIPY favorite was added second.
    const cells = await grid.locator('button:not([aria-label="Remove from favorites"])').all();
    const t0 = Date.now();
    await cells[kind === 'klipy' ? 0 : 1].click();
    const img = kind === 'klipy' ? page.locator('[id^="msg-"] img[src*="static.klipy.com"]') : page.locator('[id^="msg-"] img[src^="blob:"]');
    await img.first().waitFor({ timeout: 8000 });
    const ms = Date.now() - t0;
    check(`${kind} ${w}: GIF on screen before the server answered`, ms < 1000 && posts.length === 0, `${ms} ms`);
    await page.screenshot({ path: `${OUT}/gif-${kind}-${w}-sending.png` });
    if (failUpload) {
        const retry = page.getByRole('button', { name: /not delivered|retry|not sent/i }).first();
        await retry.waitFor({ timeout: 15000 });
        check(`${kind} ${w}: failed upload sends nothing`, posts.length === 0);
        await retry.click();
        await page.getByText('Retry', { exact: true }).first().click({ timeout: 3000 }).catch(() => {});
    }
    for (let i = 0; i < 300 && !posts.length; i++) await sleep(100);
    await page.waitForFunction(() => window.__rows.some(r => r.id === 'server-row' && !r.send_state), null, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(500);
    const row = await page.evaluate(() => window.__rows.at(-1));
    const sent = posts[0] ?? {};
    check(`${kind} ${w}: delivered once`, posts.length === 1 && row.id === 'server-row' && !row.send_state, `posts=${posts.length} state=${row.send_state}`);
    if (kind === 'library') check(`${kind} ${w}: wire content names the uploaded file`, sent.attachment_id === 'att-real' && !!sent.file_key_b64 && puts === (failUpload ? 2 : 1), `${sent.attachment_id} puts=${puts}`);
    else check(`${kind} ${w}: wire content is the KLIPY reference`, sent.type === 'klipy_gif' && sent.slug === 'cat');
    check(`${kind} ${w}: picture still shown after delivery, nothing asked about a placeholder`, await img.count() === 1 && !asked.some(a => a.includes('local-')));
    check(`${kind} ${w}: no page errors`, errs.length === 0, errs.join(' | '));
    await page.screenshot({ path: `${OUT}/gif-${kind}-${w}-sent.png` });
}
await browser.close();
process.exit(failures ? 1 : 0);
