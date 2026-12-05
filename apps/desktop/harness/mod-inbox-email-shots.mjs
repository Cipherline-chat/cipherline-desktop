// Mod inbox, email-style rows (INBOX-EMAIL-SPEC): screenshots + layout + functional checks of the REAL ModInbox.
//   npx vite --config harness/mod-inbox-email.vite.config.ts                         (serves :5391)
//   OUT=<dir> SIZES=1000x720,... THEMES=dark,light node harness/mod-inbox-email-shots.mjs [scene ...]
// Every scene is checked at every size x theme (findings must be 0); only PNGs matching KEEP are written (KEEP=all for every one).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5391/harness/mod-inbox-email.html';
const OUT = process.env.OUT ?? '/tmp/mod-inbox-email';
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

const KEEP_DEFAULT = {
    rest: /^(dark__(1000x720|1366x768|1920x1080|1280x800@2x)|light__1000x720)$/,
    hover: /^(dark__(1000x720|1366x768|1920x1080|1280x800@2x)|light__1000x720)$/,
    focus: /^dark__1000x720$/,
    checked: /^(dark__(1000x720|1366x768)|light__1000x720)$/,
    deleted: /^(dark__1000x720|light__1366x768)$/,
    'done-hover': /^dark__1366x768$/,
};
const keep = (id, tag) => process.env.KEEP === 'all' || (KEEP_DEFAULT[id] && KEEP_DEFAULT[id].test(tag));

const row = (p, re) => p.locator('.mi-item').filter({ hasText: new RegExp(re) }).first();
const filterBtn = (p, re) => p.locator('.mi-f').filter({ hasText: new RegExp(re) }).first();
const headText = p => p.locator('.mi-lhead .mi-lhead-n').first().textContent();
const http = p => p.evaluate(() => window.__http || []);

/** The toolbar must sit inside its row, below the title line (never over the name or the age), and must not resize the title. */
const GEOM = () => {
    const out = [];
    for (const li of document.querySelectorAll('.mi-item')) {
        const acts = li.querySelector('.mi-acts');
        if (!acts || getComputedStyle(acts).opacity === '0') continue;
        const a = acts.getBoundingClientRect(), r = li.getBoundingClientRect(), top = li.querySelector('.mi-row-top').getBoundingClientRect();
        if (a.right > r.right + 0.5 || a.left < r.left || a.bottom > r.bottom + 0.5) out.push(['toolbar-outside-row', li.dataset.key]);
        if (a.top < top.bottom - 0.5) out.push(['toolbar-over-title-line', li.dataset.key, Math.round(a.top), Math.round(top.bottom)]);
        const chk = li.querySelector('.mi-check');
        if (chk) { const c = chk.getBoundingClientRect(); const av = li.querySelector('.mi-av').getBoundingClientRect(); if (c.left < av.left - 1 || c.right > av.right + 1) out.push(['checkbox-outside-avatar-slot', li.dataset.key]); }
    }
    return out;
};
const titleWidths = p => p.evaluate(() => [...document.querySelectorAll('.mi-row-title')].map(e => Math.round(e.getBoundingClientRect().width)));

