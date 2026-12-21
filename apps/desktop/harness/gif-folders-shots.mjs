// Drives gif-folders-main.tsx (real ChatPane): GIF picker folders, Favorites → KLIPY fallback, and the
// shared emoji / GIF / sticker picker shell, at the owner's window sizes in dark and light.
//   GIF_PORT=5393 npx vite --config harness/gif-folders.vite.config.ts &
//   OUT=/tmp/shots GIFS=/path/to/hx-gifs node harness/gif-folders-shots.mjs [--before]
// --before: the base build (no folders): only the opening and shell shots, no folder assertions.
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/usr/bin/google-chrome';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5393/harness/gif-folders.html';
const OUT = process.env.OUT ?? '/tmp/gif-folders-shots';
const GIFS = process.env.GIFS;
const BEFORE = process.argv.includes('--before');
const TAG = BEFORE ? 'before' : 'after';
mkdirSync(OUT, { recursive: true });
let failures = 0;
const check = (n, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${extra}`); };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const gifBytes = i => readFileSync(`${GIFS}/${i % 10}.gif`);
const klipyItem = i => ({
    type: 'gif', slug: `zebra-${i}`, title: `zebra ${i}`,
    file: {
        sm: { gif: { url: `https://static.klipy.com/hx/${i % 10}.gif`, width: 200, height: 150 } },
        md: { gif: { url: `https://static.klipy.com/hx/${i % 10}.gif`, width: 200, height: 150 } },
    },
});

/** Everything inside the picker stays inside the window, and nothing in it scrolls sideways. */
async function layoutProblems(page, sel) {
    return page.evaluate((sel) => {
        const out = [];
        const root = document.querySelector(sel);
        if (!root) return ['picker not found'];
        const W = innerWidth, H = innerHeight;
        const r = root.getBoundingClientRect();
        if (r.left < 0 || r.top < 0 || r.right > W + 0.5 || r.bottom > H + 0.5) out.push(`picker off-screen ${JSON.stringify([r.left, r.top, r.right, r.bottom])} in ${W}x${H}`);
        for (const el of root.querySelectorAll('*')) {
            const cs = getComputedStyle(el);
            if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1) out.push(`h-scroll in ${el.className || el.tagName}`);
            const b = el.getBoundingClientRect();
            if (b.width && b.height && cs.position !== 'fixed' && (b.right > r.right + 1 || b.left < r.left - 1)) out.push(`clipped sideways: ${(el.className || el.tagName).toString().slice(0, 40)}`);
        }
        return [...new Set(out)].slice(0, 8);
    }, sel);
}

