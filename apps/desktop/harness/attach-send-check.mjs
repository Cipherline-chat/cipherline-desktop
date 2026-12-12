// Instant attachment send, in the REAL ChatPane (harness page: gif-send-main.tsx). Every server step is slow; the picture (and the text
// typed with it) must be in the feed, and the composer free, long before the server answers. Then: a failed upload keeps the row with
// the red "!" and Retry delivers it; order on the wire is picture first, then the text.
//   GIF_PORT=5391 npx vite --config harness/gif-send.vite.config.ts   then   node harness/attach-send-check.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5391/harness/gif-send.html';
const OUT = process.env.OUT ?? '/tmp';
const PNG = readFileSync(new URL('./attach-send-sample.png', import.meta.url));
const INIT_DELAY = 2500, PUT_MS = 4000, POST_DELAY = 800;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0;
const check = (n, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${extra}`); };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const cases = (process.env.CASES ?? '1000x720:ok,1366x768:ok,1000x720:fail,1366x768:offline').split(',');
for (const c of cases) {
    const [size, mode] = c.split(':'); const [w, h] = size.split('x').map(Number);
    const page = await (await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 })).newPage();
    const posts = []; const errs = []; let puts = 0; let failNext = mode !== 'ok'; const asked = [];
    page.on('pageerror', e => errs.push(e.message));
    await page.route('**/*', async route => {
        const req = route.request(); const u = req.url();
        if (u.startsWith(new URL(BASE).origin) || u.startsWith('blob:') || u.startsWith('data:')) return route.continue();
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        asked.push(`${req.method()} ${u}`);
        const json = b => route.fulfill({ contentType: 'application/json', body: JSON.stringify(b), headers: cors });
        if (u.endsWith('/attachments/initiate')) { await sleep(INIT_DELAY); return json({ attachment_id: `att-real-${asked.length}`, upload_url: 'http://127.0.0.1:9/put' }); }
        if (u.endsWith('/put')) {
            puts++;
            if (failNext) { failNext = false; if (mode === 'offline') return route.abort('internetdisconnected'); await sleep(1000); return route.fulfill({ status: 500, headers: cors }); }
            await sleep(PUT_MS); return route.fulfill({ status: 200, headers: cors });
        }
        if (u.includes('/channels/') && u.endsWith('/messages') && req.method() === 'POST') {
            await sleep(POST_DELAY); posts.push(JSON.parse(Buffer.from(req.postDataJSON().ciphertext_b64, 'base64').toString()));
            return json({ id: `server-row-${posts.length}`, sender_user_id: 'a0000000-0000-4000-8000-000000000001', created_at: new Date().toISOString() });
        }
        return route.abort();
    });
    await page.goto(BASE, { timeout: 60000 });
    await page.waitForFunction(() => window.__booted, null, { timeout: 60000 });
    await page.locator('input[type="file"][multiple]').setInputFiles({ name: 'beach.png', mimeType: 'image/png', buffer: PNG });
    const box = page.locator('[contenteditable="true"]').first();
    await box.click();
    await page.keyboard.type('look at this');
    await page.screenshot({ path: `${OUT}/attach-${size}-${mode}-0-staged.png` });
    const t0 = Date.now();
    await page.keyboard.press('Enter');
    const img = page.locator('[id^="msg-"] img[src^="blob:"]');
    await img.first().waitFor({ timeout: 400 }).catch(() => {});
    await page.screenshot({ path: `${OUT}/attach-${size}-${mode}-0b-half-second-after-enter.png` });
    await img.first().waitFor({ timeout: 12000 });
    const shownMs = Date.now() - t0;
    const textRow = page.locator('[id^="msg-"]', { hasText: 'look at this' });
    await textRow.first().waitFor({ timeout: 3000 }).catch(() => {});
    const textMs = Date.now() - t0;
    const boxText = (await box.innerText()).trim();
    // A staged chip is the composer's own picture, outside any feed row.
    const stagedLeft = await page.evaluate(() => [...document.querySelectorAll('img[alt="beach.png"]')].filter(i => !i.closest('[id^="msg-"]')).length);
    check(`${size} ${mode}: picture in the feed before the server answered`, shownMs < 1000 && posts.length === 0, `${shownMs} ms`);
    check(`${size} ${mode}: text in the feed at once too`, textMs < 1500 && posts.length === 0, `${textMs} ms`);
    check(`${size} ${mode}: composer free (empty, nothing staged)`, boxText === '' && stagedLeft === 0, `box="${boxText}" staged=${stagedLeft}`);
    const order = await page.evaluate(() => window.__rows.slice(-2).map(r => r.content?.type));
    check(`${size} ${mode}: picture row above the text row`, order[0] === 'attachment' && order[1] === 'text', order.join(','));
    if (mode === 'ok') {
        await page.locator('[data-upload-progress]').first().waitFor({ timeout: 6000 }).catch(() => {});
        check(`${size} ${mode}: upload progress drawn on the picture`, await page.locator('[data-upload-progress]').count() === 1);
        await page.screenshot({ path: `${OUT}/attach-${size}-${mode}-1-uploading.png` });
    } else {
        const retry = page.getByRole('button', { name: /not delivered|retry|not sent/i }).first();
        await retry.waitFor({ timeout: 20000 }).catch(async (e) => { console.log('rows:', JSON.stringify(await page.evaluate(() => window.__rows.map(r => [r.id, r.content?.type, r.send_state, r.send_error])))); throw e; });
        check(`${size} ${mode}: failed upload keeps the row, sends nothing`, posts.length === 0 && await img.count() === 1, `posts=${posts.length}`);
        await page.screenshot({ path: `${OUT}/attach-${size}-${mode}-1-failed.png` });
        await retry.click();
        await page.getByText('Retry', { exact: true }).first().click({ timeout: 3000 }).catch(() => {});
        await page.screenshot({ path: `${OUT}/attach-${size}-${mode}-2-retrying.png` });
    }
    for (let i = 0; i < 400 && posts.length < 2; i++) await sleep(100);
    await page.waitForFunction(() => window.__rows.filter(r => String(r.id).startsWith('server-row')).length === 2 && window.__rows.every(r => !r.send_state), null, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(600);
    // A failed message never holds back what was typed after it (the instant-send rule for text too): the text goes, the picture follows on Retry.
    const want = mode === 'ok' ? 'attachment,text' : 'text,attachment';
    check(`${size} ${mode}: delivered once each (${want})`, posts.length === 2 && posts.map(p => p.type).join(',') === want, posts.map(p => p.type).join(','));
    const att = posts.find(p => p.type === 'attachment') ?? {};
    check(`${size} ${mode}: wire content names the uploaded file and its key, never the placeholder`, /^att-real/.test(att.attachment_id ?? '') && !!att.file_key_b64 && !!att.file_nonce_b64 && !JSON.stringify(posts).includes('local-'), `${att.attachment_id} puts=${puts}`);
    check(`${size} ${mode}: nothing asked about a placeholder`, !asked.some(a => a.includes('local-')));
    check(`${size} ${mode}: picture still shown after delivery, no progress left`, await img.count() === 1 && await page.locator('[data-upload-progress]').count() === 0);
    // Overflow: nothing wider than the window.
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`${size} ${mode}: no horizontal overflow`, over <= 0, `${over}px`);
    check(`${size} ${mode}: no page errors`, errs.length === 0, errs.join(' | '));
    await page.screenshot({ path: `${OUT}/attach-${size}-${mode}-3-sent.png` });
    await page.context().close();
}
await browser.close();
process.exit(failures ? 1 : 0);
