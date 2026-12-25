// Screenshots + checks of the emoji picker's "Other servers" group at four window sizes, plus Hide,
// the Hidden list, and a pick that is carried as bytes (p_ id).  env: OUT=<dir> PW_CHROMIUM_EXE BASE
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/usr/bin/google-chrome';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5533/harness/other-server-emojis.html';
const OUT = process.env.OUT ?? '/tmp/other-server-emojis';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1707, 960, 1.5]];
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failures++; };
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'], headless: true });

/** Inside the picker's shadow root. */
const inPicker = (p, fn, arg) => p.evaluate(([src, a]) => {
    const root = document.querySelector('em-emoji-picker')?.shadowRoot;
    return root ? new Function('root', 'a', src)(root, a) : null;
}, [fn, arg]);

async function openOtherTab(p) {
    await inPicker(p, `root.querySelector('#nav button[aria-label="Other servers"]')?.click(); return true;`);
    await sleep(500);
}
async function pickerBox(p) {
    return p.evaluate(() => {
        const el = document.querySelector('[data-cl-emoji-picker]');
        const r = el.getBoundingClientRect();
        return { l: r.left, t: r.top, r: r.right, b: r.bottom, vw: innerWidth, vh: innerHeight, sx: document.documentElement.scrollWidth };
    });
}
const inside = (b) => b.l >= 0 && b.t >= 0 && b.r <= b.vw && b.b <= b.vh && b.sx <= b.vw;

