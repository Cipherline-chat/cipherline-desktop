// Card images + card role-menu buttons QA: screenshots + layout / keyboard / functional checks of the REAL components, one browser, every size x theme.
//   npx vite --config harness/mod-closeout-cards.vite.config.ts            (serves :5393)
//   flock /tmp/claude-1001/chrome.lock node harness/mod-closeout-cards-shots.mjs [scene | prefix* ...]
//   env: OUT=<dir> LABEL=<sub dir> SIZES=1000x720,... THEMES=dark,light KEEP=all
// Every scene is checked at every size and theme (findings must be 0); only the PNGs matching KEEP_DEFAULT are written. KEEP=all writes everything.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5393/harness/mod-closeout-cards.html';
const OUT = (process.env.OUT ?? '/tmp/claude-1001/shots-closeout-cards') + '/' + (process.env.LABEL ?? 'run');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

// The four scenes the task asks to see at every size in both themes.
const ALL = /./;
const KEEP_DEFAULT = { 'img-ok': ALL, 'img-blurred': ALL, 'menu-button': ALL, 'menu-open': ALL, 'builder-img': /^dark__1366x768$/, 'img-unchecked': /^dark__1000x720$/, 'img-sizes': /^light__1000x720$/, 'img-tiny-blurred': /^dark__1000x720$/, 'img-long': /^dark__1000x720$/, 'img-loading': /^dark__1000x720$/, 'img-failed': /^dark__1000x720$/, 'img-pending': /^dark__1000x720$/, 'img-revealed': /^dark__1000x720$/, 'menu-atmax': /^dark__1000x720$/, 'menu-failed': /^dark__1000x720$/ };
const keep = (id, tag) => process.env.KEEP === 'all' || (KEEP_DEFAULT[id] && KEEP_DEFAULT[id].test(tag));

const btn = (p, re, scope = 'body') => p.locator(`${scope} button`).filter({ hasText: re }).first();
const settle = (p, ms = 450) => p.waitForTimeout(ms);
const http = p => p.evaluate(() => window.__http ?? []);
const toasts = p => p.evaluate(() => window.__toasts ?? []);
const openMenu = async p => { await btn(p, /Pick your roles/).click(); await settle(p, 700); };
const R = '[data-testid=cards-col]';

