// Build 3A QA (copy of mod-ux-ia-shots with the 3A scenes; serve mod-ui-qa.vite.config.ts with PORT=5391): screenshots + layout checks of the real components, one browser, every size x theme.
//   npx vite --config harness/mod-ui-qa.vite.config.ts            (serves :5371)
//   OUT=<dir> LABEL=before|after SIZES=1000x720,1920x1080 THEMES=dark,light node harness/mod-ui-qa-shots.mjs [scene ...]
// Output: <OUT>/<LABEL>/<scene>__<theme>__<WxH>[@2x].png and a findings list (overflow / off-screen / clipped) on stdout.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5391/harness/mod-ui-qa.html';
const OUT = (process.env.OUT ?? '/tmp/mod-ux-3a') + '/' + (process.env.LABEL ?? 'mod-ux-build3a');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1), tag: x.replace('@', '@') + (dsf ? 'x' : '') };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

const click = async (p, re, scope = '[role=dialog], .mcard, body') => { await p.locator(`${scope} button`).filter({ hasText: new RegExp(re, 'i') }).first().click(); await p.waitForTimeout(450); };
const tabBtn = async (p, name) => { await p.locator('button, [role=tab]').filter({ hasText: new RegExp('^' + name + '$', 'i') }).first().click().catch(() => {}); await p.waitForTimeout(500); };

// [scene id, query, actions]. Build 3A: Safety spam rules / AI row / lockdown, Logs, Rules and filters.
const mod = (p, id) => p.locator(`[data-testid=module-${id}] .mk-link`).click().then(() => p.waitForTimeout(700));
const sub = (p, name) => p.locator('[role=tab], button').filter({ hasText: new RegExp('^' + name) }).first().click().then(() => p.waitForTimeout(700));
const advanced = async p => { await p.getByRole('button', { name: /Advanced settings/ }).click(); await p.waitForTimeout(500); };
const scrollPane = p => p.evaluate(() => { for (const el of document.querySelectorAll('*')) { const cs = getComputedStyle(el); if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 40) el.scrollTop = el.scrollHeight; } });
const SCENES = [
    ['3a-spam-off', 'd=settings&tab=safety', async p => { await mod(p, 'spam'); }],
    ['3a-spam-on', 'd=settings&tab=safety&s=spam-on', async p => { await mod(p, 'spam'); }],
    ['3a-advanced-ai', 'd=settings&tab=safety', async p => { await advanced(p); await scrollPane(p); await p.waitForTimeout(300); }],
    ['3a-advanced-ai-blocked', 'd=settings&tab=safety&s=ai-blocked', async p => { await advanced(p); await scrollPane(p); await p.waitForTimeout(300); }],
    ['3a-lockdown-banner', 'd=settings&tab=safety&s=lockdown-staff', async () => {}],
    ['3a-lockdown-extend', 'd=settings&tab=safety&s=lockdown-staff', async p => { await p.locator('[data-testid=extend-lockdown]').click(); await p.waitForTimeout(500); }],
    ['3a-lockdown-dialog', 'd=settings&tab=safety', async p => { await p.locator('[data-testid=start-lockdown]').click(); await p.waitForTimeout(600); }],
    ['3a-audit', 'd=settings&tab=audit', async () => {}],
    ['3a-audit-ai-filter', 'd=settings&tab=audit', async p => { await p.locator('[data-testid=audit-ai-filter]').click(); await p.waitForTimeout(700); }],
    ['3a-logs-channels', 'd=settings&tab=audit', async p => { await sub(p, 'Log channels'); }],
    ['3a-logs-channels-set', 'd=settings&tab=audit&s=logs-set', async p => { await sub(p, 'Log channels'); await scrollPane(p); await p.waitForTimeout(300); }],
    ['3a-logs-channels-warn', 'd=settings&tab=audit&s=logs-warn', async p => { await sub(p, 'Log channels'); }],
    ['tb-removed-nolog', 'd=settings&tab=audit', async p => { await sub(p, 'Removed messages'); }],
    ['tb-removed-off', 'd=settings&tab=audit&s=removed-off', async p => { await sub(p, 'Removed messages'); }],
    ['tb-removed-on', 'd=settings&tab=audit&s=removed-on', async p => { await sub(p, 'Removed messages'); }],
    ['tb-removed-named', 'd=settings&tab=audit&s=removed-named', async p => { await sub(p, 'Removed messages'); await scrollPane(p); await p.waitForTimeout(300); }],
    ['tb-removed-menu', 'd=settings&tab=audit&s=removed-on', async p => { await sub(p, 'Removed messages'); await p.locator('[aria-label="Private channels to cover"]').click(); await p.waitForTimeout(500); }],
    ['tb-chip', 'd=chip', async () => {}],
    ['tb-chip-open', 'd=chip', async p => { await p.locator('[data-testid=mod-copy-chip] button').click(); await p.waitForTimeout(600); }],
    ['tb-logentry', 'd=logentry', async () => {}],
    ['tb-rules-text-note', 'd=settings&tab=rules&s=removed-on', async () => {}],
    ['3a-logs-limited', 'd=settings&tab=audit&s=limited', async p => { await sub(p, 'Log channels'); }],
    ['3a-rules-text', 'd=settings&tab=rules', async () => {}],
    ['3a-rules-filters', 'd=settings&tab=rules', async p => { await sub(p, 'Filters'); }],
    ['3a-rules-filters-open', 'd=settings&tab=rules', async p => {
        await sub(p, 'Filters');
        await p.locator('[aria-label="Limit mentions: what happens"]').click(); await p.waitForTimeout(400);
        await p.locator('[role=option]').filter({ hasText: /Test only/ }).first().click(); await p.waitForTimeout(400);
        await p.locator('[aria-label^="Limit mentions: show settings"]').click(); await p.waitForTimeout(600);
    }],
    ['3a-rules-filters-menu', 'd=settings&tab=rules', async p => { await sub(p, 'Filters'); await p.locator('[aria-label="Block risky files: what happens"]').click(); await p.waitForTimeout(500); }],
    ['3a-rules-lists', 'd=settings&tab=rules', async p => { await sub(p, 'Word'); }],
    ['tb-rules-slurs-balanced', 'd=settings&tab=rules', async p => { await sub(p, 'Filters'); await p.locator('[data-preset=slurs]').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); }],
    ['tb-rules-slurs-open', 'd=settings&tab=rules', async p => { await sub(p, 'Filters'); await p.locator('[aria-label^="Block slurs: show settings"]').click(); await p.waitForTimeout(500); await p.locator('[data-preset=slurs]').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); }],
    ['tb-rules-slurs-menu', 'd=settings&tab=rules', async p => { await sub(p, 'Filters'); await p.locator('[aria-label="Block slurs: what happens"]').click(); await p.waitForTimeout(500); }],
    ['tb-rules-slurs-relaxed', 'd=settings&tab=rules&s=relaxed', async p => { await sub(p, 'Filters'); await p.locator('[data-preset=slurs]').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); }],
    ['tb-rules-lists-slurs', 'd=settings&tab=rules', async p => { await sub(p, 'Word'); await scrollPane(p); await p.waitForTimeout(300); }],
    ['3a-rules-test', 'd=settings&tab=rules', async p => { await sub(p, 'Test a message'); }],
];
async function pickReport(p, label) {
    const dlg = p.locator('[role=dialog]').last();
    await dlg.locator('button, [role=combobox]').filter({ hasText: /Select a reason/ }).first().click();
    await p.waitForTimeout(350);
    await p.locator('[role=option]').filter({ hasText: new RegExp(label) }).first().click();
    await p.waitForTimeout(500);
}

