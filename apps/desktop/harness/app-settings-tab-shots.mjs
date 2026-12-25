// Screenshots, layout checks and "does it work" checks of App Settings (Overview, Permissions, the app's own tab with the
// REAL app bundle in its frame), the "Post in" card dialog and app-link chips, at the owner's four window sizes, dark and
// light (contract §5.5, §9.5), for any of the built-in apps with a settings page.
//   AST_PORT=5483 npx vite --config harness/app-settings-tab.vite.config.ts
//   for d in forms forum ...; do node packages/miniapps-builtin/build.mjs packages/miniapps-builtin/$d --out X/$d; done
//   BUILDS=X OUT=<dir> [APPS=forms,kiosk] [MODE=all|shots|works|broken] node harness/app-settings-tab-shots.mjs
//   (or, as before, FORMS=<a Forms build's files dir> for Forms alone)
// Pictures go to OUT/<app>/<scene>-<size>-<theme>[-<scroll step>].png; OUT/summary.json has every check.
// Proves the overflow check works: it is run on ?broken=1 (a 1400px row) and MUST fail there.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.7977.30/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5483/harness/app-settings-tab.html';
const OUT = process.env.OUT ?? '/tmp/app-settings-tab-shots';
const BUILDS = process.env.BUILDS;
const FORMS = process.env.FORMS;
const MODE = process.env.MODE ?? 'all';
const ALL_APPS = ['forms', 'forum', 'calendar', 'soundboard', 'kiosk', 'verification', 'watchparty', 'partynight', 'wordnight', 'boardnight'];
const APPS = (process.env.APPS ?? (BUILDS ? ALL_APPS.join(',') : 'forms')).split(',').filter(Boolean);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const allSizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1706, 960, 1.5]];
const sizes = process.env.SIZES ? allSizes.filter(s => process.env.SIZES.split(',').includes(s[0])) : allSizes;
const themes = (process.env.THEMES ?? 'dark,light').split(',');
// Every app: Overview, Permissions and its own tab. Forms also keeps the scenes it always had.
const FORMS_EXTRA = ['perms-change', 'perms-advanced', 'fields', 'post', 'links', 'links-no'];
const scenesFor = (app) => (process.env.SCENES ? process.env.SCENES.split(',') : ['overview', 'perms', 'apptab', ...(app === 'forms' ? FORMS_EXTRA : [])]);
const results = [];
let failures = 0;
const check = (ok, msg, extra = {}) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); results.push({ ok: !!ok, msg, ...extra }); if (!ok) failures++; return !!ok; };

