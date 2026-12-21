// App links read cleanly in chat (2026-12-15, contract §9.5): the `links` scene of the app-settings-tab harness, whose messages
// are drawn by the REAL text pipeline (stripBareCardLinks, the formatter, ChatPane's renderTextWithMentions) and the REAL chip.
//   AST_PORT=5483 npx vite --config harness/app-settings-tab.vite.config.ts
//   BASE=http://127.0.0.1:5483/harness/app-settings-tab.html OUT=<dir> node harness/app-link-text-shots.mjs
// Checks: a message that is only app links shows no text (just chips, a `_`-ending title included); an app link in words reads
// `cipherline.chat/app/…`; nothing opens by itself; a click on the short text opens the app like the chip (or says "You can't
// open this app"); Ctrl+C gives the whole link back; no overflow at the owner's four sizes, dark and light. The layout check is
// proven on ?broken=1 (a 1400px chip) and on a link text forced not to wrap: both MUST be caught.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.7977.30/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5483/harness/app-settings-tab.html';
const OUT = process.env.OUT ?? '/tmp/app-link-text-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1706, 960, 1.5]];
const INSTALL = '00000000-0000-4000-8000-000000000003';
const results = [];
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); results.push({ ok: !!ok, msg }); if (!ok) failures++; return !!ok; };
const consoleNoise = /Origin trial controlled feature not enabled|Download the React DevTools|\[vite\]/;

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
function listen(page) {
    const errs = [];
    page.on('pageerror', e => errs.push(`pageerror: ${String(e).slice(0, 200)}`));
    page.on('console', m => { if (m.type() === 'error' && !consoleNoise.test(m.text())) errs.push(`console: ${m.text().slice(0, 200)}`); });
    return errs;
}
async function open(page, theme, extra = '') {
    await page.goto(`${BASE}?app=forms&scene=links&theme=${theme}&fresh=1${extra}`, { timeout: 240000 });
    await page.waitForFunction(() => window.__ready === true && document.querySelectorAll('.mapp-applink').length >= 4, null, { timeout: 120000 });
    await page.evaluate(() => document.fonts.ready);
    await sleep(300);
}
/** Anything off screen, sticking out of its message, or cut off without an ellipsis. */
async function layout(page) {
    return page.evaluate(() => {
        const out = [];
        const vw = innerWidth;
        if (document.scrollingElement.scrollWidth > vw + 1) out.push(`page scrolls sideways (${document.scrollingElement.scrollWidth} > ${vw})`);
        const chat = document.querySelector('[data-testid=chat]').getBoundingClientRect();
        for (const msg of document.querySelectorAll('[data-testid=msg]')) {
            const col = msg.querySelector('.cl-msg-col').getBoundingClientRect();
            for (const el of msg.querySelectorAll('*')) {
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height) continue;
                if (r.right > col.right + 1 || r.left < col.left - 1 - 52) { out.push(`${msg.dataset.who}: ${String(el.className || el.tagName).slice(0, 40)} sticks out (${Math.round(r.left)}-${Math.round(r.right)} vs ${Math.round(col.left)}-${Math.round(col.right)})`); break; }
                if (r.right > chat.right + 1) { out.push(`${msg.dataset.who}: ${String(el.className || el.tagName).slice(0, 40)} leaves the chat pane`); break; }
            }
            for (const el of msg.querySelectorAll('*')) {
                const cs = getComputedStyle(el);
                if (el.children.length === 0 && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && /(hidden|clip)/.test(cs.overflowX) && cs.textOverflow !== 'ellipsis') { out.push(`${msg.dataset.who}: text clipped in ${String(el.className || el.tagName).slice(0, 40)}`); break; }
            }
        }
        return out;
    });
}
const msgs = (page) => page.evaluate(() => [...document.querySelectorAll('[data-testid=msg]')].map(m => ({
    who: m.dataset.who,
    text: m.querySelector('[data-testid=msg-text]')?.textContent ?? null,
    links: [...m.querySelectorAll('[data-testid=msg-text] [role=link]')].map(a => ({ text: a.textContent, full: a.getAttribute('data-full-url'), title: a.getAttribute('title'), label: a.getAttribute('aria-label') })),
    chips: [...m.querySelectorAll('.mapp-applink-title')].map(c => c.textContent),
})));

