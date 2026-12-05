// "Server forces blur" + card-builder picture picker QA: screenshots + layout / keyboard / functional checks of the REAL components, one browser, every size x theme.
//   npx vite --config harness/blur-server-rule.vite.config.ts            (serves :5394)
//   flock /tmp/claude-1001/chrome.lock node harness/blur-server-rule-shots.mjs [scene | prefix* ...]
//   env: OUT=<dir> LABEL=<sub dir> SIZES=1000x720,... THEMES=dark,light KEEP=all
// Every scene is checked at every size and theme (findings must be 0); only the PNGs matching KEEP_DEFAULT are written. KEEP=all writes everything.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5394/harness/blur-server-rule.html';
const OUT = (process.env.OUT ?? '/tmp/claude-1001/shots-blur-server-rule') + '/' + (process.env.LABEL ?? 'run');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

// The three things the task asks to see at every size in both themes, plus the states worth one look each.
const ALL = /./;
const KEEP_DEFAULT = { 'rules-row-off': ALL, 'rules-row-on': ALL, 'chat-forced': ALL, 'builder-picture': ALL, 'chat-uncovered': /^dark__1000x720$/, 'chat-unchecked': /^dark__1000x720$/, 'chat-revealed': /^dark__1000x720$/, 'builder-empty': /^dark__1000x720$/, 'builder-picture-blurred': /^dark__1366x768$/, 'builder-error-type': /^dark__1000x720$/, 'builder-error-unreadable': /^dark__1000x720$/ };
const keep = (id, tag) => process.env.KEEP === 'all' || (KEEP_DEFAULT[id] && KEEP_DEFAULT[id].test(tag));

const btn = (p, re, scope = 'body') => p.locator(`${scope} button`).filter({ hasText: re }).first();
const settle = (p, ms = 450) => p.waitForTimeout(ms);
const R = '[data-testid=chat-col]';
const B = '[data-testid=msg-builder]';
const F = '[data-testid=rules-root]';

// Real image files for the file input: a calm picture, a wrong type (GIF), and noise that cannot be shrunk under 150 KB.
const makeFile = (p, kind) => p.evaluate(async (kind) => {
    if (kind === 'corrupt') return { name: 'broken.png', mimeType: 'image/png', b64: btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) + 'this is not really a picture, the header lies'.repeat(20)) };
    if (kind === 'gif') return { name: 'party.gif', mimeType: 'image/gif', b64: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' };
    const w = kind === 'noise' ? 1800 : 900, h = kind === 'noise' ? 1800 : 520;
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d');
    if (kind === 'noise') {
        const im = g.createImageData(w, h);
        for (let i = 0; i < im.data.length; i += 4) { im.data[i] = Math.random() * 255; im.data[i + 1] = Math.random() * 255; im.data[i + 2] = Math.random() * 255; im.data[i + 3] = 255; }
        g.putImageData(im, 0, 0);
    } else {
        const sky = g.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, 'hsl(205 70% 62%)'); sky.addColorStop(1, 'hsl(245 80% 82%)');
        g.fillStyle = sky; g.fillRect(0, 0, w, h);
        g.fillStyle = 'hsl(5 90% 90%)'; g.beginPath(); g.arc(w * 0.74, h * 0.28, h * 0.12, 0, 7); g.fill();
        for (let k = 0; k < 3; k++) {
            g.fillStyle = `hsl(${(405 + k * 18) % 360} 45% ${38 - k * 8}%)`;
            g.beginPath(); g.moveTo(0, h);
            for (let x = 0; x <= w; x += w / 16) g.lineTo(x, h * (0.62 + k * 0.1) - Math.sin(x / w * 6 + k * 2) * h * 0.08);
            g.lineTo(w, h); g.fill();
        }
    }
    const blob = await new Promise(r => c.toBlob(b => r(b), 'image/png'));
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { name: kind + '.png', mimeType: 'image/png', b64: btoa(s) };
}, kind);
const pick = async (p, kind) => {
    const f = await makeFile(p, kind);
    await p.locator('[data-testid=msg-picture-input]').setInputFiles({ name: f.name, mimeType: f.mimeType, buffer: Buffer.from(f.b64, 'base64') });
    await settle(p, 900);
};
const toFilters = async p => { await btn(p, /^Filters/).click(); await p.waitForSelector('[data-preset=explicit_blur]', { timeout: 20000 }); await settle(p, 300); };
// The rules page scrolls inside the harness panel: bring the last row (this one) to the bottom edge, above the sticky Save bar.
const toEnd = async p => { await p.evaluate(() => { const el = document.querySelector('[data-testid=panel]').parentElement; el.scrollTop = el.scrollHeight; }); await settle(p, 300); };
const turnOn = async p => {
    await p.locator('[aria-label="Blur explicit images for everyone: on or off"]').click();
    await p.locator('[role=option]').filter({ hasText: /^On/ }).click();
    await settle(p, 300);
};