// The app builds, served on their own port (another origin, like clapp:// is in the app): /<app>/... = BUILDS/<app>/files/...
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg' };
let framesParam = '';
if (BUILDS || FORMS) {
    const srv = createServer((req, res) => {
        const parts = decodeURIComponent(new URL(req.url, 'http://x').pathname).split('/').filter(Boolean);
        const root = BUILDS ? normalize(join(BUILDS, parts.shift() ?? '', 'files')) : normalize(FORMS);
        const p = normalize(join(root, parts.join('/')));
        if (!p.startsWith(root) || !existsSync(p)) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'content-type': types[extname(p)] ?? 'application/octet-stream', 'access-control-allow-origin': '*' });
        res.end(readFileSync(p));
    });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${srv.address().port}`;
    framesParam = BUILDS ? `&frames=${encodeURIComponent(url)}` : `&forms=${encodeURIComponent(url)}`;
    process.on('exit', () => srv.close());
}

/** The frame of the app's own tab, when it is on screen. */
async function appFrame(page) {
    for (const f of page.frames()) {
        if (f === page.mainFrame()) continue;
        const el = await f.frameElement().catch(() => null);
        const box = el && await el.boundingBox().catch(() => null);
        if (box && box.width > 0 && box.height > 0) return f;
    }
    return null;
}

async function layout(page) {
    const frames = [];
    const f = await appFrame(page);
    if (f) frames.push(await f.evaluate(() => {
        const out = [];
        const vw = innerWidth, vh = innerHeight;
        if (!vw || !vh) return out;
        const name = (el) => String(el.className && typeof el.className === 'string' ? el.className : el.tagName).slice(0, 40);
        const se = document.scrollingElement;
        if (se && se.scrollWidth > vw + 1) out.push(`app frame scrolls sideways (${se.scrollWidth} > ${vw})`);
        // A page taller than the frame must scroll, never be cut off.
        const clips = (el) => /(hidden|clip)/.test(getComputedStyle(el).overflowY);
        if (se && se.scrollHeight > vh + 1 && (clips(document.documentElement) || clips(document.body))) {
            const scroller = [...document.querySelectorAll('body *')].some(el => /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1);
            if (!scroller) out.push(`app frame cuts its page off at the bottom (${se.scrollHeight} > ${vh})`);
        }
        for (const el of document.querySelectorAll('body *')) {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) continue;
            let p = el.parentElement, clipped = false;
            while (p && p !== document.body) { if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) { clipped = true; break; } p = p.parentElement; }
            if (!clipped && (r.right > vw + 1 || r.left < -1)) { out.push(`app frame: ${name(el)} sticks out (${Math.round(r.left)}-${Math.round(r.right)} of ${vw})`); break; }
        }
        // Panels: a box that holds more than it shows must scroll (or say so with an ellipsis), not cut off.
        for (const el of document.querySelectorAll('body *')) {
            const cs = getComputedStyle(el);
            if (!/(hidden|clip)/.test(cs.overflowY) || el.clientHeight < 120 || el.getAttribute('aria-hidden') === 'true') continue;
            if (el.scrollHeight > el.clientHeight + 4) { out.push(`app frame: ${name(el)} cuts off ${el.scrollHeight - el.clientHeight}px instead of scrolling`); break; }
        }
        // Words cut off without an ellipsis (a long role or member name). 1px wide = text for screen readers.
        for (const el of document.querySelectorAll('body *')) {
            const cs = getComputedStyle(el);
            if (el.children.length === 0 && el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1 && /(hidden|clip)/.test(cs.overflowX) && cs.textOverflow !== 'ellipsis' && (el.textContent ?? '').trim()) { out.push(`app frame: text clipped in ${name(el)} ("${el.textContent.trim().slice(0, 30)}")`); break; }
        }
        // A drop-down's chosen text is cut off (a native <select> clips it with no ellipsis and no way to read the rest).
        const pen = document.createElement('canvas').getContext('2d');
        for (const sel of document.querySelectorAll('select')) {
            const r = sel.getBoundingClientRect();
            const text = sel.selectedOptions[0]?.textContent?.trim();
            if (!r.width || !r.height || !text) continue;
            const cs = getComputedStyle(sel);
            pen.font = cs.font;
            const room = sel.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - (cs.appearance === 'none' ? 0 : 20);
            const need = pen.measureText(text).width;
            if (need > room + 2) { out.push(`app frame: drop-down text cut off ("${text.slice(0, 44)}" needs ${Math.round(need)}px, has ${Math.round(room)}px)`); break; }
        }
        // The app's own menus and popovers stay inside its frame.
        for (const el of document.querySelectorAll('[role=menu], [role=listbox], [role=dialog], [role=tooltip], [popover]')) {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue;
            if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) out.push(`app frame: ${el.getAttribute('role') ?? 'popover'} leaves the frame`);
        }
        return out;
    }).catch((e) => [`app frame could not be checked: ${String(e).slice(0, 80)}`]));
    const host = await page.evaluate(() => {
        const out = [];
        const vw = innerWidth, vh = innerHeight;
        if (document.scrollingElement.scrollWidth > vw + 1) out.push(`page scrolls sideways (${document.scrollingElement.scrollWidth} > ${vw})`);
        const boxes = [...document.querySelectorAll('[role=dialog], [role=menu], [role=listbox], .mapp-applink')];
        for (const box of boxes) {
            const c = box.getBoundingClientRect();
            if (!c.width) continue;
            // A chip lives in the scrolling chat: below the fold is fine, only sideways counts (the links scene grew, 2026-12-15).
            const vert = !box.classList.contains('mapp-applink');
            if (c.left < -1 || c.right > vw + 1 || (vert && (c.top < -1 || c.bottom > vh + 1))) out.push(`${box.getAttribute('role') ?? box.className} leaves the window (${Math.round(c.left)},${Math.round(c.top)} ${Math.round(c.width)}x${Math.round(c.height)})`);
            for (const el of box.querySelectorAll('*')) {
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height || getComputedStyle(el).position === 'fixed') continue;
                let p = el.parentElement, clipped = false;
                while (p && p !== box) { const cs = getComputedStyle(p); if (/(auto|scroll|hidden)/.test(cs.overflowX)) { clipped = true; break; } p = p.parentElement; }
                if (clipped) continue;
                if (r.right > c.right + 1 || r.left < c.left - 1) { out.push(`${String(el.className || el.tagName).slice(0, 40)} sticks out (${Math.round(r.left)}-${Math.round(r.right)} vs ${Math.round(c.left)}-${Math.round(c.right)})`); break; }
            }
        }
        for (const el of document.querySelectorAll('.mapp-who-row, .mapp-invite-preview, .mapp-applink')) {
            const r = el.getBoundingClientRect(); const pr = el.parentElement.getBoundingClientRect();
            if (r.width && r.right > pr.right + 1) { out.push(`${String(el.className).slice(0, 40)} wider than its block (${Math.round(r.width)} > ${Math.round(pr.width)})`); break; }
        }
        for (const el of document.querySelectorAll('[role=dialog] *, .mapp-applink *')) {
            const cs = getComputedStyle(el);
            if (el.children.length === 0 && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && cs.overflowX === 'hidden' && cs.textOverflow !== 'ellipsis') { out.push(`text clipped in ${String(el.className || el.tagName).slice(0, 40)}`); break; }
        }
        // Panels in the dialog scroll instead of cutting off.
        for (const el of document.querySelectorAll('[role=dialog] *')) {
            const cs = getComputedStyle(el);
            if (!/(hidden|clip)/.test(cs.overflowY) || el.clientHeight < 120 || el.closest('[aria-hidden=true]') || el.classList.contains('dock-caustics')) continue;
            // The body that holds the tabs: its tallest child is the tab, which scrolls itself.
            if (el.hasAttribute('data-modal-body')) continue;
            if (el.scrollHeight > el.clientHeight + 4) { out.push(`${String(el.className || el.tagName).slice(0, 40)} cuts off ${el.scrollHeight - el.clientHeight}px instead of scrolling`); break; }
        }
        // Every button in a dialog that is not inside a scroller stays on screen and clickable (the footer, the tabs).
        for (const b of document.querySelectorAll('[role=dialog] button')) {
            let p = b.parentElement, scrolls = false;
            while (p && p.getAttribute('role') !== 'dialog') { if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) { scrolls = true; break; } p = p.parentElement; }
            if (scrolls) continue;
            const r = b.getBoundingClientRect();
            if (r.width && (r.bottom > vh + 1 || r.right > vw + 1 || r.left < -1)) { out.push(`button "${(b.textContent ?? '').trim().slice(0, 20)}" off screen`); break; }
        }
        // The words of a "who" row are never squeezed to a sliver by its buttons.
        for (const el of document.querySelectorAll('.mapp-who-text')) {
            const r = el.getBoundingClientRect();
            if (r.height && r.width < 140) { out.push(`who row text squeezed to ${Math.round(r.width)}px`); break; }
        }
        // The app's frame fits its tab.
        for (const el of document.querySelectorAll('[data-testid=mapp-settings-frame]')) {
            const r = el.getBoundingClientRect();
            const dlg = el.closest('[role=dialog]')?.getBoundingClientRect();
            if (r.width && dlg && (r.left < dlg.left - 1 || r.right > dlg.right + 1)) out.push('the app frame is wider than the dialog');
            if (r.width && r.height < 200) out.push(`the app frame is only ${Math.round(r.height)}px tall`);
        }
        return out;
    });
    return [...host, ...frames.flat()];
}

/** Waits until the app's page in the frame has drawn and stopped changing (its "who can" list loads after a bridge call). */
async function frameSettled(page, timeout = 20000) {
    const end = Date.now() + timeout;
    let last = -1, same = 0;
    while (Date.now() < end) {
        const f = await appFrame(page);
        const n = f ? await f.evaluate(() => { const t = document.body?.innerText ?? ''; return /\bChecking\b|Loading/.test(t) ? -2 : t.length; }).catch(() => -1) : -1;
        if (n > 40 && n === last) { if (++same >= 3) return f; } else same = 0;
        last = n;
        await sleep(250);
    }
    return appFrame(page);
}

async function open(page, app, scene, theme, extra = '') {
    const real = { 'links-no': 'links' }[scene] ?? scene;
    await page.goto(`${BASE}?app=${app}&scene=${real}&theme=${theme}&fresh=1${framesParam}${extra}`, { timeout: 240000 });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await sleep(900);
    if (scene === 'perms-advanced') { await page.locator('[data-testid=mapp-advanced]').click(); await sleep(500); await page.locator('[data-testid=mapp-advanced]').evaluate((el) => el.scrollIntoView({ block: 'start' })); await sleep(300); }
    if (scene === 'apptab') { await frameSettled(page); await sleep(300); }
    if (scene === 'links-no') { await page.locator('.mapp-applink').nth(1).getByRole('button', { name: /Open/ }).click(); await sleep(500); }
}

/** Scrolled past Cipherline's own fields, the app's page has most of the tab (440px or all of it), not a small window inside a
 *  scrolling tab. undefined = nothing to scroll past here; null = it does; otherwise what is wrong. */
async function fillProblem(page) {
    const r = await page.evaluate(() => {
        const sc = document.querySelector('[data-testid=mapp-app-tab]'), fr = document.querySelector('[data-testid=mapp-settings-frame]');
        if (!sc || !fr || !sc.getBoundingClientRect().height || sc.scrollHeight - sc.clientHeight < 8 || sc.scrollTop < sc.scrollHeight - sc.clientHeight - 2) return null;
        const a = sc.getBoundingClientRect(), b = fr.getBoundingClientRect();
        return { visible: Math.round(Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)), tab: sc.clientHeight };
    });
    if (!r) return undefined;
    return r.visible >= Math.min(r.tab * 0.8, 430) ? null : `the app's page gets only ${r.visible}px of a ${r.tab}px tab`;
}

