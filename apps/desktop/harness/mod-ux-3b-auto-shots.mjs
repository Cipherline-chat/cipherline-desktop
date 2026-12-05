// Build-3b (automations builder, messages, cards, levels, MCP review) QA: screenshots + layout checks of the REAL components, one browser, every size x theme.
//   npx vite --config harness/mod-ux-3b-auto.vite.config.ts            (serves :5391)
//   flock /tmp/claude-1001/chrome.lock node harness/mod-ux-3b-auto-shots.mjs [scene | prefix* ...]
//   env: OUT=<dir> LABEL=<sub dir> SIZES=1000x720,... THEMES=dark,light KEEP=all
// Every scene is checked at every size and theme (layout + keyboard findings must be 0); only the PNGs matching KEEP_DEFAULT are written. KEEP=all writes everything.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5391/harness/mod-ux-3b-auto.html';
const OUT = (process.env.OUT ?? '/tmp/claude-1001/shots-3b-auto') + '/' + (process.env.LABEL ?? 'run');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

const KEEP_DEFAULT = {
    'auto-builder-sim': /^(dark__1366x768|light__1000x720)$/,
    'auto-recipes': /^light__1366x768$/,
    'auto-activity': /^dark__1000x720$/,
    'msg-empty': /^dark__1366x768$/,
    'msg-builder-long': /^(dark__1000x720|light__1366x768)$/,
    'msg-schedule': /^(dark__1366x768|light__1000x720)$/,
    'msg-sched': /^(dark__1366x768|light__1920x1080)$/,
    'cards-view': /^(dark__1366x768|light__1000x720)$/,
    'strip-manager': /^dark__1366x768$/,
    'levels-form': /^(dark__1366x768|light__1000x720)$/,
    'mine-ready': /^(dark__1366x768|light__1000x720)$/,
    'review-one': /^(dark__1366x768|light__1000x720)$/,
    'review-last': /^dark__1000x720$/,
    'review-long': /^light__1000x720$/,
};
const keep = (id, tag) => process.env.KEEP === 'all' || (KEEP_DEFAULT[id] && KEEP_DEFAULT[id].test(tag));

const btn = (p, re, scope = 'body') => p.locator(`${scope} button`).filter({ hasText: re }).first();
const seg = (p, re) => p.locator('.seg button').filter({ hasText: re }).first();
const settle = (p, ms = 450) => p.waitForTimeout(ms);
const pick = async (p, label, re, opts = {}) => {
    await p.locator(`button[aria-label="${label}"]`).first().click(); await p.waitForTimeout(250);
    let o = p.locator('[role=option]').filter({ hasText: re });
    if (opts.notRe) o = o.filter({ hasNotText: opts.notRe });
    await o.first().click(); await p.waitForTimeout(300);
};
const searchPick = async (p, label, query, re) => {
    await p.locator(`button[aria-label="${label}"]`).first().click(); await p.waitForTimeout(300);
    await p.locator('[role=combobox]').first().fill(query); await p.waitForTimeout(350);
    await p.locator('[role=option]').filter({ hasText: re }).first().click(); await p.waitForTimeout(300);
};
const openMessages = async p => { await seg(p, /^Messages$/).click(); await settle(p, 700); };
const openCard = async (p, n = 0) => { await openMessages(p); await p.locator('.mmsg-row button').filter({ hasText: /Open/ }).nth(n).click(); await settle(p, 500); };
const openBuilder = async p => {
    await btn(p, /Advanced: build your own/).click(); await settle(p, 250);
    await btn(p, /Start a new automation/).click(); await settle(p, 500);
};
const buildFull = async p => {
    await openBuilder(p);
    await pick(p, 'Add a condition', /./, { notRe: /not with this trigger/ });
    await pick(p, 'Add a step', /./, { notRe: /not with this trigger/ });
};
const sched = async p => { await openMessages(p); await seg(p, /^Scheduled$/).click(); await settle(p, 800); };