const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox'] });
const sizes = [[1000, 720, 1], [1366, 768, 1], [1920, 1080, 1], [1366, 768, 1.5]];
for (const theme of ['dark', 'light']) for (const [w, h, dsf] of sizes) {
    const label = `${theme}-${w}x${h}${dsf > 1 ? '@1.5x' : ''}`;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
    const page = await ctx.newPage();
    const errs = []; const klipyAsks = [];
    page.on('pageerror', e => errs.push(e.message));
    await page.route('**/*', async route => {
        const req = route.request(); const u = req.url();
        const m = u.match(/\/hx-gifs\/(\d+)\.gif$/);
        if (m) return route.fulfill({ body: gifBytes(+m[1]), contentType: 'image/gif' });
        if (u.startsWith(new URL(BASE).origin) || u.startsWith('blob:') || u.startsWith('data:')) return route.continue();
        const s = u.match(/static\.klipy\.com\/hx\/(\d+)\.gif/);
        if (s) return route.fulfill({ body: gifBytes(+s[1]), contentType: 'image/gif', headers: cors });
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        if (u.includes('api.klipy.com')) {
            klipyAsks.push(u.replace(/\/v1\/[^/]+\//, '/v1/<key>/'));
            const items = Array.from({ length: 9 }, (_, i) => klipyItem(i));
            return route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify({ result: true, data: { data: items, current_page: 1, has_next: false } }) });
        }
        if (u.endsWith('/stickers')) return route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify({ servers: [] }) });
        return route.abort();
    });
    await page.goto(`${BASE}?theme=${theme}`, { timeout: 90000 });
    await page.waitForFunction(() => window.__booted, null, { timeout: 90000 });
    await page.waitForTimeout(400);

    // ── GIF picker: opens on Favorites, nothing sent to KLIPY ──
    await page.click('button[title="GIF"]');
    const picker = '[role="dialog"][aria-label="GIF picker"]';
    await page.waitForSelector(picker);
    await page.waitForTimeout(900);
    const selected = await page.locator(`${picker} [role="tab"][aria-selected="true"]`).first().innerText({ timeout: 5000 }).catch(() => '(no selected tab)');
    check(`${label}: opens on Favorites`, /favorites/i.test(selected), selected);
    check(`${label}: opening sends nothing to KLIPY`, klipyAsks.length === 0, klipyAsks.join(' '));
    check(`${label}: GIF picker layout`, (await layoutProblems(page, picker)).length === 0, (await layoutProblems(page, picker)).join('; '));
    await page.screenshot({ path: `${OUT}/${TAG}-${label}-gif.png` });

    if (!BEFORE) {
        const railBtns = await page.locator(`${picker} nav[aria-label="Favorite folders"] button`).count();
        check(`${label}: rail has Favorites + 4 folders + New folder`, railBtns === 6, String(railBtns));
        // Rail jump to a folder.
        await page.locator(`${picker} nav button[aria-label="Cats & dogs"]`).click();
        await page.waitForTimeout(600);
        check(`${label}: rail marks the folder it jumped to`, await page.locator(`${picker} nav button[aria-label="Cats & dogs"]`).getAttribute('aria-current') === 'true');
        if (theme === 'dark' && w === 1366 && dsf === 1) await page.screenshot({ path: `${OUT}/${TAG}-${label}-gif-folder.png` });

        // Move menu from a tile's folder button.
        await page.locator(`${picker} nav button[aria-label="Favorites"]`).click();
        await page.waitForTimeout(500);
        const tile = page.locator(`${picker} [data-gif-section="fav"] .gif-cell`).first();
        await tile.hover();
        await tile.locator('.gif-folder-btn').click();
        const menu = page.locator('[role="menu"][aria-label="Move to folder"]');
        await menu.waitFor();
        const menuBox = await menu.boundingBox();
        check(`${label}: move menu inside the window`, menuBox && menuBox.x >= 0 && menuBox.y >= 0 && menuBox.x + menuBox.width <= w && menuBox.y + menuBox.height <= h, JSON.stringify(menuBox));
        await page.screenshot({ path: `${OUT}/${TAG}-${label}-gif-move-menu.png` });
        const before = await page.locator(`${picker} [data-gif-section] >> nth=3`).getAttribute('data-gif-section');
        await menu.getByRole('menuitemcheckbox', { name: 'Work memes' }).click();
        await page.waitForTimeout(400);
        const workCount = await page.locator(`${picker} section[aria-label="Work memes"] .gif-cell`).count();
        check(`${label}: moved into Work memes`, workCount === 2, `${workCount} (section ${before})`);
        check(`${label}: picker still open after the menu`, await page.locator(picker).count() === 1);

        // Favorites search: a local hit sends nothing; a miss falls through to KLIPY under a divider.
        const search = page.locator(`${picker} input[aria-label="Search your favorites"]`);
        await search.fill('coffee');
        await page.waitForTimeout(900);
        check(`${label}: a matching favorites search stays local`, klipyAsks.length === 0, klipyAsks.join(' '));
        await search.fill('zebra');
        await page.waitForSelector(`${picker} .gif-divider`);
        await page.locator(`${picker} [role="grid"][aria-label^="KLIPY results"]`).waitFor({ timeout: 5000 });
        await page.waitForTimeout(500);
        check(`${label}: a miss asks KLIPY once, with the query`, klipyAsks.length === 1 && /\/search\?.*q=zebra/.test(klipyAsks[0]), klipyAsks.join(' '));
        check(`${label}: fallback layout`, (await layoutProblems(page, picker)).length === 0, (await layoutProblems(page, picker)).join('; '));
        await page.screenshot({ path: `${OUT}/${TAG}-${label}-gif-fallback.png` });
        await search.fill('');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
    } else {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
    }

    // ── Sticker + emoji pickers: same shell colour ──
    await page.click('button[title="Stickers"]');
    const stk = '[role="dialog"][aria-label="Sticker picker"]';
    await page.waitForSelector(stk);
    await page.waitForTimeout(600);
    check(`${label}: sticker picker layout`, (await layoutProblems(page, stk)).length === 0, (await layoutProblems(page, stk)).join('; '));
    await page.screenshot({ path: `${OUT}/${TAG}-${label}-sticker.png` });
    const stkBg = await page.locator(stk).evaluate(el => getComputedStyle(el).backgroundColor);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await page.click('button[title="Emoji"]');
    await page.waitForSelector('[data-cl-emoji-picker]');
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${OUT}/${TAG}-${label}-emoji.png` });
    const emoBg = await page.locator('[data-cl-emoji-picker]').evaluate(el => getComputedStyle(el).backgroundColor);
    await page.keyboard.press('Escape');
    await page.click('button[title="GIF"]');
    await page.waitForSelector(picker);
    const gifBg = await page.locator(picker).evaluate(el => getComputedStyle(el).backgroundColor);
    check(`${label}: sticker, emoji and GIF pickers share one background`, stkBg === emoBg && emoBg === gifBg, `sticker ${stkBg} / emoji ${emoBg} / gif ${gifBg}`);
    check(`${label}: no page errors`, errs.length === 0, errs.slice(0, 3).join(' | '));
    await ctx.close();
}

// The layout check itself must catch a picker pushed off-screen (a deliberately broken case).
{
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
    const page = await ctx.newPage();
    await page.setContent('<div id="p" style="position:fixed;right:-200px;bottom:10px;width:400px;height:300px"><div style="overflow-x:auto;width:100px"><div style="width:300px">x</div></div></div>');
    const probs = await layoutProblems(page, '#p');
    check('broken case: off-screen picker and sideways scroll are both caught', probs.some(p => p.startsWith('picker off-screen')) && probs.some(p => p.startsWith('h-scroll')), probs.join('; '));
    await ctx.close();
}
await browser.close();
console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
