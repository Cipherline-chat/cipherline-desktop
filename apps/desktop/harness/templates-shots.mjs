// Screenshots + layout checks of the template picker, preview, apply review and Settings card at 1000x720, 1440x900 @2x and 1920x1080, dark + light.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5323/harness/templates.html';
const OUT = process.env.OUT ?? '/tmp/templates-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// [name, width, height, deviceScaleFactor]: the desktop minimum, a laptop at HiDPI, and a large monitor
const sizes = [['1000x720', 1000, 720, 1], ['1440x900@2x', 1440, 900, 2], ['1920x1080', 1920, 1080, 1]];
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) failures++; };
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    for (const theme of ['dark', 'light']) {
        for (const [name, w, h, dpr] of sizes) {
            const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
            const page = await ctx.newPage();
            page.on('pageerror', (e) => { failures++; console.log('FAIL pageerror ' + e.message); });
            const go = async (scene, extra = '') => { await page.goto(`${BASE}?scene=${scene}&theme=${theme}${extra}`, { waitUntil: 'domcontentloaded', timeout: 120000 }); await page.waitForSelector('.mcard, .dock-card', { timeout: 120000 }).catch(() => undefined); await sleep(900); };
            const fits = async (sel, label) => {
                const b = await page.locator(sel).first().boundingBox();
                check(!!b && b.x >= 0 && b.y >= 0 && b.x + b.width <= w + 0.5 && b.y + b.height <= h + 0.5, `${label} fits ${name} ${theme}${b ? ` (${Math.round(b.width)}x${Math.round(b.height)})` : ''}`);
                const over = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
                check(!over, `${label} has no horizontal overflow ${name} ${theme}`);
            };
            const shot = async (id) => { await page.screenshot({ path: `${OUT}/${id}-${theme}-${name}.png` }); console.log(`SHOT ${OUT}/${id}-${theme}-${name}.png`); };

            // ---- the picker (Create a Server)
            await go('picker');
            await fits('.mcard', 'picker');
            const cards = await page.locator('button.tpl-card').count();
            check(cards === 7, `picker shows the Discord template import, Blank + the 5 short-list templates (${cards})`);
            await page.locator('button.tpl-card').first().focus();
            await page.keyboard.press('ArrowRight');
            const second = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
            check(second === 'tpl-blank', `arrow keys move between cards (focus on ${second})`);
            await shot('picker');

            // ---- the picker as the owner sees it: no job runner (so Friends hangout + the two community templates), and the desktop's Discord import
            await go('picker', '&runner=off&guild=1');
            await fits('.mcard', 'picker (runner off)');
            const ids = await page.locator('button.tpl-card').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
            check(JSON.stringify(ids) === JSON.stringify(['import-discord-server', 'tpl-discord-template', 'tpl-blank', 'tpl-friends', 'tpl-community', 'tpl-private-community']), `runner off: the six starts in order (${ids.join(', ')})`);
            // rows: [top, [heights]] in order; every row full (no orphan card) and one height per row
            const rows = await page.locator('button.tpl-card').evaluateAll((els) => {
                const by = new Map();
                for (const e of els) { const r = e.getBoundingClientRect(); const k = Math.round(r.top); by.set(k, [...(by.get(k) ?? []), Math.round(r.height)]); }
                return [...by.values()];
            });
            check(rows.length > 1 && rows.every((r) => r.length === rows[0].length), `runner off: the cards fill every row, no orphan (${rows.map((r) => r.length).join('+')})`);
            check(rows.every((r) => new Set(r).size === 1), `runner off: cards in a row share one height (${rows.map((r) => r.join('/')).join(' | ')})`);
            const clipped = await page.locator('button.tpl-card .tpl-chip').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().right > e.closest('button').getBoundingClientRect().right + 0.5).length);
            check(clipped === 0, `runner off: no chip spills out of its card (${clipped})`);
            const bodyScroll = await page.locator('.dlg-body').first().evaluate((e) => e.scrollHeight > e.clientHeight + 1);
            check(!bodyScroll, 'runner off: the gallery needs no scrolling');
            const tagLines = await page.locator('button.tpl-card .tpl-tag').evaluateAll((els) => els.map((e) => {
                const r = document.createRange(); r.selectNodeContents(e);
                return [e.closest('button').getAttribute('data-testid'), new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size];
            }));
            check(tagLines.every(([, n]) => n <= 2), `runner off: every card description fits in two lines (${tagLines.map(([id, n]) => `${id}=${n}`).join(', ')})`);
            await shot('picker-runner-off');
            await go('preview', '&template=community');
            await fits('.mcard', 'preview community');
            await shot('preview-community');
            await go('preview', '&template=private-community');
            await fits('.mcard', 'preview private community');
            await shot('preview-private-community');

            // ---- the preview
            await go('preview', '&template=gaming');
            await fits('.mcard', 'preview');
            const hasTree = await page.locator('.tpl-tree').count();
            check(hasTree === 1, 'preview draws the channel tree');
            await shot('preview');
            await go('preview', '&template=support');
            await shot('preview-support');

            // ---- the apply dialog: pick, review (keep stronger), review (template's settings: decision + red rows + type-to-confirm)
            await go('pick');
            await fits('.mcard', 'apply pick');
            await shot('apply-pick');
            await go('review');
            await fits('.mcard', 'apply review');
            await shot('apply-review');
            await go('review', '&merge=template');
            await fits('.mcard', 'apply review (template settings)');
            check((await page.locator('[data-testid="tpl-type-confirm"]').count()) === 1, 'a big or weakening change asks for the template name');
            check(await page.locator('[data-testid="tpl-apply"] button').isDisabled(), 'Apply stays disabled until the name is typed');
            await page.locator('[data-testid="tpl-type-input"]').fill('Gaming community');
            check(!(await page.locator('[data-testid="tpl-apply"] button').isDisabled()), 'typing the name enables Apply');
            await shot('apply-review-confirm');
            await page.locator('[data-testid="tpl-apply"] button').click();
            await sleep(1400);
            check((await page.locator('[data-testid="tpl-done"]').count()) === 1, 'apply finishes on the Done step');
            await shot('apply-done');

            // ---- Server Settings card
            await go('settings', '&pending=1');
            check((await page.locator('[data-testid="tpl-finish"]').count()) === 1, 'Finish setting up is offered when steps are pending');
            await shot('settings-card');
            await ctx.close();
        }
    }
} finally { await browser.close(); }
process.exit(failures ? 1 : 0);