const SCENES = [
    // 1. Automations
    ['auto-recipes', 'd=auto&s=recipes', async () => {}, '.mcm'],
    ['auto-recipes-long', 'd=auto&s=long', async () => {}, '.mcm'],
    ['auto-advanced', 'd=auto&s=recipes', async p => { await btn(p, /Advanced: build your own/).click(); await settle(p, 300); }, '.mcm'],
    ['auto-yours', 'd=auto&s=yours', async p => { await seg(p, /^Yours$/).click(); await settle(p); }, '.mcm'],
    ['auto-yours-long', 'd=auto&s=long', async p => { await seg(p, /^Yours$/).click(); await settle(p); }, '.mcm'],
    ['auto-yours-empty', 'd=auto&s=empty', async p => { await seg(p, /^Yours$/).click(); await settle(p); }, '.mcm'],
    ['auto-builder', 'd=auto&s=yours', async p => { await openBuilder(p); }, '.mcm'],
    ['auto-builder-full', 'd=auto&s=yours', async p => { await buildFull(p); }, '.mcm'],
    ['auto-builder-sim', 'd=auto&s=yours', async p => { await buildFull(p); await btn(p, /Simulate/).click(); await settle(p, 700); }, '.mcm'],
    ['auto-builder-sim-bad', 'd=auto&s=sim-bad', async p => { await buildFull(p); await btn(p, /Simulate/).click(); await settle(p, 700); }, '.mcm'],
    ['auto-builder-sim-error', 'd=auto&s=sim-error', async p => { await buildFull(p); await btn(p, /Simulate/).click(); await settle(p, 700); }, '.mcm'],
    ['auto-builder-raw', 'd=auto&s=yours', async p => { await buildFull(p); await btn(p, /the raw document/).click(); await settle(p, 300); }, '.mcm'],
    ['auto-activity', 'd=auto&s=yours', async p => { await seg(p, /^Activity$/).click(); await settle(p, 700); }, '.mcm'],
    ['auto-activity-long', 'd=auto&s=long', async p => { await seg(p, /^Activity$/).click(); await settle(p, 700); }, '.mcm'],
    ['auto-activity-more', 'd=auto&s=more', async p => { await seg(p, /^Activity$/).click(); await settle(p, 600); await btn(p, /Show older activity/).click(); await settle(p); }, '.mcm'],
    ['auto-activity-empty', 'd=auto&s=empty', async p => { await seg(p, /^Activity$/).click(); await settle(p, 600); }, '.mcm'],
    ['auto-activity-error', 'd=auto&s=error', async p => { await seg(p, /^Activity$/).click(); await settle(p, 600); }, '.mcm'],
    // 2. Messages
    ['msg-empty', 'd=msg&s=empty', async p => { await openMessages(p); }, '.mcm'],
    ['msg-saved', 'd=msg&s=saved', async p => { await openMessages(p); }, '.mcm'],
    ['msg-saved-long', 'd=msg&s=saved-long', async p => { await openMessages(p); }, '.mcm'],
    ['msg-delete', 'd=msg&s=saved', async p => { await openMessages(p); await p.locator('button[aria-label^="Delete "]').first().click(); await settle(p); }, '[role=dialog], .mcm'],
    ['msg-builder-new', 'd=msg&s=saved', async p => { await openMessages(p); await btn(p, /New card/).click(); await settle(p); }, '.mcm'],
    ['msg-builder', 'd=msg&s=saved', async p => { await openCard(p, 0); }, '.mcm'],
    ['msg-builder-long', 'd=msg&s=saved-long', async p => { await openCard(p, 1); }, '.mcm'],
    ['msg-builder-text', 'd=msg&s=saved-long', async p => { await openCard(p, 1); await seg(p, /^Text$/).click(); await settle(p, 400); }, '.mcm'],
    ['msg-builder-problems', 'd=msg&s=saved', async p => { await openCard(p, 2); await btn(p, /Post now/).click(); await settle(p); }, '.mcm'],
    ['msg-use-dialog', 'd=msg&s=saved', async p => { await openCard(p, 0); await btn(p, /Pin as info card/).click(); await settle(p); }, '[role=dialog], .mcm'],
    ['msg-schedule', 'd=msg&s=saved', async p => {
        await openCard(p, 0); await btn(p, /Schedule\.\.\./).click(); await settle(p, 500);
        await pick(p, 'How often', /Every week/); await searchPick(p, 'Time zone', 'Chicago', /America\/Chicago/);
    }, '[role=dialog], .mcm'],
    ['msg-schedule-once', 'd=msg&s=saved', async p => { await openCard(p, 0); await btn(p, /Schedule\.\.\./).click(); await settle(p, 500); await searchPick(p, 'Time zone', 'Chicago', /America\/Chicago/); }, '[role=dialog], .mcm'],
    ['msg-schedule-monthly-long', 'd=msg&s=saved-long', async p => {
        await openCard(p, 1); await btn(p, /Schedule\.\.\./).click(); await settle(p, 500);
        await pick(p, 'How often', /Every month/); await searchPick(p, 'Time zone', 'Buenos', /Buenos_Aires|Buenos Aires/);
    }, '[role=dialog], .mcm'],
    ['msg-sched', 'd=msg&s=sched', sched, '.mcm'],
    ['msg-sched-long', 'd=msg&s=sched-long', sched, '.mcm'],
    ['msg-sched-empty', 'd=msg&s=sched-empty', sched, '.mcm'],
    ['msg-sched-error', 'd=msg&s=sched-error', sched, '.mcm'],
    ['msg-sched-pending', 'd=msg&s=sched-pending', sched, '.mcm'],
    ['msg-sched-move', 'd=msg&s=sched', async p => { await sched(p); await btn(p, /Change time/).click(); await settle(p); }, '[role=dialog], .mcm'],
    ['msg-sched-cancel', 'd=msg&s=sched', async p => { await sched(p); await btn(p, /Cancel series/).click(); await settle(p); }, '[role=dialog], .mcm'],
    // 3. Cards in chat
    ['cards-view', 'd=cards&s=view', async () => {}, '[data-testid=cards-col]'],
    ['strip', 'd=cards&s=strip', async () => {}, '[data-testid=chat]'],
    ['strip-long', 'd=cards&s=strip-long', async () => {}, '[data-testid=chat]'],
    ['strip-collapsed', 'd=cards&s=strip', async p => { await p.locator('.cis-toggle').click(); await settle(p, 300); }, '[data-testid=chat]'],
    ['strip-manager', 'd=cards&s=strip-manager', async () => {}, '[data-testid=chat]'],
    ['strip-manager-long', 'd=cards&s=strip-long', async () => {}, '[data-testid=chat]'],
    ['strip-unpin', 'd=cards&s=strip-manager', async p => { await btn(p, /Unpin info card/).click(); await settle(p, 400); }, '[role=dialog], [data-testid=chat]'],
    ['strip-bad', 'd=cards&s=strip-bad', async () => {}, '[data-testid=chat]'],
    ['strip-gone', 'd=cards&s=strip-gone', async () => {}, '[data-testid=chat]'],
    // 4. Levels
    ['levels', 'd=levels&s=on', async () => {}, '[data-testid=mca-panel]'],
    ['levels-form', 'd=levels&s=on', async p => { await btn(p, /^Add a level$/).click(); await settle(p, 300); }, '[data-testid=mca-panel]'],
    ['levels-form-error', 'd=levels&s=on', async p => { await btn(p, /^Add a level$/).click(); await settle(p, 300); await btn(p, /^Add level$/).click(); await settle(p, 300); }, '[data-testid=mca-panel]'],
    ['levels-empty', 'd=levels&s=empty', async () => {}, '[data-testid=mca-panel]'],
    ['levels-error', 'd=levels&s=error', async () => {}, '[data-testid=mca-panel]'],
    ['levels-off', 'd=levels&s=off', async () => {}, '[data-testid=mca-panel]'],
    ['mine-ready', 'd=mine&s=ready', async () => {}, '[data-testid=mca-page]'],
    ['mine-long', 'd=mine&s=long', async () => {}, '[data-testid=mca-page]'],
    ['mine-off', 'd=mine&s=off', async () => {}, '[data-testid=mca-page]'],
    ['mine-optout', 'd=mine&s=optout', async () => {}, '[data-testid=mca-page]'],
    ['mine-noboard', 'd=mine&s=noboard', async () => {}, '[data-testid=mca-page]'],
    ['mine-boarderr', 'd=mine&s=boarderr', async () => {}, '[data-testid=mca-page]'],
    ['mine-error', 'd=mine&s=error', async () => {}, '[data-testid=mca-page]'],
    // 5. MCP review
    ['review-all', 'd=review&s=all', async () => {}, '[data-testid=ai-review]'],
    ['review-one', 'd=review&s=one', async () => {}, '[data-testid=ai-review]'],
    ['review-last', 'd=review&s=last', async () => {}, '[data-testid=ai-review]'],
    ['review-single', 'd=review&s=single', async () => {}, '[data-testid=ai-review]'],
    ['review-long', 'd=review&s=long', async () => {}, '[data-testid=ai-review]'],
    ['review-toggle', 'd=review&s=all', async (p, report) => {
        await p.locator('button[aria-label^="Leave out Message filters"]').click(); await settle(p, 200);
        const t = await p.locator('button:has-text("Apply")').first().textContent();
        if (!/Apply 2 of 3 groups/.test(t ?? '')) report(['apply-label', t]);
    }, '[data-testid=ai-review]'],
];

