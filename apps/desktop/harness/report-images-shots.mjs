// Make a suggestion with pictures added: screenshots + overflow check in real Chromium.
//   SR_PORT=5547 npx vite --config harness/settings-redesign.vite.config.ts
//   SR_PORT=5547 node harness/report-images-shots.mjs <outDir>
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/opt/pw-browsers/chromium';
const SR = `http://127.0.0.1:${process.env.RI_PORT ?? 5548}/harness/report-images.html`;
const OUT = process.argv[2] ?? '/tmp/report-images-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const SIZES = [
    ['1000x720', 1000, 720, 1],
    ['1366x768', 1366, 768, 1],
    ['1920x1080', 1920, 1080, 1],
    ['1280x800@1.5', 1280, 800, 1.5],
];

/** Anything inside the dialog (or the card) that leaves the window or overflows its box sideways. */
async function overflow(page, sel) {
    return page.evaluate((sel) => {
        const root = document.querySelector(sel);
        if (!root) return [`${sel} missing`];
        const vw = innerWidth, vh = innerHeight, bad = [];
        const r0 = root.getBoundingClientRect();
        if (r0.left < 0 || r0.right > vw + 0.5 || r0.top < 0 || r0.bottom > vh + 0.5) bad.push(`${sel} leaves the window ${JSON.stringify([r0.left, r0.top, r0.right, r0.bottom].map(Math.round))}`);
        for (const el of root.querySelectorAll('*')) {
            const r = el.getBoundingClientRect();
            if (!r.width) continue;
            if (r.right > r0.right + 1 || r.left < r0.left - 1) bad.push(`${el.tagName}.${el.className} sticks out sideways`);
            if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible' && el.tagName !== 'TEXTAREA' && el.tagName !== 'INPUT') bad.push(`${el.tagName}.${el.className} scrolls sideways`);
        }
        if (document.documentElement.scrollWidth > vw + 1) bad.push('page scrolls sideways');
        return bad.slice(0, 8);
    }, sel);
}


// Four small distinct PNGs made on the fly (a 1x1 pixel is enough to prove the flow; sizes show in thumbs).
import zlib from 'node:zlib';
function png(w, h, rgb) {
    const raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = rgb[0] + (x % 40); raw[o + 1] = rgb[1] + (y % 40); raw[o + 2] = rgb[2]; } }
    const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
    const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const files = [[200, 120, [200, 60, 60]], [300, 200, [60, 200, 60]], [160, 160, [60, 60, 200]], [400, 100, [200, 200, 60]], [100, 100, [90, 90, 90]]]
    .map(([w, h, c], i) => ({ name: `shot${i}.png`, mimeType: 'image/png', buffer: png(w, h, c) }));

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const problems = [];
try {
    for (const [name, w, h, dpr] of SIZES) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
        const page = await ctx.newPage();
        page.setDefaultTimeout(180000);
        page.on('pageerror', e => problems.push(`${name}: pageerror ${e.message}`));
        await page.goto(SR, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.__booted === true);
        await page.waitForSelector('.sg-card');
        await sleep(800);
        await page.click('.sg-cats >> text=New feature');
        await page.fill('#sg-title', 'Pictures in feedback');
        await page.setInputFiles('[data-testid="ri-input"]', files.slice(0, 2));
        await page.waitForSelector('.ri-thumb');
        await sleep(500);
        await page.screenshot({ path: `${OUT}/two-pictures-${name}.png` });
        for (const p of await overflow(page, '.sg-card')) problems.push(`${name} two: ${p}`);
        // Five picked, only four kept, add button disabled, message shown.
        await page.setInputFiles('[data-testid="ri-input"]', files.slice(2));
        await page.waitForFunction(() => document.querySelectorAll('.ri-thumbs .ri-thumb').length === 4);
        await sleep(400);
        const full = await page.evaluate(() => ({ n: document.querySelectorAll('.ri-thumbs .ri-thumb').length, disabled: document.querySelector('.ri-add').disabled, err: document.querySelector('.ri-picker .rp-err')?.textContent ?? '' }));
        console.log(name, JSON.stringify(full));
        if (full.n !== 4 || !full.disabled || !full.err) problems.push(`${name}: limit not enforced ${JSON.stringify(full)}`);
        await page.screenshot({ path: `${OUT}/four-pictures-${name}.png` });
        for (const p of await overflow(page, '.sg-card')) problems.push(`${name} four: ${p}`);
        // Remove one.
        await page.click('.ri-thumbs .ri-thumb:first-child .ri-x');
        await sleep(200);
        const after = await page.evaluate(() => document.querySelectorAll('.ri-thumbs .ri-thumb').length);
        if (after !== 3) problems.push(`${name}: remove failed (${after})`);
        // Send: the uploads go through with the stored id.
        await page.click('text=Send suggestion');
        await page.waitForSelector('text=Thanks, we got it');
        const up = await page.evaluate(() => window.__uploads);
        if (up.length !== 1 || up[0].id !== 'abc' || up[0].n !== 3) problems.push(`${name}: upload call wrong ${JSON.stringify(up)}`);
        await page.screenshot({ path: `${OUT}/sent-${name}.png` });
        await page.click('text=Send another');
        await sleep(300);
        await page.setInputFiles('[data-testid="ri-input"]', files.slice(0, 1));
        await page.waitForSelector('.ri-thumb');
        // Bad type refused.
        await page.setInputFiles('[data-testid="ri-input"]', [{ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') }]);
        await sleep(300);
        const bad = await page.evaluate(() => document.querySelector('.ri-picker .rp-err')?.textContent ?? '');
        if (!/PNG, JPEG/.test(bad)) problems.push(`${name}: bad type not refused (${bad})`);
        if (name === '1000x720') {
            await page.addStyleTag({ content: '.sg-card .ri-thumbs { min-width: 1400px; }' });
            await sleep(200);
            const caught = await overflow(page, '.sg-card');
            console.log('broken case caught:', caught.length > 0);
            if (!caught.length) problems.push('overflow check did NOT catch the broken case');
        }
        await ctx.close();
    }
} finally {
    await browser.close();
}
console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'no overflow or page errors');
