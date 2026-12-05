// Build-3b (automations builder, messages, cards, levels, MCP review) QA: screenshots + layout checks of the REAL components, one browser, every size x theme.
//   npx vite --config harness/mod-ux-3b-welcome.vite.config.ts            (serves :5391)
//   flock /tmp/claude-1001/chrome.lock node harness/mod-ux-3b-welcome-shots.mjs [scene | prefix* ...]
//   env: OUT=<dir> LABEL=<sub dir> SIZES=1000x720,... THEMES=dark,light KEEP=all
// Every scene is checked at every size and theme (layout + keyboard findings must be 0); only the PNGs matching KEEP_DEFAULT are written. KEEP=all writes everything.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5394/harness/mod-ux-3b-welcome.html';
const OUT = (process.env.OUT ?? '/tmp/claude-1001/shots-3b-welcome') + '/' + (process.env.LABEL ?? 'run');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

const KEEP_DEFAULT = {
    'welcome': /^(dark__1366x768|light__1920x1080)$/,
    'welcome-editor': /^(dark__1366x768|light__1000x720)$/,
    'onboarding-editor': /^(dark__1000x720|light__1366x768)$/,
    'menu-builder-new': /^(dark__1366x768|light__1000x720)$/,
    'menu-builder-edit': /^dark__1000x720$/,
    'prompt': /^(dark__1366x768|light__1000x720)$/,
    'chanmenus-many': /^(dark__1366x768|light__1000x720)$/,
    'notice': /^dark__1366x768$/,
};
const keep = (id, tag) => process.env.KEEP === 'all' || (KEEP_DEFAULT[id] && KEEP_DEFAULT[id].test(tag));