const FIND = rootSel => {
    const out = [];
    const root = document.querySelector(rootSel.split(',')[0].trim()) ?? document.querySelector(rootSel);
    if (!root) return [['no-root', rootSel]];
    const vw = innerWidth, vh = innerHeight;
    if (document.documentElement.scrollWidth > vw + 1) out.push(['page-h-scroll', document.documentElement.scrollWidth, vw]);
    const portals = [...document.querySelectorAll('[role=menu],[role=dialog],[role=listbox]')];
    for (const r of new Set([root, ...portals])) for (const el of r.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        if (el.closest('.sr-only') || /sr-only/.test(String(el.className))) continue;
        const name = el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/).slice(0, 2).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 36) + '"';
        if (b.right > vw + 1 || b.left < -1) out.push(['offscreen-x', name, Math.round(b.left), Math.round(b.right)]);
        const ell = cs.textOverflow === 'ellipsis';
        if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && el.children.length === 0 && (el.textContent || '').trim() && !ell && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') out.push(['text-clipped-x', name, el.scrollWidth, el.clientWidth]);
        if ((el.tagName === 'BUTTON') && el.scrollWidth > el.clientWidth + 2 && !ell) out.push(['control-text-spill', name, el.scrollWidth, el.clientWidth]);
    }
    for (const dlg of document.querySelectorAll('.mcard, [role=dialog]')) {
        const b = dlg.getBoundingClientRect();
        if (b.width && (b.bottom > vh + 1 || b.top < -1)) out.push(['dialog-off-viewport', Math.round(b.top), Math.round(b.bottom), vh]);
    }
    return out;
};