const SCENES = [
    // Card images
    ['img-ok', 'd=img&s=ok&v=clear', async p => { await p.waitForSelector('.icard-img-el', { timeout: 15000 }); }, R],
    ['img-blurred', 'd=img&s=ok&v=explicit', async p => { await p.waitForSelector('.cl-xb-overlay--explicit', { timeout: 15000 }); }, R],
    ['img-revealed', 'd=img&s=ok&v=explicit', async p => { await p.locator('.cl-xb-overlay--explicit').click(); await settle(p, 400); }, R],
    ['img-pending', 'd=img&s=ok&v=pending', async () => {}, R],
    ['img-loading', 'd=img&s=loading', async () => {}, R],
    ['img-failed', 'd=img&s=failed', async p => { await p.waitForSelector('[data-testid=icard-img-failed]', { timeout: 15000 }); }, R],
    ['img-unchecked', 'd=img&s=ok&v=fail&forced=1', async p => { await p.waitForSelector('.cl-xb-overlay--explicit', { timeout: 15000 }); }, R],
    ['img-fail-open', 'd=img&s=ok&v=fail', async p => { await p.waitForSelector('.icard-img-el', { timeout: 15000 }); await settle(p, 500); }, R],
    ['img-sizes', 'd=img&s=sizes&v=clear', async p => { await p.waitForFunction(() => document.querySelectorAll('.icard-img-el').length === 3, null, { timeout: 15000 }); }, R],
    ['img-tiny-blurred', 'd=img&s=tiny&v=explicit', async p => { await p.waitForSelector('.cl-xb-overlay--explicit', { timeout: 15000 }); }, R],
    ['img-long', 'd=img&s=long&v=clear', async p => { await p.waitForSelector('.icard-img-el', { timeout: 15000 }); }, R],
    ['img-none', 'd=img&s=none', async () => {}, R],
    ['img-bad', 'd=img&s=bad', async () => {}, R],
    ['builder-img', 'd=builder&s=img&v=clear', async p => { await p.waitForSelector('[data-testid=msg-preview] .icard-img-el', { timeout: 15000 }); }, '[data-testid=msg-builder]'],
    ['builder-plain', 'd=builder&s=plain', async () => {}, '[data-testid=msg-builder]'],
    // Card role-menu buttons
    ['menu-button', 'd=menu&s=button', async () => {}, R],
    ['menu-dm', 'd=menu&s=dm', async () => {}, R],
    ['menu-open', 'd=menu&s=open', openMenu, '[role=dialog]'],
    ['menu-atmax', 'd=menu&s=atmax', openMenu, '[role=dialog]'],
    ['menu-paused', 'd=menu&s=paused', openMenu, '[role=dialog]'],
    ['menu-permanent', 'd=menu&s=permanent', openMenu, '[role=dialog]'],
    ['menu-limit', 'd=menu&s=limit', openMenu, '[role=dialog]'],
    ['menu-gone', 'd=menu&s=gone', openMenu, '[role=dialog]'],
    ['menu-failed', 'd=menu&s=failed', openMenu, '[role=dialog]'],
    // Functional checks (read the requests and what the member was told)
    ['func-menu-claim', 'd=menu&s=open', async (p, report) => {
        await openMenu(p);
        await p.locator('[role=dialog] .rmv-opt').filter({ hasText: /Movie club/ }).click(); await settle(p, 600);
        const h = await http(p);
        const post = h.find(([m, u]) => m === 'post' && /\/role-menus\/[^/]+\/select$/.test(u));
        if (!post || !/"role_ids":\["00000000-0000-4000-8000-000000000022"\]/.test(post[2])) report(['claim-body', post && post[2]]);
        if (!(await toasts(p)).some(t => /You now have Movie club/.test(t.message))) report(['claim-toast']);
        if (h.filter(([m, u]) => m === 'get' && /\/role-menus$/.test(u)).length < 2) report(['no-reread']);
    }, '[role=dialog]'],
    ['func-menu-atmax-blocked', 'd=menu&s=atmax', async (p, report) => {
        await openMenu(p);
        const dis = await p.locator('[role=dialog] .rmv-opt').filter({ hasText: /Movie club/ }).isDisabled();
        if (!dis) report(['atmax-not-disabled']);
        if ((await http(p)).some(([m, u]) => m === 'post')) report(['posted-at-max']);
    }, '[role=dialog]'],
    ['func-img-reveal', 'd=img&s=ok&v=explicit', async (p, report) => {
        await p.waitForSelector('.cl-xb-overlay--explicit', { timeout: 15000 });
        if (!/Possibly explicit/.test(await p.locator('.cl-xb-overlay--explicit').textContent())) report(['label']);
        await p.locator('.cl-xb-overlay--explicit').click(); await settle(p, 300);
        if ((await p.locator('.icard-img .cl-xb').getAttribute('data-explicit-state')) !== 'shown') report(['not-revealed']);
    }, R],
    ['func-img-pending-blur', 'd=img&s=ok&v=pending', async (p, report) => {
        await settle(p, 800);
        if ((await p.locator('.icard-img .cl-xb').getAttribute('data-explicit-state')) !== 'pending') report(['not-pending']);
        const blurred = await p.evaluate(() => getComputedStyle(document.querySelector('.cl-xb-content')).filter);
        if (!/blur/.test(blurred)) report(['not-blurred', blurred]);
    }, R],
    ['func-img-unchecked-text', 'd=img&s=ok&v=fail&forced=1', async (p, report) => {
        await p.waitForSelector('.cl-xb-overlay--explicit', { timeout: 15000 });
        if (!/Couldn't check this image/.test(await p.locator('.cl-xb-overlay--explicit').textContent())) report(['unchecked-label']);
    }, R],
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
    // The picture must stay inside its card and keep the card inside the column.
    for (const img of document.querySelectorAll('.icard-img-el')) {
        const card = img.closest('.icard').getBoundingClientRect(), b = img.getBoundingClientRect();
        if (b.right > card.right + 1 || b.left < card.left - 1) out.push(['picture-outside-card', Math.round(b.left), Math.round(b.right), Math.round(card.left), Math.round(card.right)]);
        if (b.height > 285) out.push(['picture-too-tall', Math.round(b.height)]);
    }
    for (const dlg of document.querySelectorAll('.mcard, [role=dialog]')) {
        const b = dlg.getBoundingClientRect();
        if (b.width && (b.bottom > vh + 1 || b.top < -1)) out.push(['dialog-off-viewport', Math.round(b.top), Math.round(b.bottom), vh]);
    }
    return out;
};

const KBD = () => {
    const el = document.activeElement;
    if (!el || el === document.body) {
        const scope = document.querySelector('[role=dialog]') ?? document.querySelector('[data-testid=panel]') ?? document.body;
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

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let total = 0, findings = 0;
const perScene = {};
try {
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
                await page.evaluate(() => { const a = document.activeElement; if (a && a !== document.body && !document.querySelector('[role=dialog]')) a.blur(); });
                await page.keyboard.press('Tab');
                await page.waitForTimeout(100);
                if (await page.evaluate(() => document.activeElement === document.body)) { await page.keyboard.press('Tab'); await page.waitForTimeout(100); }
                f.push(...(await page.evaluate(KBD)));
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
} finally { await browser.close(); }
console.log('PER_SCENE', JSON.stringify(perScene));
console.log(`scenes checked ${total}, layout/functional findings ${findings} -> ${OUT}`);