/**
 * Scrolls the dialog's tab, then the app's own page, a screen at a time, with the mouse wheel as a member would (an app
 * frame is its own process: a scroll set from script is not always painted before the picture is taken); a picture and
 * a layout check at each stop.
 */
async function scrollThrough(page, file, label) {
    const shots = [];
    const shoot = async (name) => {
        await sleep(450);
        const probs = await layout(page);
        check(probs.length === 0, `${label} ${name}: ${probs.join('; ') || 'clean'}`);
        shots.push(`${file}-${name}`);
        await page.screenshot({ path: `${file}-${name}.png` });
    };
    const host = page.locator('[role=dialog] [data-modal-scroll]:visible').first();
    const hb = await host.boundingBox().catch(() => null);
    const hostMore = hb ? await host.evaluate((el) => el.scrollHeight - el.clientHeight).catch(() => 0) : 0;
    const frameEl = page.locator('[data-testid=mapp-settings-frame] iframe:visible').first();
    if (hostMore > 8 && hb) {
        // Over the tab, away from the app's frame (the fields above it, or the very top of the tab).
        await page.mouse.move(hb.x + 24, hb.y + 12);
        for (let left = hostMore, i = 1; left > 8 && i <= 4; i++) {
            const before = await host.evaluate((el) => el.scrollTop);
            await page.mouse.wheel(0, Math.min(left, Math.round(hb.height * 0.85)));
            await sleep(300);
            const after = await host.evaluate((el) => el.scrollTop);
            if (after <= before) break;
            left -= after - before;
            await shoot(`host${i}`);
        }
    }
    const fill = await fillProblem(page);
    if (fill !== undefined) check(fill === null, `${label}: scrolled to the app's page, it has the room it needs ${fill ?? ''}`);
    const f = await appFrame(page);
    const fb = await frameEl.boundingBox().catch(() => null);
    if (f && fb) {
        await page.mouse.move(fb.x + fb.width / 2, fb.y + Math.min(fb.height / 2, 120));
        const pos = () => f.evaluate(() => [document.scrollingElement, ...document.querySelectorAll('body *')].reduce((n, el) => n + (el?.scrollTop ?? 0), 0)).catch(() => 0);
        for (let i = 1; i <= 4; i++) {
            const before = await pos();
            await page.mouse.wheel(0, Math.round(fb.height * 0.85));
            await sleep(300);
            if ((await pos()) <= before) break;
            await shoot(`s${i}`);
        }
    }
    return shots;
}

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const consoleNoise = /Origin trial controlled feature not enabled|Download the React DevTools|\[vite\]/;
function listen(page) {
    const errs = [];
    page.on('pageerror', e => errs.push(`pageerror: ${String(e).slice(0, 200)}`));
    page.on('console', m => { if (m.type() === 'error' && !consoleNoise.test(m.text())) errs.push(`console (${m.location()?.url?.includes('127.0.0.1') && !m.location()?.url?.includes('/harness/') && !m.location()?.url?.includes('/src/') ? 'app' : 'host'}): ${m.text().slice(0, 200)}`); });
    return errs;
}

