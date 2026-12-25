// Screenshots and checks of the §32 host surfaces. See abilities-files.vite.config.ts.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/cl-call-test/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/usr/bin/google-chrome';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5447/harness/abilities-files.html';
const OUT = process.argv[2];
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const errors = [];
const SIZES = [['1000x720-dark', 1000, 720, 1, 'dark'], ['1000x720-light', 1000, 720, 1, 'light'], ['1366x768-dark', 1366, 768, 1, 'dark'], ['1920x1080-light', 1920, 1080, 1, 'light'], ['1366x768-scale15-dark', 1366, 768, 1.5, 'dark']];
/** Anything of ours that leaves the window, or is cut without saying so. */
const overflow = () => {
    const bad = [];
    for (const n of document.querySelectorAll('[class*="mapp-xfer"], [class*="mapp-share"], [class*="mapp-drop"], .dlg-card')) {
        const r = n.getBoundingClientRect();
        if (r.width && (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1) && !n.closest('.mapp-share-rows, .dlg-body, [class*="DialogBody"]')) bad.push(`outside ${n.className}`);
        if (n.clientWidth && n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).textOverflow !== 'ellipsis' && !String(n.className).includes('bar')) bad.push(`cut ${n.className}`);
    }
    return bad;
};
try {
    for (const [size, width, height, dpr, theme] of SIZES) {
        const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion: 'reduce' });
        const page = await ctx.newPage();
        page.setDefaultTimeout(180000);
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
        await page.goto(`${BASE}?theme=${theme}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
        for (let i = 0; i < 3; i++) {
            try { await page.waitForFunction(() => window.__booted === true, null, { timeout: 90000 }); break; }
            catch { await page.reload({ waitUntil: 'domcontentloaded' }); }
        }
        const shot = async (name) => { await sleep(500); console.log(name, size, 'overflow:', JSON.stringify(await page.evaluate(overflow))); await page.screenshot({ path: `${OUT}/${name}-${size}.png` }); };
        // drop zone: the frame says a file is over it, as the prelude does
        await page.evaluate(() => window.__h.target());
        const dt = await page.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(['abc'], 'mod.zip')); return d; });
        await page.dispatchEvent('body', 'dragover', { dataTransfer: dt });
        const zone = page.locator('[data-cl-app-drop]');
        await zone.waitFor({ timeout: 5000 });
        await page.dispatchEvent('[data-cl-app-drop]', 'dragover', { dataTransfer: dt });
        // A real drag repeats `dragover`; the zone goes half a second after the last one.
        await page.evaluate((d) => { window.__over = setInterval(() => window.dispatchEvent(new DragEvent('dragover', { dataTransfer: d })), 100); }, dt);
        await shot('1-drop');
        await page.dispatchEvent('[data-cl-app-drop]', 'drop', { dataTransfer: dt });
        await page.evaluate(() => clearInterval(window.__over));
        await sleep(400);
        console.log('dropped', JSON.stringify(await page.evaluate(() => window.__dropped?.map((f) => f.name))), 'zone left', await zone.count());
        // transfers
        await page.evaluate(() => window.__h.rows());
        const chip = page.locator('.mapp-xfer-chip');
        await chip.waitFor();
        await shot('2-chip');
        await chip.focus();
        await page.keyboard.press('Enter');
        await page.locator('[data-testid="transfer-row"]').first().waitFor();
        await shot('3-transfers');
        const focused = [];
        for (let i = 0; i < 10; i++) { await page.keyboard.press('Tab'); focused.push(await page.evaluate(() => (document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent || document.activeElement?.closest('label')?.textContent || '').trim().slice(0, 28))); }
        console.log('tab order', JSON.stringify(focused));
        await page.getByRole('button', { name: /^Cancel results/ }).focus();
        await page.keyboard.press('Enter');
        await sleep(300);
        console.log('after cancel', await page.locator('[data-testid="transfer-row"][data-state="canceled"]').count());
        await page.keyboard.press('Escape');
        await sleep(400);
        console.log('escape closes', (await page.locator('[data-testid="transfer-row"]').count()) === 0);
        // share
        await page.evaluate(() => window.__h.share());
        await page.locator('.mapp-share-row').first().waitFor();
        await shot('4-share');
        await page.locator('.mapp-share-row').nth(1).focus();
        await page.keyboard.press('Enter');
        await sleep(600);
        console.log('shared to', await page.evaluate(() => window.__opened), 'closed', await page.evaluate(() => window.__shareDone));
        await ctx.close();
    }
} finally { await browser.close(); }
console.log('errors:', errors.slice(0, 8));