const FIND = () => {
    // Layout findings inside the visible UI (dialogs / the settings dock).
    const out = [];
    const vw = innerWidth, vh = innerHeight;
    const roots = [...document.querySelectorAll('[role=dialog], .mcard, .dlg-card')];
    const scope = roots.length ? roots : [document.body];
    const seen = new Set();
    for (const r of scope) for (const el of r.querySelectorAll('*')) {
        if (seen.has(el)) continue; seen.add(el);
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        const name = (el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(/\s+/).slice(0, 2).join('.') : '')) + ' "' + (el.textContent || '').trim().slice(0, 40) + '"';
        if (el.classList && el.classList.contains('sr-only')) continue;
        const isBtn = el.tagName === 'BUTTON' || el.getAttribute('role') === 'button';
        if (b.right > vw + 1 || b.left < -1) out.push(['offscreen-x', name, Math.round(b.left), Math.round(b.right)]);
        if (isBtn && (b.bottom > vh + 1 && !el.closest('[class*=scroll],[style*="overflow"],.aud-page'))) out.push(['button-below-fold', name, Math.round(b.bottom)]);
        // text that overflows its own box and is not scrollable/ellipsised
        if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && !['visible'].includes(cs.overflowX) && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll' && cs.textOverflow !== 'ellipsis' && el.children.length === 0 && (el.textContent || '').trim()) out.push(['text-clipped-x', name, el.scrollWidth, el.clientWidth]);
        if (cs.overflowX === 'visible' && el.children.length === 0 && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && (el.textContent || '').trim() && cs.whiteSpace === 'nowrap') out.push(['nowrap-overflow', name, el.scrollWidth, el.clientWidth]);
    }
    // a scrollport that scrolls horizontally
    for (const el of document.querySelectorAll('*')) { const cs = getComputedStyle(el); if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 100) out.push(['h-scroll', (el.className || '').toString().slice(0, 50), el.scrollWidth, el.clientWidth]); }
    return out;
};

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let total = 0;
for (const size of SIZES) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.dsf, reducedMotion: 'reduce' });
    for (const [id, query, act] of SCENES) {
        if (only.length && !only.some(o => id === o || (o.endsWith('*') && id.startsWith(o.slice(0, -1))))) continue;
        const page = await ctx.newPage();
        page.setDefaultTimeout(12000);
        const errs = [];
        page.on('pageerror', e => errs.push(e.message));
        try {
            await page.goto(`${BASE}?${query}&theme=${theme}`, { timeout: 90000 });
            await page.waitForSelector('[role=dialog], .mcard, [data-testid]', { timeout: 20000 }).catch(() => {});
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(1100);
            await act(page);
            await page.mouse.move(2, 2);
            await page.waitForTimeout(300);
            await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
            const f = await page.evaluate(FIND);
            const file = `${OUT}/${id}__${theme}__${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf + 'x' : ''}.png`;
            await page.screenshot({ path: file, timeout: 40000 });
            total++;
            const uniq = [...new Map(f.map(x => [x.join('|'), x])).values()].slice(0, 8);
            console.log(`${uniq.length ? 'FIND' : 'ok  '} ${id} ${theme} ${size.w}x${size.h}`, uniq.length ? JSON.stringify(uniq) : '', errs.length ? 'PAGEERR ' + errs[0] : '');
        } catch (e) {
            console.log(`FAIL ${id} ${theme} ${size.w}x${size.h}: ${String(e.message).split('\n')[0]}`);
            try { await page.screenshot({ path: `${OUT}/${id}__${theme}__${size.w}x${size.h}.FAILED.png` }); } catch {}
        }
        await page.close();
    }
    await ctx.close();
}
await browser.close();
console.log('shots', total, '->', OUT);
