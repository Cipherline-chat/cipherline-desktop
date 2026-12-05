// Safety QA: screenshots + layout checks of the REAL Safety screens, one browser, every size x theme.
//   npx vite --config harness/mod-ux-safety.vite.config.ts            (serves :5374)
//   OUT=<dir> LABEL=<sub dir> SIZES=1000x720,... THEMES=dark,light node harness/mod-ux-safety-shots.mjs [scene ...]
// Every scene is checked at every size and theme (layout findings must be 0); only the PNGs matching KEEP are written,
// so the committed set stays small. Set KEEP=all to write everything. ONE headless browser at a time on this box:
//   flock /tmp/claude-1001/mod-ux-browser.lock node harness/mod-ux-safety-shots.mjs
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5374/harness/mod-ux-safety.html';
const OUT = (process.env.OUT ?? '/tmp/mod-ux-safety') + '/' + (process.env.LABEL ?? 'mod-ux-build2');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

const KEEP_DEFAULT = {
    safety: /^(dark__(1000x720|1366x768|1920x1080|1280x800@2x)|light__(1000x720|1366x768))$/,
    'safety-attention': /^dark__1366x768$/,
    'safety-lockdown': /^dark__1366x768$/,
    'safety-fresh': /^dark__1000x720$/,
    'safety-lower': /^(dark__1366x768|light__1000x720)$/,
    'safety-limited': /^dark__1000x720$/,
    'safety-loading': /^dark__1366x768$/,
    'safety-error': /^dark__1366x768$/,
    'safety-migration': /^light__1366x768$/,
    'safety-join': /^(dark__1000x720|light__1000x720)$/,
    'safety-spam': /^(dark__1000x720|light__1366x768)$/,
    'safety-rogue': /^dark__1366x768$/,
    'safety-off': /^dark__1000x720$/,
    'safety-help': /^dark__1366x768$/,
    'dlg-lockdown': /^(dark__1000x720|light__1000x720)$/,
    'dlg-wizard': /^(dark__1000x720|light__1000x720)$/,
    'dlg-wizard-mods': /^dark__1000x720$/,
    'dlg-wizard-modlog': /^(dark__1000x720|light__1366x768)$/,
};
const keep = (id, tag) => process.env.KEEP === 'all' || (KEEP_DEFAULT[id] && KEEP_DEFAULT[id].test(tag));

const pane = p => p.locator('[data-testid=pane]');
const toModule = (p, id) => p.locator(`[data-testid=module-${id}] .mk-link`).click().then(() => p.waitForTimeout(700));
const next = async (p, n) => { for (let i = 0; i < n; i++) { await p.getByRole('button', { name: 'Next', exact: true }).click(); await p.waitForTimeout(250); } };
const scrollEnd = p => pane(p).evaluate(el => { el.scrollTop = el.scrollHeight; });