const SCENES = [
    ['rest', '', async () => {}],
    ['hover', '', async (p, report) => {
        const before = await titleWidths(p);
        await row(p, 'Leo').hover(); await p.waitForTimeout(300);
        const after = await titleWidths(p);
        if (before.join() !== after.join()) report(['title-resized-on-hover', before.join(), after.join()]);
        const n = await row(p, 'Leo').locator('.mi-acts button').count();
        if (n !== 3) report(['report-row-should-have-3-controls', n]);
        report(...(await p.evaluate(GEOM)));
    }, { noMouseReset: true }],
    ['focus', '', async (p, report) => {
        await p.locator('.mi-item').first().locator('.mi-row').focus();
        await p.keyboard.press('j'); await p.waitForTimeout(300);
        const vis = await p.evaluate(() => { const li = document.querySelector('.mi-item.is-selected'); return li ? getComputedStyle(li.querySelector('.mi-acts')).opacity : 'none'; });
        if (vis !== '1') report(['keyboard-focus-does-not-show-controls', vis]);
        await p.keyboard.press('Tab'); await p.waitForTimeout(100);
        const inActs = await p.evaluate(() => !!document.activeElement?.closest('.mi-item.is-selected .mi-acts'));
        if (!inActs) report(['tab-from-row-does-not-reach-its-controls']);
        report(...(await p.evaluate(GEOM)));
    }],
    ['checked', '', async (p, report) => {
        await row(p, 'Leo').hover(); await row(p, 'Leo').locator('.mi-check').click(); await p.waitForTimeout(150);
        await row(p, 'rule hid a message').first().hover(); await row(p, 'rule hid a message').first().locator('.mi-check').click(); await p.waitForTimeout(150);
        await row(p, 'waiting to join').hover(); await row(p, 'waiting to join').locator('.mi-check').click(); await p.waitForTimeout(250);
        const t = await headText(p);
        if (!/^3 selected$/.test(t ?? '')) report(['bulk-bar-count', t]);
        const del = await p.locator('.mi-lhead.is-bulk button[aria-label^="Delete"]').getAttribute('aria-label');
        if (del !== 'Delete 2') report(['bulk-delete-should-skip-join', del]);
        const shown = await p.evaluate(() => [...document.querySelectorAll('.mi-check')].filter(c => getComputedStyle(c).opacity === '1').length);
        const rows = await p.locator('.mi-item').count();
        if (shown !== rows) report(['every-row-should-show-its-checkbox-while-selecting', shown, rows]);
    }],
    ['deleted', '', async (p, report) => {
        await row(p, 'Leo').hover(); await row(p, 'Leo').locator('button[aria-label="Delete"]').click(); await p.waitForTimeout(350);
        if (await row(p, 'Leo').count()) report(['row-not-removed-at-once']);
        const undo = p.getByRole('button', { name: 'Undo' });
        if (!(await undo.count())) report(['no-undo-toast']);
        const h = await http(p);
        if (!h.some(([m, u, b]) => m === 'patch' && /reports\/r2$/.test(u) && b?.status === 'dismissed')) report(['delete-did-not-dismiss']);
    }],
    ['done-hover', '', async (p, report) => {
        await filterBtn(p, 'Done').click(); await p.waitForTimeout(700);
        await row(p, 'Leo').hover(); await p.waitForTimeout(250);
        const labels = await row(p, 'Leo').locator('.mi-acts button').evaluateAll(bs => bs.map(b => b.getAttribute('aria-label')));
        if (labels.join() !== 'Reopen') report(['done-row-controls', labels.join()]);
        if (await p.locator('.mi-lhead').count()) report(['done-has-no-read-header']);
    }, { noMouseReset: true }],
    // Functional: the whole keyboard + mouse map on the real list.
    ['flow', '', async (p, report) => {
        const expect = async (re, tag) => { const t = await headText(p); if (!re.test(t ?? '')) report([tag, t]); };
        await expect(/^5 unread$/, 'initial-unread');
        // The first row is SHOWN (selected by default) but not opened: still unread.
        if (!(await p.locator('.mi-item').first().evaluate(li => li.classList.contains('is-unread')))) report(['default-shown-row-was-marked-read']);
        await row(p, 'Lots of people joined').locator('.mi-row').click(); await p.waitForTimeout(150);
        await expect(/^4 unread$/, 'click-marks-read');
        await p.keyboard.press('Shift+U'); await p.waitForTimeout(100);
        await expect(/^5 unread$/, 'shift-u-marks-unread');
        await p.keyboard.press('Shift+I'); await p.waitForTimeout(100);
        await expect(/^4 unread$/, 'shift-i-marks-read');
        await p.keyboard.press('j'); await p.waitForTimeout(150);
        await expect(/^3 unread$/, 'j-opens-and-marks-read');
        await p.keyboard.press('x'); await p.waitForTimeout(100);
        await expect(/^1 selected$/, 'x-checks-row');
        await p.keyboard.press('Escape'); await p.waitForTimeout(150);
        if (await p.locator('.mi-lhead.is-bulk').count()) report(['escape-did-not-clear-checks']);
        if (await p.evaluate(() => window.__closed)) report(['escape-closed-inbox-instead-of-clearing']);
        // # deletes the selected report; Undo brings it back
        await row(p, 'Spam or unsolicited').locator('.mi-row').click(); await p.waitForTimeout(150);
        // A real US keyboard sends key '#' with Shift held; Playwright's 'Shift+3' sends '3', so press '#' itself.
        await p.keyboard.press('#'); await p.waitForTimeout(400);
        if (await row(p, 'Spam or unsolicited').count()) report(['hash-did-not-remove-row']);
        let h = await http(p);
        if (!h.some(([m, u, b]) => m === 'patch' && /reports\/r1$/.test(u) && b?.status === 'dismissed')) report(['hash-did-not-dismiss']);
        await p.getByRole('button', { name: 'Undo' }).first().click(); await p.waitForTimeout(700);
        h = await http(p);
        if (!h.some(([m, u, b]) => m === 'patch' && /reports\/r1$/.test(u) && b?.status === 'open')) report(['undo-did-not-reopen']);
        if (!(await row(p, 'Spam or unsolicited').count())) report(['undo-did-not-bring-row-back']);
        // D still opens the message delete confirm, never the row Delete
        await row(p, 'Spam or unsolicited').locator('.mi-row').click(); await p.waitForTimeout(500);
        await p.keyboard.press('d'); await p.waitForTimeout(400);
        if (!(await p.getByText('Delete this message for everyone?').count())) report(['d-no-longer-opens-message-delete-confirm']);
        await p.keyboard.press('Escape'); await p.waitForTimeout(300);
        if (!(await row(p, 'Spam or unsolicited').count())) report(['d-removed-the-row']);
        // Bulk: an alert + a report + the join item -> Delete closes two, the join item stays
        for (const re of ['Leo', 'rule hid a message', 'waiting to join']) { await row(p, re).first().hover(); await row(p, re).first().locator('.mi-check').click(); await p.waitForTimeout(100); }
        await p.mouse.move(2, 2);
        await p.keyboard.press('Delete'); await p.waitForTimeout(900);
        h = await http(p);
        if (!h.some(([m, u, b]) => m === 'patch' && /reports\/r2$/.test(u) && b?.status === 'dismissed')) report(['bulk-did-not-dismiss-report']);
        if (!h.some(([m, u]) => m === 'post' && /mod-alerts\/a1\/dismiss$/.test(u))) report(['bulk-did-not-dismiss-alert']);
        if (!(await row(p, 'waiting to join').count())) report(['bulk-deleted-join-requests']);
        // Mark all read
        await p.locator('.mi-lhead-btn').click(); await p.waitForTimeout(150);
        await expect(/^All read$/, 'mark-all-read');
        if (await p.evaluate(() => window.__closed)) report(['inbox-closed-unexpectedly']);
    }],
];

