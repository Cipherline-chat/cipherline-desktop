// Badge tone screenshots + live checks (real Chromium). Needs the harness server:
//   npx vite --config harness/badge-tone.vite.config.ts      (serves :5343, BT_PORT to change)
//   node harness/badge-tone-shots.mjs <outDir>
//     env: BASE, PW_CORE, PW_CHROMIUM_EXE, BT_BREAK=1 (negative control: the overflow checks must FAIL)
// For each window size (1000x720 = the Electron minimum, 1366x768, 1920x1080, 1366x768 @1.5):
//   home-<size>.png      Home deck pills: named (red) / counted / grey dot / nothing, per the per-source level
//   channels-<size>.png  channel rows by their own level + the right-click "Notifications" submenu open
//   channels-<lang>-1000x720.png  the submenu in the languages with the longest default row (es, ru, fr, ja)
// Checks: each card's pill, What you missed membership, row badges, the submenu ticks and a real pick,
// and that nothing leaves the window (no horizontal page scroll, menus inside the viewport, pills inside their card).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? `http://127.0.0.1:${process.env.BT_PORT ?? 5343}/harness/badge-tone.html`;
const OUT = process.argv[2] ?? '/tmp/badge-tone-shots';
mkdirSync(OUT, { recursive: true });
let failures = 0;
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };

const SIZES = [
    { tag: '1000x720', width: 1000, height: 720, dsf: 1 },
    { tag: '1366x768', width: 1366, height: 768, dsf: 1 },
    { tag: '1920x1080', width: 1920, height: 1080, dsf: 1 },
    { tag: '1366x768@1.5', width: 1366, height: 768, dsf: 1.5 },
];

/** Every on-screen thing must stay inside the window; returns offenders. */
const OVERFLOW = `(() => {
    const out = [];
    const W = innerWidth, H = innerHeight;
    if (document.scrollingElement.scrollWidth > W + 1) out.push('page scrolls horizontally: ' + document.scrollingElement.scrollWidth + ' > ' + W);
    // Menus must sit wholly inside the window. Pills may be below the fold (the deck scrolls), never off to the side.
    for (const el of document.querySelectorAll('[role="menu"], .hd-pill')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        const vertical = el.getAttribute('role') === 'menu' && (r.top < -1 || r.bottom > H + 1);
        if (r.left < -1 || r.right > W + 1 || vertical) out.push((el.getAttribute('role') || el.className) + ' outside window ' + JSON.stringify([r.left, r.top, r.right, r.bottom].map(Math.round)));
    }
    for (const p of document.querySelectorAll('.hd-card .hd-pill')) {
        const c = p.closest('.hd-card').getBoundingClientRect(), r = p.getBoundingClientRect();
        if (r.right > c.right + 1 || r.left < c.left - 1) out.push('pill outside its card');
    }
    return out;
})()`;

// BT_BREAK=1 proves the overflow check can fail: it shoves a pill sideways and the menu down before checking
// (offsets, not transforms: the pills' pop-in and the menu's entry animation own `transform`).
const BREAK = process.env.BT_BREAK === '1'
    ? `(() => { const st = document.createElement('style'); st.textContent = '.hd-pill--named{position:relative!important;left:3000px!important} [role="menu"]{margin-top:2000px!important}'; document.head.appendChild(st); })()`
    : null;