// Keyboard reachability: drop focus, press Tab once; focus must land on a control that is on screen and shows a focus indicator.
const KBD = () => {
    const el = document.activeElement;
    if (!el || el === document.body) {
        // A state with nothing to press (empty / pending / "not counted") has nothing to reach: only a page that HAS controls and no tab stop is a finding.
        const scope = document.querySelector('[role=dialog]') ?? document.querySelector('[data-testid=panel], [data-testid=chat], .mcm') ?? document.body;
        const has = [...scope.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex="0"]')].some(x => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
        return has ? [['kbd-no-focus']] : [];
    }
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const out = [];
    if (b.width === 0 || b.height === 0 || b.bottom < 0 || b.top > innerHeight) out.push(['kbd-focus-offscreen', el.tagName, (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)]);
    const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== 'none');
    if (!ring) out.push(['kbd-no-ring', el.tagName + '.' + String(el.className).split(/\s+/).slice(0, 2).join('.'), (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)]);
    return out;
};
const KBD_SHOT = new Set(['auto-builder-full', 'msg-builder', 'msg-schedule', 'review-one', 'levels-form']);

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let total = 0, findings = 0;
const perScene = {};
for (const size of SIZES) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.dsf, reducedMotion: 'reduce' });
    for (const [id, query, act, rootSel] of SCENES) {
        if (only.length && !only.some(o => id === o || (o.endsWith('*') && id.startsWith(o.slice(0, -1))))) continue;
        const page = await ctx.newPage();
        page.setDefaultTimeout(12000);
        const errs = [];
        page.on('pageerror', e => errs.push(e.message));
        const extra = [];
        try {
            await page.goto(`${BASE}?${query}&theme=${theme}`, { timeout: 90000 });
            await page.waitForSelector(rootSel.split(',')[0].trim(), { timeout: 20000 }).catch(() => {});
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(1200);
            await act(page, f => extra.push(f));
            await page.mouse.move(2, 2);
            await page.waitForTimeout(300);
            const f = [...(await page.evaluate(FIND, rootSel)), ...extra];
            const tag = `${theme}__${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf + 'x' : ''}`;
            if (keep(id, tag)) await page.screenshot({ path: `${OUT}/${id}__${tag}.png`, timeout: 40000 });
            // With a dialog open focus is trapped inside it, so keep it where the dialog put it; otherwise start from "nothing focused".
            await page.evaluate(() => { const a = document.activeElement; if (a && a !== document.body && !document.querySelector('[role=dialog]')) a.blur(); });
            await page.keyboard.press('Tab');
            await page.waitForTimeout(100);
            // The browser resumes from where the last click was; when that was the final tab stop the first Tab leaves the page, so wrap once.
            if (await page.evaluate(() => document.activeElement === document.body)) { await page.keyboard.press('Tab'); await page.waitForTimeout(100); }
            f.push(...(await page.evaluate(KBD)));
            if (KBD_SHOT.has(id) && keep(id, tag)) await page.screenshot({ path: `${OUT}/${id}__${tag}__tab.png`, timeout: 40000 });
            total++;
            const uniq = [...new Map(f.map(x => [x.join('|'), x])).values()].slice(0, 8);
            findings += uniq.length + (errs.length ? 1 : 0);
            perScene[id] = (perScene[id] ?? 0) + uniq.length + (errs.length ? 1 : 0);
            console.log(`${uniq.length || errs.length ? 'FIND' : 'ok  '} ${id} ${theme} ${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf : ''}`, uniq.length ? JSON.stringify(uniq) : '', errs.length ? 'PAGEERR ' + errs[0] : '');
        } catch (e) {
            findings++;
            perScene[id] = (perScene[id] ?? 0) + 1;
            console.log(`FAIL ${id} ${theme} ${size.w}x${size.h}: ${String(e.message).split('\n')[0]}`);
        }
        await page.close();
    }
    await ctx.close();
}
await browser.close();
console.log('PER_SCENE', JSON.stringify(perScene));
console.log(`scenes checked ${total}, layout/functional findings ${findings} -> ${OUT}`);