// ── what each app's own page lets a manager change, and how to tell it stayed ───────────────────────────────────────
// `act` changes one thing on the page (or, for Soundboard, a field Cipherline draws above it, saved with Save); `saw`
// is what reached Cipherline; `check` reads it back from the page after the frame and the whole page are reloaded.
// `change` = the action whose Change button is pressed (it must open that row in Permissions).
const inFrame = async (page) => (await frameSettled(page)) ?? (() => { throw new Error('no app frame'); })();
const D = {
    forms: {
        change: 'forms.read',
        what: 'colour of new forms → Violet (log entry app.defaults)',
        act: async (f) => { await f.locator('label.sw[title=Violet]').click(); },
        saw: (s) => s.events.some(e => e.type === 'app.defaults' && JSON.stringify(e.body).includes('violet')),
        check: (f) => f.locator('input[aria-label=Violet]').isChecked(),
    },
    forum: {
        change: 'posts.moderate',
        what: 'list order → Newest posts (log) and slow mode between posts → 5 minutes (topics config)',
        act: async (f) => {
            await f.locator('[role=radiogroup][aria-label=Order] [role=radio]', { hasText: 'Newest posts' }).click();
            await sleep(600);
            const sel = f.locator('label:has-text("Between posts") select, select').first();
            const opt = await sel.locator('option', { hasText: '5 minutes' }).first().getAttribute('value');
            await sel.selectOption(opt);
        },
        saw: (s) => s.events.length > 0 && s.api.some(a => a.method === 'put' && a.path.endsWith('/topics/config')),
        check: async (f) => (await f.locator('[role=radiogroup][aria-label=Order] [role=radio]', { hasText: 'Newest posts' }).getAttribute('aria-checked')) === 'true'
            && /5 minutes/.test(await f.locator('select').first().evaluate((s) => s.options[s.selectedIndex]?.text ?? '')),
    },
    calendar: {
        change: 'events.rsvp',
        what: 'clock → 24-hour (log)',
        act: (f) => f.locator('select[aria-label="Clock"]').selectOption('24'),
        saw: (s) => s.events.length > 0,
        check: async (f) => (await f.locator('select[aria-label="Clock"]').inputValue()) === '24',
    },
    soundboard: {
        change: 'sounds.remove_any',
        what: 'Longest sound → 2 seconds and Loudest level → 60%, one after the other (settings.set → PATCH /installs/:id)',
        act: async (f) => {
            await f.locator('select[aria-label="Longest sound"]').selectOption('s2');
            await f.locator('select[aria-label="Loudest level"]').selectOption('v60');
        },
        saw: (s) => s.api.some(a => a.method === 'patch' && a.body?.settings?.max_seconds === 's2' && a.body.settings.max_volume === 'v60'),
        check: async (f) => (await f.locator('select[aria-label="Longest sound"]').inputValue()) === 's2' && (await f.locator('select[aria-label="Loudest level"]').inputValue()) === 'v60',
    },
    kiosk: {
        change: 'kiosk.present',
        what: 'what people can do with a page → read and scroll (log); a website added and one removed (web.addSite / web.removeSite)',
        act: async (f) => {
            await f.locator('select[aria-label="What people can do"]').selectOption('scroll');
            await sleep(600);
            await f.locator('#site').fill('menu.example.net');
            await f.locator('#site').press('Enter');
            await sleep(900);
            await f.locator('li:has(b[title="status.example.org"]) button:has-text("Remove"), button[aria-label^="Take status.example.org"], button[aria-label^="Remove status.example.org"]').first().click();
            await sleep(600);
            const confirm = f.locator('button', { hasText: /^(Take it off|Remove|Yes)/ });
            if (await confirm.count()) await confirm.first().click();
        },
        saw: (s) => s.events.length > 0 && s.api.some(a => a.method === 'post' && a.path.endsWith('/web/sites')) && s.api.some(a => a.method === 'delete' && a.path.includes('/web/sites/status.example.org')),
        check: async (f) => (await f.locator('select[aria-label="What people can do"]').inputValue()) === 'scroll'
            && (await f.locator('b[title="menu.example.net"]').count()) > 0 && (await f.locator('b[title="status.example.org"]').count()) === 0,
    },
    verification: {
        change: 'verify.vouch',
        what: 'how strict → Easy, then Save (verify.save → PUT /verify/config)',
        act: async (f) => {
            await f.locator('label.level', { hasText: 'Easy' }).click();
            await sleep(500);
            await f.locator('.savebar button', { hasText: /^Save/ }).click();
        },
        saw: (s) => s.api.some(a => a.method === 'put' && a.path.endsWith('/verify/config')),
        check: async (f) => (await f.locator('label.level', { hasText: 'Easy' }).getAttribute('class'))?.includes(' on') ?? false,
    },
    watchparty: {
        change: 'queue.add',
        what: 'reactions off (settings.set → PATCH /installs/:id)',
        act: (f) => f.locator('label.switch', { hasText: 'Reactions' }).click(),
        saw: (s) => s.api.some(a => a.method === 'patch' && a.body?.settings?.reactions === false),
        check: async (f) => !(await f.locator('label.switch', { hasText: 'Reactions' }).locator('input').isChecked()),
    },
    partynight: {
        change: 'party.write',
        what: 'Draw It, Guess It rounds → 3 (log entry room.defaults)',
        act: async (f) => { await f.locator('[data-game=draw] fieldset', { hasText: 'Rounds' }).locator('label', { hasText: /^3$/ }).click(); },
        saw: (s) => s.events.some(e => e.type === 'room.defaults'),
        check: (f) => f.locator('[data-game=draw] fieldset', { hasText: 'Rounds' }).locator('label', { hasText: /^3$/ }).locator('input').isChecked(),
    },
    wordnight: {
        change: 'games.manage',
        what: 'a game switched off (log)',
        act: async (f) => { await f.locator('label.set-game[data-game=crack]').click(); },
        saw: (s) => s.events.length > 0,
        check: async (f) => !(await f.locator('label.set-game[data-game=crack] input').isChecked()),
    },
    boardnight: {
        change: 'games.manage',
        what: 'the server ranking off (settings.set) and a game switched off (log entry app.set)',
        act: async (f) => {
            await f.locator('label.switch', { hasText: 'Server ranking' }).click();
            await f.locator('label.switch', { hasText: 'Crazy Eights' }).first().click();
        },
        saw: (s) => s.events.some(e => e.type === 'app.set') && s.api.some(a => a.method === 'patch' && a.body?.settings?.ranking === false),
        check: async (f) => !(await f.locator('label.switch', { hasText: 'Crazy Eights' }).first().locator('input').isChecked()) && !(await f.locator('label.switch', { hasText: 'Server ranking' }).locator('input').isChecked()),
    },
};

