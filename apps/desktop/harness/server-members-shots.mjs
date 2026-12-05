// Server Settings → Members: screenshots + layout checks of the REAL page, driven by real clicks and keys.
//   PORT=5482 npx vite --config harness/server-members.vite.config.ts
//   OUT=<dir> LABEL=<x> SIZES=1000x720,1366x768 THEMES=dark,light node harness/server-members-shots.mjs [scene ...]
// NOSHOT=1 runs the checks only. Output: <OUT>/<LABEL>/<scene>__<theme>__<WxH>[@2x].png, findings on stdout.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? `http://127.0.0.1:${process.env.PORT ?? 5482}/harness/server-members.html`;
const OUT = (process.env.OUT ?? '/tmp/server-members') + '/' + (process.env.LABEL ?? 'after');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1), tag: wh + (dsf ? `@${dsf}x` : '') };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');

const row = (i) => `[data-member-row]:nth-of-type(${i + 1})`; // i-th member row, 1-based (the top spacer div is child 1)
const settle = (page, ms = 450) => page.waitForTimeout(ms);
const SCENES = {
    default: { s: 'default' },
    hover: { s: 'default', run: async p => { await p.hover(row(2)); } },
    selected: { s: 'default', run: async p => {
        await p.click(`${row(1)} .smp-check`); await p.click(`${row(2)} .smp-check`);
        await p.click(`${row(5)} .smp-check`, { modifiers: ['Shift'] });
    } },
    'bulk-roles': { s: 'default', run: async p => {
        await p.click(`${row(1)} .smp-check`); await p.click(`${row(4)} .smp-check`, { modifiers: ['Shift'] });
        await p.click('[data-testid="members-bulkbar"] button:has-text("Roles")');
    } },
    'bulk-timeout': { s: 'default', run: async p => {
        await p.click(`${row(1)} .smp-check`); await p.click(`${row(12)} .smp-check`, { modifiers: ['Shift'] }).catch(() => undefined);
        await p.click(`${row(3)} .smp-check`);
        await p.click('[data-testid="members-bulkbar"] button:has-text("Time out")');
    } },
    menu: { s: 'default', run: async p => { await p.click(`${row(2)} .smp-icobtn:last-child`); } },
    profile: { s: 'default', run: async p => { await p.click(`${row(2)} .smp-name`); await settle(p, 900); } },
    'role-filter': { s: 'default', run: async p => {
        await p.click('[data-testid="members-filters"] button:has-text("Role")');
        await p.click('.mk-item:has-text("Moderator")'); await p.click('.mk-item:has-text("Helper")');
    } },
    filtered: { s: 'default', run: async p => {
        await p.click('[data-testid="members-filters"] button:has-text("Role")');
        await p.click('.mk-item:has-text("Moderator")'); await p.click('.mk-item:has-text("Helper")'); await p.keyboard.press('Escape');
        await p.click('[data-testid="members-filters"] button:has-text("Status")');
        await p.click('.mk-item:has-text("Online")'); await p.keyboard.press('Escape');
        await p.click('.smp-sort button'); await p.click('.mk-item:has-text("Highest role")');
    } },
    search: { s: 'default', run: async p => { await p.fill('[data-testid="members-search"]', 'jos'); } },
    nomatch: { s: 'default', run: async p => { await p.fill('[data-testid="members-search"]', 'qqqzzz'); } },
    keyboard: { s: 'default', run: async p => {
        await p.click('[data-testid="members-search"]'); await p.keyboard.press('ArrowDown');
        await p.keyboard.press('ArrowDown'); await p.keyboard.press('Space'); await p.keyboard.press('Shift+ArrowDown'); await p.keyboard.press('Shift+ArrowDown');
    } },
    scrolled: { s: 'default', run: async p => { await p.evaluate(() => { const el = document.querySelector('.smp-scroll'); el.scrollTop = 56 * 1200; }); } },
    timedout: { s: 'default', run: async p => { await p.click('[data-testid="members-filters"] button:has-text("Timed out")'); } },
    banned: { s: 'default', run: async p => { await p.click('.smp-top button:has-text("Banned")'); } },
    mod: { s: 'mod', run: async p => { await p.click(`${row(1)} .smp-check`); await p.click(`${row(3)} .smp-check`, { modifiers: ['Shift'] }); } },
    'mod-menu': { s: 'mod', run: async p => { await p.click(`${row(1)} .smp-icobtn:last-child`); } },
    loading: { s: 'loading' },
    error: { s: 'error' },
    alone: { s: 'alone' },
};
const only = process.argv.slice(2);

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const findings = [];
let n = 0;
try {
    for (const theme of THEMES) for (const sz of SIZES) {
        const ctx = await browser.newContext({ viewport: { width: sz.w, height: sz.h }, deviceScaleFactor: sz.dsf, reducedMotion: 'reduce' });
        for (const [name, sc] of Object.entries(SCENES)) {
            if (only.length && !only.includes(name)) continue;
            const page = await ctx.newPage();
            const errs = [];
            page.on('pageerror', e => errs.push(String(e)));
            page.on('console', m => { if (m.type() === 'error' && !/same key|act\(/.test(m.text())) errs.push('console: ' + m.text().slice(0, 200)); });
            await page.goto(`${BASE}?s=${sc.s}&theme=${theme}`, { timeout: 240000 });
            await page.waitForSelector('[data-testid="server-members"]', { timeout: 60000 });
            await settle(page, sc.s === 'default' || sc.s === 'mod' ? 900 : 700);
            try { if (sc.run) { await sc.run(page); await settle(page); } } catch (e) { findings.push(`${name} ${theme} ${sz.tag}: interaction failed: ${String(e).split('\n')[0].slice(0, 140)}`); }
            const bad = await page.evaluate(() => {
                const out = [];
                const de = document.documentElement;
                if (de.scrollWidth > de.clientWidth + 1) out.push(`page scrolls sideways (${de.scrollWidth} > ${de.clientWidth})`);
                const root = document.querySelector('[data-testid="server-members"]');
                const rr = root?.getBoundingClientRect();
                for (const el of document.querySelectorAll('.smp *')) {
                    const r = el.getBoundingClientRect();
                    if (!rr || r.width === 0 || r.height === 0) continue;
                    if (r.right > rr.right + 1.5 && getComputedStyle(el).position !== 'fixed') out.push(`${(el.className?.baseVal ?? el.className) || el.tagName} overflows the page (${Math.round(r.right)} > ${Math.round(rr.right)})`);
                }
                const rows = document.querySelectorAll('[data-member-row]').length;
                if (rows > 80) out.push(`${rows} rows mounted (virtualization broken?)`);
                return [...new Set(out)].slice(0, 6);
            });
            if (bad.length) findings.push(`${name} ${theme} ${sz.tag}: ${bad.join(' | ')}`);
            if (errs.length) findings.push(`${name} ${theme} ${sz.tag}: PAGE ERROR ${errs[0]}`);
            if (!process.env.NOSHOT) {
                try { await page.screenshot({ path: `${OUT}/${name}__${theme}__${sz.tag}.png`, timeout: 120000 }); }
                catch (e) { findings.push(`${name} ${theme} ${sz.tag}: screenshot failed (${String(e).slice(0, 60)})`); }
            }
            await page.close();
            n++;
        }
        await ctx.close();
    }
} finally {
    await browser.close();
}
console.log(`${n} shots -> ${OUT}`);
console.log(findings.length ? findings.join('\n') : 'no findings');