const SCENES = [
    // The new row on Rules & filters
    ['rules-row-off', 'd=rules', async p => { await toFilters(p); await toEnd(p); }, F],
    ['rules-row-on', 'd=rules', async p => {
        await toFilters(p); await turnOn(p);
        await p.locator('[aria-label="Blur explicit images for everyone: show settings"]').click(); await settle(p, 300);
        await toEnd(p);
    }, F],
    // A member's view
    ['chat-forced', 'd=chat&s=covered&v=explicit', async p => { await p.waitForSelector('.cl-xb-overlay--explicit', { timeout: 15000 }); }, R],
    ['chat-revealed', 'd=chat&s=covered&v=explicit', async p => { await p.locator('.cl-xb-overlay--explicit').click(); await settle(p, 400); }, R],
    ['chat-uncovered', 'd=chat&s=uncovered&v=explicit', async p => { await settle(p, 800); }, R],
    ['chat-unchecked', 'd=chat&s=covered&v=fail', async p => { await p.waitForSelector('.cl-xb-overlay--explicit', { timeout: 15000 }); }, R],
    ['chat-pending', 'd=chat&s=covered&v=pending', async () => {}, R],
    ['chat-clear', 'd=chat&s=covered&v=clear', async p => { await settle(p, 800); }, R],
    // The card builder's picture
    ['builder-empty', 'd=builder', async () => {}, B],
    ['builder-picture', 'd=builder&v=clear', async p => { await pick(p, 'photo'); await p.waitForSelector('[data-testid=msg-preview] .icard-img-el', { timeout: 15000 }); }, B],
    ['builder-picture-blurred', 'd=builder&v=explicit', async p => { await pick(p, 'photo'); await p.waitForSelector('[data-testid=msg-preview] .cl-xb-overlay--explicit', { timeout: 15000 }); }, B],
    ['builder-error-type', 'd=builder', async p => { await pick(p, 'gif'); await p.waitForSelector('[data-testid=msg-picture-error]', { timeout: 5000 }); }, B],
    ['builder-error-unreadable', 'd=builder', async p => { await pick(p, 'corrupt'); await p.waitForSelector('[data-testid=msg-picture-error]', { timeout: 20000 }); }, B],
    // Functional checks (read the page, not just look at it)
    ['func-forced-override', 'd=chat&s=covered&v=explicit', async (p, report) => {
        await p.waitForSelector('.cl-xb-overlay--explicit', { timeout: 15000 });
        if ((await p.locator('.cl-xb').getAttribute('data-explicit-state')) !== 'explicit') report(['not-explicit']);
        const f = await p.evaluate(() => getComputedStyle(document.querySelector('.cl-xb-content')).filter);
        if (!/blur/.test(f)) report(['not-blurred', f]);
        if (!/Show/.test(await p.locator('.cl-xb-overlay--explicit').textContent())) report(['no-show']);
    }, R],
    ['func-uncovered-clear', 'd=chat&s=uncovered&v=explicit', async (p, report) => {
        await settle(p, 800);
        if (await p.locator('.cl-xb').count()) report(['guard-in-uncovered-channel']);
    }, R],
    ['func-unchecked-closed', 'd=chat&s=covered&v=fail', async (p, report) => {
        await p.waitForSelector('.cl-xb-overlay--explicit', { timeout: 15000 });
        if ((await p.locator('.cl-xb').getAttribute('data-explicit-state')) !== 'unchecked') report(['not-unchecked']);
        if (!/Couldn't check this image/.test(await p.locator('.cl-xb-overlay--explicit').textContent())) report(['unchecked-label']);
    }, R],
    ['func-rule-save-enabled', 'd=rules', async (p, report) => {
        await toFilters(p);
        if (!(await btn(p, /^Save$/).isDisabled())) report(['save-enabled-before-change']);
        await turnOn(p);
        if (await btn(p, /^Save$/).isDisabled()) report(['save-still-disabled']);
        if (!/On/.test(await p.locator('[aria-label="Blur explicit images for everyone: on or off"]').textContent())) report(['pill-not-on']);
    }, F],
    ['func-picture-limits', 'd=builder&v=clear', async (p, report) => {
        await pick(p, 'photo');
        const label = await p.locator('[data-testid=msg-picture-label]').textContent();
        const kb = Number((/(\d+) KB/.exec(label) ?? [])[1]);
        if (!(kb >= 1 && kb <= 150)) report(['size-not-within-150kb', label]);
        const src = await p.locator('[data-testid=msg-preview] .icard-img-el').getAttribute('src');
        if (!/^data:image\/webp;base64,/.test(src)) report(['preview-not-reencoded-webp', String(src).slice(0, 30)]);
    }, B],
    ['func-picture-remove', 'd=builder&v=clear', async (p, report) => {
        await pick(p, 'photo');
        await btn(p, /^Remove$/).click(); await settle(p, 300);
        if (await p.locator('[data-testid=msg-preview] .icard-img').count()) report(['picture-still-in-preview']);
        if (!(await btn(p, /Add picture/).count())) report(['no-add-picture-after-remove']);
    }, B],
    ['func-picture-error-recovers', 'd=builder&v=clear', async (p, report) => {
        await pick(p, 'gif');
        if (!(await p.locator('[data-testid=msg-picture-error]').count())) report(['no-error-for-gif']);
        await pick(p, 'photo');
        if (await p.locator('[data-testid=msg-picture-error]').count()) report(['error-not-cleared']);
        if (!(await p.locator('[data-testid=msg-preview] .icard-img-el').count())) report(['no-picture-after-recover']);
    }, B],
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