const seen = async (page) => page.evaluate(() => ({ api: window.__api, events: window.__events, sent: window.__sent, unknown: window.__unknown, clip: window.__clip, web: window.__webHostCalls, opened: window.__opened }));
const SEEDED = (app) => ['Moderators', 'Noisy Neighbour', 'Sam', 'admins with a long role name', 'Everyone'];

async function works(app) {
    const d = D[app] ?? { change: null, what: null };
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await ctx.newPage();
    const errs = listen(page);
    const row = { app };
    try {
        await open(page, app, 'apptab', 'dark');
        let f = await inFrame(page);
        const text = await f.evaluate(() => document.body.innerText);
        row.loads = check(text.trim().length > 40, `${app}: its own page loads in the real dialog (${text.trim().length} characters)`);
        const s0 = await seen(page);
        const names = SEEDED(app).filter(n => text.includes(n));
        row.access = check(s0.api.some(a => a.method === 'get' && a.path.endsWith('/access')) && names.length >= 2, `${app}: access.get gave the page its rows (shows ${names.join(', ') || 'nothing'})`);

        // A setting: changed on the page, seen by Cipherline, still there after the frame and the whole page reload.
        if (d.what) {
            if (d.host) await d.act(page); else await d.act(f);
            await sleep(1500);
            const s1 = await seen(page);
            const saw = d.saw(s1);
            check(saw, `${app}: ${d.what} reached Cipherline`, { events: s1.events.map(e => e.type) });
            if (d.host) {
                await sleep(800);
                const closed = await page.evaluate(() => window.__closed === true);
                check(closed, `${app}: Save closed the dialog`);
            }
            await page.evaluate(() => window.__remount());
            await sleep(600);
            if (d.host) await page.locator('[role=dialog] [role=tab]', { hasText: /Soundboard/ }).click().catch(() => undefined);
            f = await inFrame(page);
            const afterFrame = await d.check(f, page);
            check(afterFrame, `${app}: the change is still there after the frame is opened again`);
            await page.reload();
            await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
            f = await inFrame(page);
            const afterPage = await d.check(f, page);
            check(afterPage, `${app}: the change is still there after the page reloads`);
            row.saves = saw && afterFrame && afterPage;
        } else row.saves = 'n/a';

        // Change: every Change button on the page opens Permissions on its own action's row (and the page is still
        // there when the member comes back to its tab).
        if (d.change) {
            f = await inFrame(page);
            const acts = await f.evaluate(() => [...new Set([
                ...[...document.querySelectorAll('[data-action]')].filter(el => [...el.querySelectorAll('button')].some(b => /Change/.test(b.textContent ?? ''))).map(el => el.getAttribute('data-action')),
                ...[...document.querySelectorAll('button[data-testid^="change-"]')].map(b => b.getAttribute('data-testid').slice('change-'.length)),
            ])]);
            if (!acts.includes(d.change)) throw new Error(`no Change button for ${d.change} (found ${acts.join(', ')})`);
            const landedAll = [];
            for (const act of acts) {
                f = await inFrame(page);
                const btn = f.locator(`[data-action="${act}"] button, button[data-testid="change-${act}"]`).filter({ hasText: /Change/ }).first();
                await btn.scrollIntoViewIfNeeded();
                await btn.click();
                await page.waitForFunction(() => /^Permissions/.test(window.__tab() ?? ''), null, { timeout: 5000 }).catch(() => undefined);
                await sleep(600);
                const landed = await page.evaluate(() => {
                    const open = document.querySelector('.mapp-who-row.is-open');
                    if (!open) return { tab: window.__tab(), open: null };
                    const r = open.getBoundingClientRect();
                    const sc = open.closest('[data-modal-scroll]')?.getBoundingClientRect();
                    return { tab: window.__tab(), open: open.getAttribute('data-action'), inView: !!sc && r.top >= sc.top - 1 && r.bottom <= sc.bottom + 1 };
                });
                const ok = check(/^Permissions/.test(landed.tab ?? '') && landed.open === act && landed.inView, `${app}: Change (${act}) opened Permissions on that row ${JSON.stringify(landed)}`);
                landedAll.push(ok);
                if (act === d.change) await page.screenshot({ path: join(OUT, app, `works-change-landed.png`) });
                // Back to the app's tab: the same frame, still there.
                await page.locator('[role=dialog] [role=tab]').last().click();
                await sleep(500);
                const back = await appFrame(page);
                check(!!back && (await back.evaluate(() => document.body.innerText.length)) > 40, `${app}: back on its tab after ${act}, the page is still there`);
            }
            row.change = landedAll.every(Boolean) ? `${landedAll.length}/${landedAll.length}` : false;
        } else row.change = 'n/a';

        if (app === 'kiosk') {
            const s = await seen(page);
            const slots = await page.evaluate(() => document.querySelectorAll('.cl-web-slot, [data-web-slot], webview').length);
            row.noWeb = check(s.web.length === 0 && slots === 0, `kiosk: nothing on the settings page reached the web slot (host calls ${JSON.stringify(s.web)}, web views ${slots})`);
        }
        const s9 = await seen(page);
        check(s9.unknown.length === 0, `${app}: every REST call it made is one the harness knows (${s9.unknown.join(', ') || 'none unknown'})`);
        row.errors = errs.slice();
        check(errs.length === 0, `${app}: no console errors ${errs.join(' | ')}`);
    } catch (e) {
        check(false, `${app}: works run stopped: ${String(e).slice(0, 300)}`);
        await page.screenshot({ path: join(OUT, app, `works-stopped.png`) }).catch(() => undefined);
        row.errors = errs.slice();
    }
    await ctx.close();
    return row;
}