const FIND = () => {
    const out = [];
    const root = document.querySelector('.mi');
    if (!root) return [['no-inbox']];
    const vw = innerWidth, vh = innerHeight;
    const rb = root.getBoundingClientRect();
    if (rb.right > vw + 1 || rb.bottom > vh + 1) out.push(['inbox-exceeds-viewport', Math.round(rb.right), Math.round(rb.bottom)]);
    if (document.documentElement.scrollWidth > vw + 1) out.push(['page-h-scroll', document.documentElement.scrollWidth, vw]);
    for (const el of root.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        const name = el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/).slice(0, 2).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 36) + '"';
        if (b.right > vw + 1 || b.left < -1) out.push(['offscreen-x', name, Math.round(b.left), Math.round(b.right)]);
        const ell = cs.textOverflow === 'ellipsis';
        if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && el.children.length === 0 && (el.textContent || '').trim() && !ell && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll' && !/mi-sr/.test(String(el.className))) out.push(['text-clipped-x', name, el.scrollWidth, el.clientWidth]);
        if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 100) out.push(['h-scroll', name, el.scrollWidth, el.clientWidth]);
        if ((el.tagName === 'BUTTON' || /mi-tag|mi-chip/.test(String(el.className))) && el.scrollWidth > el.clientWidth + 2 && !ell) out.push(['control-text-spill', name, el.scrollWidth, el.clientWidth]);
    }
    const head = document.querySelector('.mi-lhead');
    if (head) for (const c of head.children) { const a = c.getBoundingClientRect(), h = head.getBoundingClientRect(); if (a.width && (a.right > h.right + 1 || a.left < h.left - 1)) out.push(['list-head-overflow', c.className]); }
    return out;
};

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let total = 0, findings = 0;
for (const size of SIZES) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.dsf, reducedMotion: 'reduce' });
    for (const [id, query, act, opts = {}] of SCENES) {
        if (only.length && !only.some(o => id === o || (o.endsWith('*') && id.startsWith(o.slice(0, -1))))) continue;
        const page = await ctx.newPage();
        page.setDefaultTimeout(12000);
        const errs = [];
        page.on('pageerror', e => errs.push(e.message));
        const extra = [];
        try {
            await page.goto(`${BASE}?theme=${theme}${query ? '&' + query : ''}`, { timeout: 90000 });
            await page.waitForSelector('.mi-item', { timeout: 20000 });
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(900);
            await act(page, (...f) => extra.push(...f));
            if (!opts.noMouseReset) { await page.mouse.move(2, 2); await page.waitForTimeout(250); }
            const f = [...(await page.evaluate(FIND)), ...extra];
            const tag = `${theme}__${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf + 'x' : ''}`;
            if (keep(id, tag)) await page.screenshot({ path: `${OUT}/${id}__${tag}.png`, timeout: 40000 });
            total++;
            const uniq = [...new Map(f.map(x => [x.join('|'), x])).values()].slice(0, 8);
            findings += uniq.length + errs.length;
            console.log(`${uniq.length || errs.length ? 'FIND' : 'ok  '} ${id} ${theme} ${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf : ''}`, uniq.length ? JSON.stringify(uniq) : '', errs.length ? 'PAGEERR ' + errs[0] : '');
        } catch (e) {
            findings++;
            console.log(`FAIL ${id} ${theme} ${size.w}x${size.h}: ${String(e.message).split('\n')[0]}`);
        }
        await page.close();
    }
    await ctx.close();
}
await browser.close();
console.log(`scenes checked ${total}, layout/functional findings ${findings} -> ${OUT}`);