/** Submenu rows whose label is ellipsised. */
const CLIPPED = `[...document.querySelectorAll('[role="menuitemcheckbox"] .clabel')].filter(l => l.scrollWidth > l.clientWidth + 1).map(l => l.textContent)`;

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    for (const s of SIZES) {
        const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: s.dsf, colorScheme: 'dark' });
        const page = await ctx.newPage();
        page.setDefaultTimeout(180000);
        page.on('pageerror', e => { failures++; console.log('PAGEERROR', e.message); });

        // ── Home ──
        await page.goto(`${BASE}?scene=home`);
        await page.waitForFunction(() => window.__booted === true);
        await page.evaluate(() => document.fonts.ready);
        await page.waitForSelector('.hd-card .hd-cardname');
        await page.waitForTimeout(900); // the pills pop in last (hd-num-in)
        const cards = await page.evaluate(() => {
            const out = {};
            for (const card of document.querySelectorAll('.hd-cards .hd-card, .hd-card')) {
                const name = card.querySelector('.hd-cardname')?.textContent?.trim();
                if (!name) continue;
                const p = card.querySelector('.hd-pill');
                const v = !p ? 'none' : p.classList.contains('hd-pill--quiet') ? 'quiet' : p.classList.contains('hd-pill--named') ? `named:${p.textContent.trim()}` : `count:${p.textContent.trim()}`;
                (out[name] ??= new Set()).add(v);
            }
            return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v].sort().join('|')]));
        });
        const want = { Mira: 'named:1', Ada: 'count:5', 'Weekend crew': 'quiet', Jonas: 'none', 'Neon Guild': 'count:6', 'Design Team': 'quiet', 'Quiet Club': 'none' };
        for (const [name, v] of Object.entries(want)) check(`[${s.tag}] home card ${name} → ${v}`, cards[name] === v, `got ${cards[name]}`);
        const missed = await page.evaluate(() => [...document.querySelectorAll('.hd-row .hd-name')].map(n => n.textContent.trim()));
        check(`[${s.tag}] What you missed = Mira, Ada, Weekend crew (muted Jonas left out)`,
            ['Ada', 'Mira', 'Weekend crew'].every(n => missed.includes(n)) && !missed.includes('Jonas'), JSON.stringify(missed));
        if (BREAK) await page.evaluate(BREAK);
        const homeOverflow = await page.evaluate(OVERFLOW);
        check(`[${s.tag}] home: nothing leaves the window`, homeOverflow.length === 0, homeOverflow.join('; '));
        await page.screenshot({ path: `${OUT}/home-${s.tag}.png` });

        // ── Channels ──
        await page.goto(`${BASE}?scene=channels`);
        await page.waitForFunction(() => window.__booted === true);
        await page.evaluate(() => document.fonts.ready);
        await page.waitForSelector('[data-channel-id="general"]');
        const rowBadge = (id) => page.evaluate((id) => {
            const row = document.querySelector(`[data-channel-id="${id}"]`);
            if (!row) return 'missing';
            if (row.querySelector('.bg-cl-flash')) return 'mention';
            if (row.querySelector('[role="img"][aria-label="Unread"]')) return 'quiet';
            if (row.querySelector('.bg-cl-lume')) return 'unread';
            return 'none';
        }, id);
        const rows = { general: 'quiet', 'print-help': 'unread', showcase: 'unread', bookbinding: 'mention', 'off-topic': 'unread', 'a-very-long-channel-name-that-has-to-truncate': 'quiet', welcome: 'none' };
        for (const [id, v] of Object.entries(rows)) { const got = await rowBadge(id); check(`[${s.tag}] row ${id} → ${v}`, got === v, `got ${got}`); }

        // Right-click the LAST channel (bottom of the list: the menu has to flip up at 720 high) and open Notifications.
        const last = page.locator('[data-channel-id="a-very-long-channel-name-that-has-to-truncate"]');
        await last.scrollIntoViewIfNeeded();
        await last.click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Notifications' }).hover();
        await page.waitForSelector('[role="menuitemcheckbox"]');
        await page.waitForTimeout(350);
        const ticks = await page.evaluate(() => [...document.querySelectorAll('[role="menuitemcheckbox"]')].map(b => `${b.textContent.trim()}=${b.getAttribute('aria-checked')}`));
        check(`[${s.tag}] submenu ticks the channel's own level`, JSON.stringify(ticks) === JSON.stringify(['All Messages (server default)=false', 'All Messages=false', '@Mentions Only=true']), JSON.stringify(ticks));
        if (BREAK) await page.evaluate(BREAK);
        const menuOverflow = await page.evaluate(OVERFLOW);
        const clipped = await page.evaluate(CLIPPED);
        check(`[${s.tag}] submenu labels are not cut off`, clipped.length === 0, clipped.join('; '));
        check(`[${s.tag}] channels: menu + submenu inside the window`, menuOverflow.length === 0, menuOverflow.join('; '));
        await page.screenshot({ path: `${OUT}/channels-${s.tag}.png` });

        // A real pick: "All Messages (server default)" clears the override and the row turns into the counted badge.
        await page.getByRole('menuitemcheckbox', { name: 'All Messages (server default)' }).click();
        await page.waitForTimeout(250);
        const levels = await page.evaluate(() => window.__levels());
        check(`[${s.tag}] picking server default clears the channel's level`, !('a-very-long-channel-name-that-has-to-truncate' in levels), JSON.stringify(levels));
        const after = await rowBadge('a-very-long-channel-name-that-has-to-truncate');
        check(`[${s.tag}] ...and its row becomes the counted badge`, after === 'unread', `got ${after}`);
        await ctx.close();
    }

    // The longest translations of the default row, at the Electron minimum window.
    // The mute row is a whole per-noun phrase (it used to read "Silenciar Channel").
    const MUTE_CHANNEL = { es: 'Silenciar canal', ru: 'Отключить уведомления канала', fr: 'Mettre le salon en sourdine', ja: 'チャンネルをミュート' };
    for (const lang of ['es', 'ru', 'fr', 'ja']) {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 }, deviceScaleFactor: 1, colorScheme: 'dark' });
        const page = await ctx.newPage();
        page.setDefaultTimeout(180000);
        page.on('pageerror', e => { failures++; console.log('PAGEERROR', e.message); });
        await page.goto(`${BASE}?scene=channels&lang=${lang}`);
        await page.waitForFunction(() => window.__booted === true);
        await page.evaluate(() => document.fonts.ready);
        const last = page.locator('[data-channel-id="a-very-long-channel-name-that-has-to-truncate"]');
        await last.scrollIntoViewIfNeeded();
        await last.click({ button: 'right' });
        const menuRows = await page.evaluate(() => [...document.querySelectorAll('[role="menuitem"]')].map(b => b.textContent.trim()));
        check(`[${lang} 1000x720] mute row reads "${MUTE_CHANNEL[lang]}"`, menuRows.includes(MUTE_CHANNEL[lang]) && !menuRows.some(r => /Channel/.test(r)), JSON.stringify(menuRows));
        await page.locator('[role="menuitem"][aria-haspopup="menu"]').first().hover(); // Notifications (before Mute)
        await page.waitForSelector('[role="menuitemcheckbox"]');
        await page.waitForTimeout(350);
        if (BREAK) await page.evaluate(BREAK);
        const labels = await page.evaluate(() => [...document.querySelectorAll('[role="menuitemcheckbox"] .clabel')].map(l => l.textContent));
        const clipped = await page.evaluate(CLIPPED);
        check(`[${lang} 1000x720] submenu labels are not cut off`, clipped.length === 0, clipped.length ? clipped.join('; ') : labels[0]);
        const over = await page.evaluate(OVERFLOW);
        check(`[${lang} 1000x720] menu + submenu inside the window`, over.length === 0, over.join('; '));
        await page.screenshot({ path: `${OUT}/channels-${lang}-1000x720.png` });
        await ctx.close();
    }
} finally {
    await browser.close();
}
console.log(failures ? `\n${failures} FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