const summary = { when: new Date().toISOString(), shots: [] };
try {
    // ── Proof the layout check works: two deliberate breakages must be caught. ──
    {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
        const page = await ctx.newPage();
        await open(page, 'dark', '&broken=1');
        const a = await layout(page);
        check(a.length > 0, `layout check catches the deliberately broken 1400px chip (${a[0] ?? 'nothing found'})`);
        await page.screenshot({ path: join(OUT, 'broken-proof-chip-1000x720.png') });
        await open(page, 'dark');
        await page.addStyleTag({ content: '[data-testid=msg-text] [role=link]{white-space:nowrap!important;display:inline-block;min-width:900px}' });
        await sleep(200);
        const b = await layout(page);
        check(b.length > 0, `layout check catches a link text forced 900px wide (${b[0] ?? 'nothing found'})`);
        await page.screenshot({ path: join(OUT, 'broken-proof-text-1000x720.png') });
        await ctx.close();
    }

    // ── What the messages say, and what a click and a copy do (1366x768, dark). ──
    {
        const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
        const page = await ctx.newPage();
        const errs = listen(page);
        await open(page, 'dark');
        const m = Object.fromEntries((await msgs(page)).map(x => [x.who, x]));
        summary.messages = m;
        check(m.Rio && m.Rio.text === null && m.Rio.chips.length === 1, `a message that is only an app link shows no text, just its chip (${JSON.stringify(m.Rio)})`);
        check(m.Lee && m.Lee.text === null && m.Lee.chips.length === 2 && m.Lee.chips[0] === 'What should we play on Friday?', `two app links alone (one title ending in "_"): no text, two chips (${JSON.stringify(m.Lee?.chips)})`);
        check(m.Dawson && m.Dawson.text === 'Crew sign-ups are open, fill this in by Friday: cipherline.chat/app/…' && m.Dawson.chips.length === 1, `an app link in words reads short ("${m.Dawson?.text}")`);
        check(m.Dawson.links.length === 1 && m.Dawson.links[0].full?.startsWith(`https://cipherline.chat/app/${INSTALL}#o=`) && m.Dawson.links[0].title === 'Staff application for the Saturday tournament crew · cipherline.chat', `it stays a link; hover/screen reader: title + site, full link kept for copy (${JSON.stringify(m.Dawson.links[0]?.title)})`);
        check(m.Kai && m.Kai.text?.startsWith('cipherline.chat/app/…, can someone') && m.Kai.chips.length === 1, `a link followed by a comma keeps the comma after the ellipsis ("${m.Kai?.text}")`);
        check(Object.values(m).every(x => !(x.text ?? '').includes('#o=')), 'no message shows base64 any more');
        const before = await page.evaluate(() => ({ opened: window.__opened.length, api: window.__api.length }));
        check(before.opened === 0, 'nothing opened by itself');

        // Ctrl+C over the whole text gives the full link back.
        const copied = await page.evaluate(() => {
            const el = document.querySelector('[data-who=Dawson] [data-testid=msg-text]');
            const sel = getSelection(); const r = document.createRange(); r.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(r);
            let got = null;
            const grab = (e) => { got = e.clipboardData.getData('text/plain'); };
            document.addEventListener('copy', grab);
            document.execCommand('copy');
            document.removeEventListener('copy', grab);
            sel.removeAllRanges();
            return got;
        });
        check(typeof copied === 'string' && copied.startsWith('Crew sign-ups are open, fill this in by Friday: https://cipherline.chat/app/') && copied.includes('#o=') && !copied.includes('…'), `Ctrl+C gives the whole link back (${String(copied).slice(0, 90)}…)`);

        // A click on the short text opens the app like the chip (asks /me first).
        await page.locator('[data-who=Dawson] [data-testid=msg-text] [role=link]').click();
        await sleep(700);
        const after = await page.evaluate(() => ({ opened: window.__opened, me: window.__api.filter(a => /\/installs\/[^/]+\/me$/.test(a.path)).length }));
        check(after.opened.length === 1 && after.opened[0].installId === INSTALL && after.me >= 1, `clicking the short text opens Forms after asking the API (${JSON.stringify(after)})`);
        await page.screenshot({ path: join(OUT, 'works-click-opens-1366x768.png') });

        // Enter on the focused link works too.
        await page.locator('[data-who=Kai] [data-testid=msg-text] [role=link]').focus();
        await page.keyboard.press('Enter');
        await sleep(600);
        const enter = await page.evaluate(() => window.__opened.length);
        check(enter === 2, `Enter on a focused app link opens it too (${enter} opens)`);

        // An app link to an app this member does not have: the click says so and opens nothing.
        await page.locator('[data-who=Mo] [data-testid=msg-text] [role=link]').click();
        await sleep(600);
        const no = await page.evaluate(() => ({ opened: window.__opened.length, toast: document.body.innerText.includes('You can\'t open this app') }));
        check(no.opened === 2 && no.toast, `an app this member can't open: "You can't open this app", nothing opens (${JSON.stringify(no)})`);
        await page.screenshot({ path: join(OUT, 'works-cant-open-1366x768.png') });
        check(errs.length === 0, `no page errors ${errs.join(' | ')}`);
        await ctx.close();
    }

    // ── Four sizes, dark and light. ──
    for (const theme of ['dark', 'light']) for (const [label, w, h, dpr] of sizes) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
        const page = await ctx.newPage();
        const errs = listen(page);
        await open(page, theme);
        const probs = await layout(page);
        check(probs.length === 0, `links ${label} ${theme}: ${probs.join('; ') || 'clean'}`);
        const file = join(OUT, `links-${label}-${theme}.png`);
        await page.screenshot({ path: file });
        summary.shots.push(file);
        check(errs.length === 0, `links ${label} ${theme}: no page errors ${errs.join(' | ')}`);
        await ctx.close();
    }
} finally {
    await browser.close();
    writeFileSync(join(OUT, 'summary.json'), JSON.stringify({ ...summary, failures, results }, null, 1));
}
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