const http = p => p.evaluate(() => window.__http);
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
    ['welcome', 'd=welcome&s=default', async () => {}, '.mcm'],
    ['welcome-long', 'd=welcome&s=long', async () => {}, '.mcm'],
    ['welcome-limited', 'd=welcome&s=limited', async () => {}, '.mcm'],
    ['welcome-pending', 'd=welcome&s=pending', async () => {}, '.mcm'],
    ['welcome-editor', 'd=welcome&s=default', async p => { await btn(p, /^Change$/).first().click(); await p.waitForTimeout(700); }, '.mcm'],
    ['welcome-editor-long', 'd=welcome&s=long', async p => { await btn(p, /^Change$/).first().click(); await p.waitForTimeout(700); }, '.mcm'],
    ['welcome-editor-variants', 'd=welcome&s=default', async p => { await btn(p, /^Change$/).first().click(); await p.waitForTimeout(500); await btn(p, /Add another wording/).click(); await p.waitForTimeout(300); }, '.mcm'],
    ['onboarding-editor', 'd=welcome&s=default', async p => { await p.locator('[data-testid=mcm-onboarding-card] button').filter({ hasText: /^Change$/ }).click(); await p.waitForTimeout(500); }, '.mcm'],
    ['onboarding-editor-long', 'd=welcome&s=long', async p => { await p.locator('[data-testid=mcm-onboarding-card] button').filter({ hasText: /^Change$/ }).click(); await p.waitForTimeout(500); }, '.mcm'],
    ['onboarding-empty', 'd=welcome&s=empty', async () => {}, '.mcm'],
    ['onboarding-problems', 'd=welcome&s=empty', async p => { await p.locator('[data-testid=mcm-onboarding-card] button').filter({ hasText: /^Set up$/ }).click(); await p.waitForTimeout(300); await btn(p, /Add a question/).click(); await p.waitForTimeout(200); await btn(p, /Save questions/).click(); await p.waitForTimeout(300); }, '.mcm'],
    ['menu-starters', 'd=welcome&s=default', async p => { await btn(p, /New role menu/).click(); await p.waitForTimeout(500); }, '.mcm'],
    ['menu-builder-new', 'd=welcome&s=default', async p => { await btn(p, /New role menu/).click(); await p.waitForTimeout(300); await p.locator('[data-testid=rmb-starter-colour]').click(); await p.waitForTimeout(500); }, '.mcm'],
    ['menu-builder-edit', 'd=welcome&s=default', async p => { await p.locator('button[aria-label^="Edit the role menu"]').first().click(); await p.waitForTimeout(600); }, '.mcm'],
    ['menu-builder-more', 'd=welcome&s=default', async p => { await p.locator('button[aria-label^="Edit the role menu"]').first().click(); await p.waitForTimeout(400); await p.locator('.mcb-step button[aria-expanded]').filter({ hasText: /who can use it/ }).click(); await p.waitForTimeout(300); }, '.mcm'],
    ['menu-builder-problems', 'd=welcome&s=default', async p => { await btn(p, /New role menu/).click(); await p.waitForTimeout(300); await p.locator('[data-testid=rmb-starter-blank]').click(); await p.waitForTimeout(300); await btn(p, /^Publish$/).click(); await p.waitForTimeout(300); }, '.mcm'],
    ['prompt', 'd=prompt&s=default', async () => {}, '.obq'],
    ['prompt-long', 'd=prompt&s=long', async () => {}, '.obq'],
    ['prompt-required', 'd=prompt&s=default', async p => { await btn(p, /^Done$/).click(); await p.waitForTimeout(300); }, '.obq'],
    ['prompt-answered', 'd=prompt&s=default', async p => { await p.locator('[data-testid=obq-answer]').nth(0).click(); await p.locator('[data-testid=obq-answer]').nth(4).click(); await p.waitForTimeout(300); }, '.obq'],
    ['chanmenus', 'd=chanmenus&s=default', async () => {}, '.mcm-chanmenus'],
    ['chanmenus-many', 'd=chanmenus&s=many', async () => {}, '.mcm-chanmenus'],
    ['chanmenus-collapsed', 'd=chanmenus&s=default', async p => { await p.locator('.mcm-chanmenus-toggle').click(); await p.waitForTimeout(300); }, '.mcm-chanmenus'],
    ['notice', 'd=notice&s=default', async p => { await p.waitForSelector('.anh-card', { timeout: 8000 }); }, '.anh'],
    // Functional checks
    ['func-menu-pick', 'd=chanmenus&s=default', async (p, report) => {
        await p.locator('.rmv-opt').nth(0).click(); await p.waitForTimeout(500);
        const h = await http(p);
        const c = h.find(([m, u]) => m === 'post' && /\/role-menus\/[^/]+\/select$/.test(u));
        if (!c || !/"role_ids":\["[0-9a-f-]+"\]/.test(c[2])) report(['select-body', c && c[2]]);
    }, '.mcm-chanmenus'],
    ['func-onboarding-submit', 'd=prompt&s=default', async (p, report) => {
        await p.locator('[data-testid=obq-answer]').nth(3).click(); await btn(p, /^Done$/).click(); await p.waitForTimeout(600);
        const h = await http(p);
        const c = h.find(([m, u]) => m === 'post' && /\/onboarding$/.test(u));
        if (!c || !/"option_ids":\["p1"\]/.test(c[2])) report(['onboarding-body', c && c[2]]);
    }, 'body'],
    ['func-welcome-save', 'd=welcome&s=default', async (p, report) => {
        await btn(p, /^Change$/).first().click(); await p.waitForTimeout(600);
        await p.locator('textarea[aria-label="Welcome message"]').fill('Hello {user}, welcome to {server}');
        await btn(p, /^Save welcome$/).click(); await p.waitForTimeout(800);
        const h = await http(p);
        const c = h.find(([m, u]) => m === 'put' && /automation-settings\/welcome$/.test(u));
        if (!c || !/"template_id":"tpl-new-1"/.test(c[2]) || /Hello/.test(c[2])) report(['welcome-body', c && c[2]]);
    }, '.mcm'],
    ['func-menu-publish', 'd=welcome&s=default', async (p, report) => {
        await p.locator('button[aria-label^="Edit the role menu"]').first().click(); await p.waitForTimeout(500);
        await btn(p, /Save changes/).click(); await p.waitForTimeout(700);
        const h = await http(p);
        const c = h.find(([m, u]) => m === 'put' && /\/role-menus\/[^/]+$/.test(u));
        if (!c || !/"mode":"unique"/.test(c[2])) report(['menu-body', c && c[2]]);
    }, '.mcm'],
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