const SCENES = [
    ['safety', 's=default', async () => {}],
    ['safety-attention', 's=attention', async () => {}],
    ['safety-lockdown', 's=lockdown', async () => {}],
    ['safety-fresh', 's=fresh', async () => {}],
    ['safety-lower', 's=custom', async p => { await p.getByRole('button', { name: /Advanced settings/ }).click(); await p.waitForTimeout(500); await scrollEnd(p); await p.waitForTimeout(300); }],
    ['safety-limited', 's=limited', async () => {}],
    ['safety-loading', 's=loading', async () => {}],
    ['safety-error', 's=error', async () => {}],
    ['safety-migration', 's=migration', async () => {}],
    ['safety-join', 's=joinchecks', async p => { await toModule(p, 'join'); }],
    ['safety-spam', 's=trap', async p => { await toModule(p, 'spam'); }],
    ['safety-rogue', 's=default', async p => { await toModule(p, 'rogue'); }],
    ['safety-dm', 's=default', async p => { await toModule(p, 'dm'); }],
    ['safety-recovery', 's=default', async p => { await p.getByRole('button', { name: /Restore a channel/ }).click(); await p.waitForTimeout(700); }],
    ['safety-off', 's=default', async p => { await p.locator('[role=radio]').filter({ hasText: /^Off/ }).click(); await p.waitForTimeout(500); }],
    ['safety-help', 's=default', async p => { await p.locator('[data-testid=safety-help]').click(); await p.waitForTimeout(500); }],
    ['dlg-lockdown', 'd=lockdown&s=default', async () => {}],
    ['dlg-wizard', 'd=wizard&s=fresh', async () => {}],
    ['dlg-wizard-join', 'd=wizard&s=fresh', async p => { await next(p, 1); }],
    ['dlg-wizard-rules', 'd=wizard&s=fresh', async p => { await next(p, 2); }],
    ['dlg-wizard-mods', 'd=wizard&s=fresh', async p => { await next(p, 3); await p.locator('[role=radio]').filter({ hasText: /Make a Moderator role/ }).click(); await p.waitForTimeout(200); }],
    ['dlg-wizard-modlog', 'd=wizard&s=fresh', async p => { await next(p, 3); await p.locator('[role=radio]').filter({ hasText: /Make a Moderator role/ }).click(); await next(p, 1); await p.locator('[role=radio]').filter({ hasText: /Yes, make #mod-log/ }).click(); await p.waitForTimeout(200); }],
    ['dlg-wizard-done', 'd=wizard&s=fresh', async p => { await next(p, 5); }],
    // Functional checks.
    ['func-level-undo', 's=default', async (p, report) => {
        await p.locator('[role=radio]').filter({ hasText: /^Strict/ }).click(); await p.waitForTimeout(500);
        const http = await p.evaluate(() => window.__http);
        if (!http.some(([m, u, b]) => m === 'put' && /safety$/.test(u) && /"level":"strict"/.test(String(b)))) report(['level-put-missing']);
        const toast = await p.evaluate(() => (window.__toasts || []).at(-1));
        if (!toast || !/Strict/.test(toast.message) || toast.action?.label !== 'Undo') report(['undo-toast-missing', JSON.stringify(toast)]);
        const checked = await p.locator('[role=radio][aria-checked=true]').first().textContent();
        if (!/Strict/.test(checked ?? '')) report(['level-not-updated', checked]);
    }],
    ['func-trap-create', 's=default', async (p, report) => {
        await toModule(p, 'spam');
        await p.getByRole('button', { name: /Create it for me/ }).click(); await p.waitForTimeout(700);
        const http = await p.evaluate(() => window.__http);
        if (!http.some(([m, u, b]) => m === 'post' && /channels$/.test(u) && /do-not-post/.test(String(b)))) report(['trap-channel-post-missing']);
        if (!http.some(([m, u, b]) => m === 'put' && /safety$/.test(u) && /honeypot/.test(String(b)))) report(['trap-honeypot-put-missing']);
    }],
];

const FIND = () => {
    const out = [];
    const root = document.querySelector('.ms-root') ?? document.querySelector('[data-testid=pane]');
    if (!root) return [['no-root']];
    const vw = innerWidth;
    if (document.documentElement.scrollWidth > vw + 1) out.push(['page-h-scroll', document.documentElement.scrollWidth, vw]);
    const pane = document.querySelector('[data-testid=pane]');
    if (pane && pane.scrollWidth > pane.clientWidth + 1) out.push(['pane-h-scroll', pane.scrollWidth, pane.clientWidth]);
    const portals = [...document.querySelectorAll('[role=menu],[role=dialog],[role=listbox],.dlg-card')];
    for (const r of [root, ...portals]) for (const el of r.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        const name = el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/).slice(0, 2).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 36) + '"';
        if (b.right > vw + 1 || b.left < -1) out.push(['offscreen-x', name, Math.round(b.left), Math.round(b.right)]);
        const ell = cs.textOverflow === 'ellipsis';
        if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && el.children.length === 0 && (el.textContent || '').trim() && !ell && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') out.push(['text-clipped-x', name, el.scrollWidth, el.clientWidth]);
        if ((el.tagName === 'BUTTON' || /ms-pill|mk-chip|mk-tag|ms-btn/.test(String(el.className))) && el.scrollWidth > el.clientWidth + 2 && !ell) out.push(['control-text-spill', name, el.scrollWidth, el.clientWidth]);
        // a control column wider than its row (setting rows)
        if (/mk-row-ctl/.test(String(el.className))) { const row = el.parentElement.getBoundingClientRect(); if (b.right > row.right + 1) out.push(['ctl-outside-row', name]); }
    }
    // overlapping header actions
    const acts = [...document.querySelectorAll('.mk-ph-actions > *')].filter(e => e.getBoundingClientRect().width);
    for (let i = 1; i < acts.length; i++) { const a = acts[i - 1].getBoundingClientRect(), c = acts[i].getBoundingClientRect(); if (c.left < a.right - 1 && Math.abs(a.top - c.top) < 4) out.push(['header-overlap', acts[i - 1].textContent, acts[i].textContent]); }
    return out;
};

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let total = 0, findings = 0;
for (const size of SIZES) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.dsf, reducedMotion: 'reduce' });
    for (const [id, query, act] of SCENES) {
        if (only.length && !only.some(o => id === o || (o.endsWith('*') && id.startsWith(o.slice(0, -1))))) continue;
        const page = await ctx.newPage();
        page.setDefaultTimeout(12000);
        const errs = [];
        page.on('pageerror', e => errs.push(e.message));
        const extra = [];
        try {
            await page.goto(`${BASE}?${query}&theme=${theme}`, { timeout: 90000 });
            await page.waitForSelector('[data-testid=pane]', { timeout: 20000 });
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(/loading/.test(id) ? 600 : 1300);
            await act(page, f => extra.push(f));
            await page.mouse.move(2, 2);
            await page.waitForTimeout(300);
            const f = [...(await page.evaluate(FIND)), ...extra];
            const tag = `${theme}__${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf + 'x' : ''}`;
            if (keep(id, tag)) await page.screenshot({ path: `${OUT}/${id}__${tag}.png`, timeout: 40000 });
            total++;
            const uniq = [...new Map(f.map(x => [x.join('|'), x])).values()].slice(0, 8);
            findings += uniq.length;
            console.log(`${uniq.length ? 'FIND' : 'ok  '} ${id} ${theme} ${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf : ''}`, uniq.length ? JSON.stringify(uniq) : '', errs.length ? 'PAGEERR ' + errs[0] : '');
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