try {
    for (const ctx of ['server', 'dm']) {
        for (const [label, w, h, dpr] of sizes) {
            const page = await (await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr })).newPage();
            page.on('pageerror', e => { console.log('pageerror', e.message); failures++; });
            await page.goto(`${BASE}?ctx=${ctx}`, { timeout: 180_000 });
            await page.waitForSelector('em-emoji-picker');
            await sleep(1200);
            await openOtherTab(page);
            const tabs = await inPicker(page, `return [...root.querySelectorAll('#nav button')].map(b => b.getAttribute('aria-label'));`);
            const heads = await inPicker(page, `return [...root.querySelectorAll('.category[data-id="other_servers"] > .sticky')].map(h => h.firstChild?.textContent ?? '');`);
            const box = await pickerBox(page);
            check(inside(box), `[${ctx} ${label}] picker fully inside the window, no page scroll ${JSON.stringify(box)}`);
            check(tabs.filter(t => t === 'Other servers').length === 1 && !tabs.some(t => /Pixel|Book|Speedrun|Cipherline HQ/.test(t)), `[${ctx} ${label}] one "Other servers" tab, no per-server tabs: ${tabs.join(' | ')}`);
            const expected = ctx === 'dm'
                ? ['Other servers', 'Book Nook', 'Cipherline HQ', 'Pixel Art Club', 'Speedrunning Every Game...']
                : ['Other servers', 'Book Nook', 'Pixel Art Club', 'Speedrunning Every Game...'];
            check(JSON.stringify(heads) === JSON.stringify(expected), `[${ctx} ${label}] sections (open server and empty server left out): ${heads.join(' | ')}`);
            // Long server names must not push the Hide button out of the header.
            const clip = await inPicker(page, `const pr = root.host.getBoundingClientRect(); return [...root.querySelectorAll('button.cl-os-hide')].every(b => { const r = b.getBoundingClientRect(); return r.right <= pr.right + 0.5 && r.width > 20; });`);
            check(clip, `[${ctx} ${label}] every Hide button inside the picker`);
            const blank = await inPicker(page, `return [...root.querySelectorAll('.category[data-id="other_servers"] button:not([title="cl-empty-other"]) img[src*="cl-emoji="]')].length;`);
            const drawn = await inPicker(page, `return root.querySelectorAll('.category[data-id="other_servers"] img').length;`);
            check(blank === 0 && drawn > 1, `[${ctx} ${label}] other servers' images filled in (${drawn} drawn, ${blank} blank)`);
            await page.screenshot({ path: `${OUT}/${ctx}-${label}-other-servers.png` });
            await page.close();
        }
    }

    // Behaviour, once, at the minimum window in a DM.
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 720 }, deviceScaleFactor: 2 })).newPage();
    await page.goto(`${BASE}?ctx=dm`, { timeout: 180_000 });
    await page.waitForSelector('em-emoji-picker');
    await sleep(1200);
    await openOtherTab(page);
    // Hover a section so its Hide shows, then shoot it.
    const pixelHeader = await inPicker(page, `const h=[...root.querySelectorAll('.category[data-id="other_servers"] > .sticky')].find(x => x.textContent.startsWith('Pixel')); const r=h.getBoundingClientRect(); return {x:r.left+40,y:r.top+30};`);
    await page.mouse.move(pixelHeader.x, pixelHeader.y);
    await sleep(300);
    await page.screenshot({ path: `${OUT}/dm-hover-hide.png`, clip: await page.evaluate(() => { const r = document.querySelector('[data-cl-emoji-picker]').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; }) });
    // Pick an emoji from another server: must arrive as a p_ id with bytes filed.
    const catBox = await inPicker(page, `const r=root.querySelector('button[title="pixel_cat"]').getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2};`);
    await page.mouse.click(catBox.x, catBox.y);
    await sleep(600);
    const logText = await page.textContent('#log');
    const carried = await page.evaluate(() => [...window.__carried.entries()].map(([id, f]) => ({ id, ...f.meta, n: f.bytes.length })));
    check(/picked <:pixel_cat:p_[0-9a-f]{32}>/.test(logText) && carried.length === 1 && carried[0].mime === 'image/png' && carried[0].name === 'pixel_cat',
        `pick from another server arrives as a personal p_ token with its bytes filed: ${logText.trim()} ${JSON.stringify(carried)}`);
    // Hide Pixel Art Club.
    const hideBox = await inPicker(page, `const b=[...root.querySelectorAll('button.cl-os-hide')].find(x => x.title.includes('Pixel')); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2};`);
    await page.mouse.click(hideBox.x, hideBox.y);
    await sleep(2000);
    const after = await inPicker(page, `return { heads: [...root.querySelectorAll('.category[data-id="other_servers"] > .sticky')].map(h => h.firstChild?.textContent ?? ''), hidden: root.querySelector('button.cl-os-hidden')?.textContent ?? null, cat: !!root.querySelector('button[title="pixel_cat"]') };`);
    check(!after.heads.includes('Pixel Art Club') && after.hidden === 'Hidden (1)' && !after.cat, `Hide removes the section and its emojis, Hidden (1) appears: ${JSON.stringify(after)}`);
    const searchHidden = await inPicker(page, `const i=root.querySelector('input[type=search]'); i.value='pixel'; i.dispatchEvent(new Event('input',{bubbles:true})); return true;`);
    await sleep(400);
    const found = await inPicker(page, `return [...root.querySelectorAll('button[title^="pixel_"]')].length;`);
    check(searchHidden && found === 0, `search does not offer a hidden server's emojis (found ${found})`);
    await inPicker(page, `const i=root.querySelector('input[type=search]'); i.value=''; i.dispatchEvent(new Event('input',{bubbles:true})); return true;`);
    await sleep(400);
    await openOtherTab(page);
    await page.screenshot({ path: `${OUT}/dm-after-hide.png`, clip: await page.evaluate(() => { const r = document.querySelector('[data-cl-emoji-picker]').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; }) });
    // Open the Hidden list and show it again.
    const hiddenBox = await inPicker(page, `const r=root.querySelector('button.cl-os-hidden').getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2};`);
    await page.mouse.click(hiddenBox.x, hiddenBox.y);
    await sleep(400);
    const menu = await page.evaluate(() => { const m = document.querySelector('.ctxm'); if (!m) return null; const r = m.getBoundingClientRect(); return { text: m.textContent, inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight }; });
    check(!!menu && menu.text.includes('Show Pixel Art Club') && menu.inside, `Hidden list lists the server and stays on screen: ${JSON.stringify(menu)}`);
    await page.screenshot({ path: `${OUT}/dm-hidden-menu.png` });
    // A REAL mouse click (pointer + focus), not a synthetic one.
    await page.getByText('Show Pixel Art Club').click({ timeout: 10_000 });
    await sleep(2000);
    const back = await inPicker(page, `return { heads: [...root.querySelectorAll('.category[data-id="other_servers"] > .sticky')].map(h => h.firstChild?.textContent ?? ''), hidden: !!root.querySelector('button.cl-os-hidden') };`);
    check(back.heads.includes('Pixel Art Club') && !back.hidden, `Show brings it back and the Hidden button goes: ${JSON.stringify(back)}`);
    // Broken case: the check must catch a picker pushed off screen.
    await page.evaluate(() => { document.querySelector('[data-cl-emoji-picker]').style.right = '-200px'; });
    check(!inside(await pickerBox(page)), 'control: a picker moved off screen IS flagged by the inside check');
    await page.close();
} finally {
    await browser.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
