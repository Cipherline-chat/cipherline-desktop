// Moderation / protection UI QA: screenshots + layout checks of the real components, one browser, every size x theme.
//   npx vite --config harness/mod-ui-qa.vite.config.ts            (serves :5371)
//   OUT=<dir> LABEL=before|after SIZES=1000x720,1920x1080 THEMES=dark,light node harness/mod-ui-qa-shots.mjs [scene ...]
// Output: <OUT>/<LABEL>/<scene>__<theme>__<WxH>[@2x].png and a findings list (overflow / off-screen / clipped) on stdout.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5371/harness/mod-ui-qa.html';
const OUT = (process.env.OUT ?? '/tmp/mod-ui-qa') + '/' + (process.env.LABEL ?? 'after');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1), tag: x.replace('@', '@') + (dsf ? 'x' : '') };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

const click = async (p, re, scope = '[role=dialog], .mcard, body') => { await p.locator(`${scope} button`).filter({ hasText: new RegExp(re, 'i') }).first().click(); await p.waitForTimeout(450); };
const tabBtn = async (p, name) => { await p.locator('button, [role=tab]').filter({ hasText: new RegExp('^' + name + '$', 'i') }).first().click().catch(() => {}); await p.waitForTimeout(500); };

// [scene id, query, actions]
const SCENES = [
    ['kit', 'd=kit', async () => {}],
    ['kit-scope-menu', 'd=kit', async p => { await p.locator('.mk-pill').filter({ hasText: /Only/ }).first().click(); await p.waitForTimeout(400); }],
    ['kit-filter-end', 'd=kit', async p => { await p.locator('.mk-pill').filter({ hasText: /^Export/ }).click(); await p.waitForTimeout(400); }],
    ['kit-filter-flip', 'd=kit', async p => { await p.locator('[data-testid=kit-scroll]').evaluate(e => { e.scrollTop = 99999; }); await p.waitForTimeout(300); await p.locator('.mk-pill').filter({ hasText: /^Category/ }).click(); await p.waitForTimeout(400); }],
    ['kit-chips-add', 'd=kit', async p => { await p.locator('.mk-chip.is-add').click(); await p.waitForTimeout(400); }],
    ['kit-typeconfirm', 'd=kit&confirm=1', async p => { await p.locator('.mk-tc-input').fill('12'); await p.waitForTimeout(300); }],
    ['mod-kick', 'd=kick', async () => {}],
    ['mod-kick-require-reason', 'd=kick&req=1', async () => {}],
    ['mod-timeout', 'd=timeout', async () => {}],
    ['mod-timeout-custom', 'd=timeout', async p => { await p.locator('.modd-chip').filter({ hasText: /^Custom/ }).first().click(); await p.locator('[data-testid=modd-custom-amount]').fill('99'); await p.locator('[aria-label=Unit]').first().click(); await p.waitForTimeout(300); await p.locator('[role=option]').filter({ hasText: /^days$/ }).first().click(); await p.waitForTimeout(300); }],
    ['mod-end-timeout', 'd=timeout&tm=1', async () => {}],
    ['mod-end-timeout-confirm', 'd=timeout&tm=1', async p => { await p.locator('[role=dialog] button').filter({ hasText: /^End timeout$/ }).first().click(); await p.waitForTimeout(400); }],
    ['mod-end-timeout-none', 'd=timeout', async () => {}],
    ['members-end-timeout', 'd=settings&tab=members&tm=1', async () => {}],
    ['members-end-timeout-confirm', 'd=settings&tab=members&tm=1', async p => { await p.locator('button').filter({ hasText: /^End timeout$/ }).first().click(); await p.waitForTimeout(600); }],
    ['mod-ban', 'd=ban', async () => {}],
    ['mod-ban-cleanup', 'd=ban', async p => { await p.locator('.modd-chip').filter({ hasText: /^7 days$/ }).first().click(); await p.locator('.modd-chip').filter({ hasText: /^Spam$/ }).first().click(); await p.locator('[aria-label=Clean-up] button').filter({ hasText: /^Last hour$/ }).click(); await p.waitForTimeout(300); }],
    ['mod-ban-long', 'd=ban&long=1&req=1', async () => {}],
    ['mod-warn', 'd=warn&cases=1', async () => {}],
    ['mod-limited', 'd=limited', async () => {}],
    ['mod-history-error', 'd=ban&s=error', async () => {}],
    ['report-server', 'd=report', async p => { await p.locator('[role=dialog] [aria-haspopup], [role=dialog] .cl-select').first().click().catch(() => {}); await p.waitForTimeout(400); }],
    ['report-server-picked', 'd=report', async p => { await pickReport(p, 'Harassment'); }],
    ['report-childsafety', 'd=report', async p => { await pickReport(p, 'Grooming'); }],
    ['report-dm', 'd=report&s=dm', async p => { await pickReport(p, 'Spam'); }],
    ['wizard-1', 'd=wizard&s=setup', async () => {}],
    ['wizard-2', 'd=wizard&s=setup', async p => { await click(p, '^Community', '[role=dialog]').catch(() => {}); await click(p, '^Next$'); }],
    ['wizard-3', 'd=wizard&s=setup', async p => { await click(p, '^Next$'); await click(p, '^Next$'); await click(p, 'Be kind').catch(() => {}); await click(p, 'No spam').catch(() => {}); }],
    ['wizard-4', 'd=wizard&s=setup', async p => { await click(p, '^Next$'); await click(p, '^Next$'); await click(p, '^Next$'); }],
    ['wizard-error', 'd=wizard&s=save-error', async p => { await click(p, '^Next$'); await click(p, '^Next$'); await click(p, '^Next$'); await click(p, '^Finish$'); }],
    ['join-waiting', 'd=wait', async p => { await click(p, '^Join'); await p.waitForTimeout(500); }],
    ['moderation', 'd=settings&tab=moderation', async () => {}],
    ['moderation-empty', 'd=settings&tab=moderation&s=empty', async () => {}],
    ['moderation-error', 'd=settings&tab=moderation&s=error', async () => {}],
    ['moderation-long', 'd=settings&tab=moderation&long=1', async () => {}],
    ['moderation-bulk', 'd=settings&tab=moderation', async p => { await p.locator('[data-testid=mod-bulk-ban] textarea').fill('00000000-0000-4000-8000-000000000011\n00000000-0000-4000-8000-000000000012\nnot-an-id'); await p.locator('[data-testid=mod-bulk-ban]').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); }],
    ['moderation-bulk-confirm', 'd=settings&tab=moderation', async p => { const bb = p.locator('[data-testid=mod-bulk-ban]'); await bb.locator('textarea').fill('00000000-0000-4000-8000-000000000011\n00000000-0000-4000-8000-000000000012'); await bb.locator('button').filter({ hasText: /^Ban 2/ }).click(); await p.waitForTimeout(500); }],
    ['moderation-purge-confirm', 'd=settings&tab=moderation', async p => { const pu = p.locator('[data-testid=mod-purge]'); await pu.scrollIntoViewIfNeeded(); await pu.locator('[aria-label="Channel to purge"]').click(); await p.waitForTimeout(300); await p.locator('[role=option]').filter({ hasText: '#general' }).first().click(); await p.waitForTimeout(300); await pu.locator('button').filter({ hasText: /Purge/ }).click(); await p.waitForTimeout(500); }],
    ['moderation-kick', 'd=settings&tab=moderation', async p => { await p.locator('[data-testid=mod-report-row]').first().locator('button').filter({ hasText: /^Ban/ }).click(); await p.waitForTimeout(600); }],
    ['bans', 'd=settings&tab=bans', async () => {}],
    ['bans-empty', 'd=settings&tab=bans&s=empty', async () => {}],
    ['bans-error', 'd=settings&tab=bans&s=error', async () => {}],
    ['audit', 'd=settings&tab=audit', async () => {}],
    ['audit-empty', 'd=settings&tab=audit&s=empty', async () => {}],
    ['audit-detail', 'd=settings&tab=audit', async p => { await p.locator('[data-testid=audit-row]').nth(5).click(); await p.waitForTimeout(500); }],
    ['audit-detail-settings', 'd=settings&tab=audit', async p => { await p.locator('.aud-view').filter({ hasText: /^Settings history/ }).click(); await p.waitForTimeout(700); await p.locator('[data-testid=audit-row]').nth(1).click(); await p.waitForTimeout(500); }],
    ['audit-search', 'd=settings&tab=audit', async p => { await p.locator('[data-testid=audit-search]').fill('wren'); await p.waitForTimeout(900); }],
    ['audit-search-none', 'd=settings&tab=audit', async p => { await p.locator('[data-testid=audit-search]').fill('zzzzqq'); await p.waitForTimeout(900); }],
    ['audit-category-menu', 'd=settings&tab=audit', async p => { await p.locator('button.mk-pill').filter({ hasText: /^Category/ }).click(); await p.waitForTimeout(400); }],
    ['audit-category-picked', 'd=settings&tab=audit', async p => { await p.locator('button.mk-pill').filter({ hasText: /^Category/ }).click(); await p.waitForTimeout(300); await p.locator('[role=option]').filter({ hasText: /^Safety/ }).click(); await p.locator('[role=option]').filter({ hasText: /^Members/ }).click(); await p.waitForTimeout(700); }],
    ['audit-doneby-menu', 'd=settings&tab=audit', async p => { await p.locator('button.mk-pill').filter({ hasText: /^Done by/ }).click(); await p.waitForTimeout(400); }],
    ['audit-member-menu', 'd=settings&tab=audit', async p => { await p.locator('button.mk-pill').filter({ hasText: /^About member/ }).click(); await p.waitForTimeout(400); }],
    ['audit-date-menu', 'd=settings&tab=audit', async p => { await p.locator('button.mk-pill').filter({ hasText: /^Last 90 days/ }).click(); await p.waitForTimeout(300); await p.locator('[role=menuitem]').filter({ hasText: /Pick dates/ }).click(); await p.waitForTimeout(300); }],
    ['audit-export-menu', 'd=settings&tab=audit', async p => { await p.locator('button.mk-pill').filter({ hasText: /^Export/ }).click(); await p.waitForTimeout(400); }],
    ['audit-burst', 'd=settings&tab=audit', async p => { await p.locator('.aud-expand').first().click(); await p.waitForTimeout(300); await p.locator('.aud-expand').first().scrollIntoViewIfNeeded(); }],
    ['audit-undo', 'd=settings&tab=audit', async p => { await p.locator('[data-testid=audit-row]').nth(0).click(); await p.waitForTimeout(300); await p.locator('[data-testid=audit-undo] button').click(); await p.waitForTimeout(500); }],
    ['audit-error', 'd=settings&tab=audit&s=error', async () => {}],
    ['audit-loading', 'd=settings&tab=audit&s=loading', async () => {}],
    ['audit-search-pending', 'd=settings&tab=audit&s=search-pending', async p => { await p.locator('[data-testid=audit-search]').fill('wren'); await p.waitForTimeout(900); }],
    ['safety', 'd=settings&tab=safety', async () => {}],
    ['safety-custom', 'd=settings&tab=safety&s=custom', async () => {}],
    ['safety-setup', 'd=settings&tab=safety&s=setup', async () => {}],
    ['safety-lockdown', 'd=settings&tab=safety&s=lockdown', async () => {}],
    ['safety-limited', 'd=settings&tab=safety&s=limited', async () => {}],
    ['safety-error', 'd=settings&tab=safety&s=error', async () => {}],
    ['safety-loading', 'd=settings&tab=safety&s=loading', async () => {}],
    ['safety-advanced', 'd=settings&tab=safety&s=custom', async p => { await click(p, 'Advanced', '[data-testid=safety-advanced]'); }],
    ['safety-advanced-recover', 'd=settings&tab=safety&s=custom', async p => { await click(p, 'Advanced', '[data-testid=safety-advanced]'); await p.locator('[data-testid=safety-recovery]').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); }],
    ['safety-recover-empty', 'd=settings&tab=safety&s=empty', async p => { await click(p, 'Advanced', '[data-testid=safety-advanced]'); await p.locator('[data-testid=safety-recovery]').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); }],
    ['safety-knobs', 'd=settings&tab=safety&s=custom', async p => { await click(p, 'Advanced', '[data-testid=safety-advanced]'); await p.locator('[data-testid=safety-knobs]').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); }],
    ['safety-knobs-nuke', 'd=settings&tab=safety&s=custom', async p => { await click(p, 'Advanced', '[data-testid=safety-advanced]'); await p.locator('legend', { hasText: 'Rogue-moderator' }).first().scrollIntoViewIfNeeded(); await p.waitForTimeout(300); }],
    ['safety-rules', 'd=settings&tab=safety&s=custom', async p => { await click(p, 'Advanced', '[data-testid=safety-advanced]'); await p.locator('[data-testid=safety-rules]').scrollIntoViewIfNeeded(); await p.waitForTimeout(300); }],
    ['join-declined', 'd=wait', async p => { await click(p, '^Join'); await p.waitForTimeout(500); await p.evaluate(() => window.dispatchEvent(new CustomEvent('cipherline:join_decision', { detail: { server_id: '00000000-0000-4000-8000-000000000001', request_id: 'req-1', decision: 'denied' } }))); await p.waitForTimeout(500); }],
    ['audit-bottom', 'd=settings&tab=audit', async p => { for (let i = 0; i < 6; i++) { await p.locator('[data-testid=audit-scroll]').evaluate(e => { e.scrollTop = 999999; }); await p.waitForTimeout(500); } }],
    ['safety-restore-diff', 'd=settings&tab=safety', async p => { await click(p, 'Advanced', '[data-testid=safety-advanced]'); await p.locator('[data-testid=snapshot-row] button').first().click(); await p.waitForTimeout(700); }],
    ['safety-level-off-confirm', 'd=settings&tab=safety', async p => { await p.locator('[data-testid=safety-level] button').filter({ hasText: /^Off$/ }).first().click(); await p.waitForTimeout(600); }],
    ['safety-lockdown-start', 'd=settings&tab=safety', async p => { await click(p, 'Lockdown…', '[data-testid=safety-lockdown]'); await p.waitForTimeout(400); }],
    ['safety-lockdown-end', 'd=settings&tab=safety&s=lockdown', async p => { await click(p, 'End lockdown', '[data-testid=safety-lockdown]'); await p.waitForTimeout(400); }],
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
        const isBtn = el.tagName === 'BUTTON' || el.getAttribute('role') === 'button';
        if (b.right > vw + 1 || b.left < -1) out.push(['offscreen-x', name, Math.round(b.left), Math.round(b.right)]);
        if (isBtn && (b.bottom > vh + 1 && !el.closest('[class*=scroll],[style*="overflow"]'))) out.push(['button-below-fold', name, Math.round(b.bottom)]);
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