// Forms: Post in another channel, Copy link, and that link pasted in a DM.
async function formsShare() {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await ctx.newPage();
    const errs = listen(page);
    const out = {};
    try {
        await open(page, 'forms', 'post', 'dark');
        const general = '00000000-0000-4000-8000-000000000040';
        await page.locator(`[data-invite-row="c:${general}"] button`).click();
        await sleep(900);
        const s = await seen(page);
        out.post = check(s.sent.length === 1 && s.sent[0].conversation_id === general && s.api.some(a => a.method === 'post' && a.path.endsWith(`/channels/${general}/messages`)), `forms: Send beside #general posted the card there (${JSON.stringify(s.sent.map(x => x.conversation_id))})`);
        const sentText = await page.locator(`[data-invite-row="c:${general}"] button`).innerText();
        check(/Sent/.test(sentText), 'forms: the button says "Sent" and the dialog stays');

        await open(page, 'forms', 'post', 'dark');
        await page.locator('.mapp-invite-copy').click();
        await sleep(500);
        const clip = (await seen(page)).clip ?? '';
        out.copy = check(clip.startsWith('https://cipherline.chat/app/00000000-0000-4000-8000-000000000003#o='), `forms: Copy link gave ${clip.slice(0, 80)}…`);

        await open(page, 'forms', 'links', 'dark', `&link=${encodeURIComponent(clip)}`);
        const chip = page.locator('.mapp-applink').nth(2);
        const t = await chip.innerText();
        out.chip = check(/Staff application/.test(t) && /via Forms/.test(t) && /Fusion/.test(t), `forms: the copied link pasted in a DM draws as an app chip ("${t.replace(/\s+/g, ' ')}")`);
        await chip.getByRole('button', { name: /Open/ }).click();
        await sleep(700);
        const opened = (await seen(page)).opened;
        out.open = check(opened.length === 1 && opened[0].installId === '00000000-0000-4000-8000-000000000003', `forms: its Open opens Forms (${JSON.stringify(opened)})`);
        await page.screenshot({ path: join(OUT, 'forms', 'works-dm-chip.png') });
        check(errs.length === 0, `forms share: no console errors ${errs.join(' | ')}`);
    } catch (e) { check(false, `forms share stopped: ${String(e).slice(0, 300)}`); }
    await ctx.close();
    return out;
}

