// Screenshots and checks of §37 helpers in App settings and the risky-call window. See abilities-helper.vite.config.ts.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5437/harness/abilities-helper.html';
const OUT = process.argv[2];
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const errors = [];
const SIZES = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['1366x768-x1.5', 1366, 768, 1.5]];
/** Anything that sticks out of the window's card sideways, or a page that scrolls sideways. */
const overflow = (page) => page.evaluate(() => {
    const card = document.querySelector('.dlg-card') ?? document.body;
    const box = card.getBoundingClientRect();
    const out = [...card.querySelectorAll('*')].filter((n) => { const r = n.getBoundingClientRect(); return r.width && (r.right > box.right + 1 || r.left < box.left - 1); }).map((n) => n.className || n.tagName);
    if (document.documentElement.scrollWidth > innerWidth) out.push('page');
    if (box.right > innerWidth + 1 || box.bottom > innerHeight + 1 || box.top < -1) out.push('card-outside-window');
    return out.slice(0, 6);
});
async function open(state, theme, [, width, height, dpr]) {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(120000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${BASE}?state=${state}&theme=${theme}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
    for (let i = 0; i < 3; i++) {
        try { await page.waitForFunction(() => window.__booted === true, null, { timeout: 45000 }); break; }
        catch { await page.reload({ waitUntil: 'domcontentloaded' }); }
    }
    await sleep(900);
    return { ctx, page };
}
const press = async (page, name) => { await page.getByRole('button', { name }).click(); await sleep(700); };
const STATES = {
    none: async () => {}, waiting: (p) => press(p, 'Connect a helper'), claimed: async (p) => { await press(p, 'Connect a helper'); await sleep(2500); },
    expired: async (p) => { await press(p, 'Connect a helper'); }, wrong: async (p) => { await press(p, 'Connect a helper'); await sleep(2500); },
    locked: async (p) => { await press(p, 'Connect a helper'); await sleep(2500); }, nomatch: async (p) => { await press(p, 'Connect a helper'); await sleep(2500); await press(p, 'They do not match'); },
    connected: async () => {}, lost: async () => {}, unreviewed: async () => {}, broken: async () => {},
    log: (p) => press(p, 'Show what was done'), risky: async () => {},
};
try {
    for (const [state, go] of process.env.ONLY_FLOWS ? [] : Object.entries(STATES)) {
        for (const theme of ['dark', 'light']) {
            for (const size of SIZES) {
                const { ctx, page } = await open(state, theme, size);
                await go(page);
                const over = await overflow(page);
                if (over.length) console.log('OVERFLOW', state, theme, size[0], JSON.stringify(over));
                await page.screenshot({ path: `${OUT}/${state}-${theme}-${size[0]}.png` });
                await ctx.close();
            }
        }
        console.log('done', state);
    }
    // The check must be able to fail: one broken case.
    {
        const { ctx, page } = await open('connected', 'dark', SIZES[0]);
        await page.addStyleTag({ content: '.mapp-helper-row{width:900px;flex-shrink:0}' });
        await sleep(300);
        console.log('broken-on-purpose is caught:', (await overflow(page)).length > 0);
        await ctx.close();
    }
    // Keyboard only: pair, type a name, tick, confirm; and a stray Enter on the risky window says no.
    {
        const { ctx, page } = await open('claimed', 'dark', SIZES[0]);
        const tabTo = async (name) => {
            for (let i = 0; i < 25; i++) {
                const at = await page.evaluate(() => { const e = document.activeElement; return e?.getAttribute('aria-label') || e?.textContent?.trim() || e?.getAttribute('type') || ''; });
                if (at === name) return true;
                await page.keyboard.press('Tab');
            }
            return false;
        };
        console.log('reach Connect a helper', await tabTo('Connect a helper'));
        await page.keyboard.press('Enter');
        await sleep(3000);
        console.log('name has focus', await page.evaluate(() => document.activeElement?.getAttribute('placeholder')));
        await page.keyboard.type('Race server');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Space');
        console.log('reach confirm', await tabTo('The words match: connect'));
        await sleep(900);
        await page.screenshot({ path: `${OUT}/keyboard-ready-to-confirm.png` });
        await page.keyboard.press('Enter');
        await sleep(800);
        console.log('said', await page.locator('.mapp-helper-done').textContent().catch(() => null));
        await ctx.close();
        const r = await open('risky', 'dark', SIZES[0]);
        await r.page.keyboard.press('Enter');
        console.log('stray Enter answers', await r.page.title());
        await r.ctx.close();
        const c = await open('connected', 'dark', SIZES[0]);
        await c.page.getByRole('button', { name: 'Disconnect' }).first().click(); await sleep(700);
        await c.page.screenshot({ path: `${OUT}/disconnect-asks.png` });
        await c.page.getByRole('button', { name: 'Disconnect' }).last().click();
        await sleep(800);
        await c.page.screenshot({ path: `${OUT}/disconnected.png` });
        console.log('after disconnect', await c.page.locator('.mapp-helper [role="status"]').first().textContent());
        await c.ctx.close();
    }
} finally { await browser.close(); }
console.log('errors:', errors);