const summary = { apps: {}, broken: [], when: new Date().toISOString() };
try {
    if (MODE === 'all' || MODE === 'broken') {
        // The app's page is the app's own (another origin): its two breakages are put into the frame from outside.
        const FRAME_BREAKS = { wide: 'main, .page, .app, .sp, .home { min-width: 1400px !important }', cut: 'html, body, body * { overflow: hidden !important }' };
        const broken = [['forms', 'perms'], ['forms', 'post'], ['forms', 'links'], ...APPS.filter(a => a !== 'forms').map(a => [a, 'perms']), ...(APPS.includes('partynight') ? [['partynight', 'apptab']] : []),
            ...(BUILDS || FORMS ? [['forms', 'apptab', 'wide'], ['forms', 'apptab', 'cut']] : [])];
        for (const [app, s, frameBreak] of broken) {
            const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
            const page = await ctx.newPage();
            await open(page, app, s, 'dark', frameBreak ? '' : '&broken=1');
            if (frameBreak) { await (await appFrame(page)).addStyleTag({ content: FRAME_BREAKS[frameBreak] }); await sleep(300); }
            const probs = await layout(page);
            if (s === 'apptab' && !frameBreak) {
                // Cipherline's fields above the page, scrolled away: with the page's old height it gets a small window.
                const hb = await page.locator('[data-testid=mapp-app-tab]').boundingBox();
                await page.mouse.move(hb.x + 24, hb.y + 12);
                await page.mouse.wheel(0, 2000);
                await sleep(500);
                const fill = await fillProblem(page);
                if (fill) probs.push(fill);
            }
            const what = frameBreak ? `${app} ${s} with its page broken from outside (${frameBreak})` : `${app} ${s}`;
            summary.broken.push({ app, scene: s, frameBreak: frameBreak ?? null, caught: probs[0] ?? null });
            check(probs.length > 0, `layout check catches the deliberately broken ${what} (${probs[0] ?? 'nothing found'})`);
            mkdirSync(join(OUT, app), { recursive: true });
            await page.screenshot({ path: join(OUT, app, `broken-proof-${s}${frameBreak ? `-${frameBreak}` : ''}-1000x720.png`) });
            await ctx.close();
        }
    }
    for (const app of APPS) {
        mkdirSync(join(OUT, app), { recursive: true });
        const a = summary.apps[app] = { layout: {}, shots: [] };
        if (MODE === 'all' || MODE === 'shots') {
            for (const theme of themes) for (const [label, w, h, dpr] of sizes) {
                const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
                const page = await ctx.newPage();
                const errs = listen(page);
                let clean = true;
                for (const scene of scenesFor(app)) {
                    await open(page, app, scene, theme);
                    const probs = await layout(page);
                    clean = check(probs.length === 0, `${app} ${scene} ${label} ${theme}: ${probs.join('; ') || 'clean'}`) && clean;
                    const file = join(OUT, app, `${scene}-${label}-${theme}`);
                    await page.screenshot({ path: `${file}.png` });
                    a.shots.push(`${file}.png`);
                    if (scene === 'apptab' || scene === 'perms') {
                        const more = await scrollThrough(page, file, `${app} ${scene} ${label} ${theme}`);
                        a.shots.push(...more.map(m => `${m}.png`));
                    }
                }
                clean = check(errs.length === 0, `${app} ${label} ${theme}: no page errors ${errs.join(' | ')}`) && clean;
                a.layout[`${label} ${theme}`] = clean;
                await ctx.close();
            }
        }
        if (MODE === 'all' || MODE === 'works') {
            a.works = await works(app);
            if (app === 'forms') a.share = await formsShare();
        }
    }
} finally {
    await browser.close();
    writeFileSync(join(OUT, 'summary.json'), JSON.stringify({ ...summary, failures, results }, null, 1));
}
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
