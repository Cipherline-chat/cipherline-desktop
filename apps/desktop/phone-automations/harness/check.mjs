#!/usr/bin/env node
/**
 * Drive the built page as a phone would: every screen at every size, a layout check on each (nothing off the side, clipped, unreachable or
 * smaller than 44px), a proof that the check catches broken pages, walks through the bridge messages, and screenshots.
 *
 *   node apps/desktop/phone-automations/harness/check.mjs [--shots <folder>] [--quick]
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { button, click, editFirst, flows, launch, makeHarness, openPage } from './lib.mjs';

const args = process.argv.slice(2);
const shots = args.includes('--shots') ? path.resolve(args[args.indexOf('--shots') + 1]) : null;
const quick = args.includes('--quick');
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;
const SIZES = [{ width: 360, height: 640 }, { width: 375, height: 667 }, { width: 430, height: 932 }];

/** Runs in the page. Returns one line per thing wrong with what is on screen (the topmost layer). */
function inspect({ top = 0, bottom = 0, keyboard = 0 }) {
    const vw = window.innerWidth;
    const vh = window.innerHeight - keyboard;
    const found = new Set();
    const label = el => `${el.tagName.toLowerCase()}.${String(el.getAttribute('class') ?? '').trim().split(/\s+/).join('.')} "${(el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`;
    const visible = el => {
        for (let o = el; o; o = o.parentElement) { const s = getComputedStyle(o); if (s.opacity === '0' || s.visibility === 'hidden' || s.display === 'none') return false; }
        const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1;
    };
    const layer = [...document.querySelectorAll('.selm.cl-portal.open, .mk-menu')].at(-1) ?? [...document.querySelectorAll('.mod')].at(-1);
    if (!layer) return ['nothing on screen'];
    if (document.scrollingElement.scrollWidth > vw) found.add(`the page scrolls sideways (${document.scrollingElement.scrollWidth} > ${vw})`);
    for (const el of [layer, ...layer.querySelectorAll('*')]) {
        if (!(el instanceof HTMLElement) || el.closest('.mab-sr') || !visible(el) || el.matches('.sind, .mab-sr')) continue;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        if (r.right > vw + 0.5 || r.left < -0.5) found.add(`off the side: ${label(el)} ${Math.round(r.left)}..${Math.round(r.right)}`);
        // A field scrolls its own value sideways; that is not something cut off.
        const spills = !el.matches('input, textarea') && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0;
        const hasText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
        if (spills && s.overflowX !== 'visible') found.add(`cut off or scrolls sideways: ${label(el)} ${el.scrollWidth} > ${el.clientWidth}`);
        else if (spills && hasText) found.add(`text wider than its box: ${label(el)} ${el.scrollWidth} > ${el.clientWidth}`);
        if (el.matches('input, textarea') && parseFloat(s.fontSize) < 16) found.add(`iOS zooms into this field (${s.fontSize}): ${label(el)}`);
        if (/hidden|clip/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 2 && el.textContent.trim()) found.add(`cut off below: ${label(el)}`);
    }
    const scrollers = [...document.querySelectorAll('*')].filter(e => e.scrollTop > 0).map(e => [e, e.scrollTop]);
    const controls = [...layer.querySelectorAll('button, input, textarea, [role="option"], a[href]')].filter(el => !el.disabled && !el.closest('.mab-sr') && visible(el));
    for (const el of controls) {
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const hits = (x, y) => { const h = document.elementFromPoint(x, y); return !!h && (h === el || el.contains(h)); };
        if (cy < 0 || cy > vh || !hits(cx, cy)) { found.add(`cannot be reached: ${label(el)}`); continue; }
        const wide = r.width >= 43.5 || (hits(cx - 21.5, cy) && hits(cx + 21.5, cy));
        const tall = r.height >= 43.5 || (hits(cx, cy - 21.5) && hits(cx, cy + 21.5));
        if (!wide || !tall) found.add(`small target: ${label(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
        if (r.top < top - 0.5 && cy < top) found.add(`under the top edge: ${label(el)}`);
    }
    // The ends of the sheet must clear the screen's own edges.
    if (top || bottom) {
        const sheet = layer.matches('.mod') ? layer.querySelector('.mcard') : layer;
        sheet.scrollTop = 0;
        const title = sheet.querySelector('.dlg-title');
        if (title && title.getBoundingClientRect().top < top) found.add('the title is under the top edge');
        for (const e of [sheet, ...sheet.querySelectorAll('.selm-list, .mk-scroll')]) e.scrollTop = e.scrollHeight;
        const last = [...sheet.querySelectorAll('button, input, textarea, p, [role="option"]')].filter(visible).map(e => e.getBoundingClientRect().bottom);
        if (last.length && Math.max(...last) > vh - bottom + 0.5) found.add(`the end of the sheet is under the bottom edge (${Math.round(Math.max(...last))} > ${vh - bottom})`);
        sheet.scrollTop = 0;
    }
    for (const e of document.querySelectorAll('*')) if (e.scrollTop) e.scrollTop = 0;
    for (const [e, y] of scrollers) e.scrollTop = y;
    return [...found];
}

const failures = [];
let checked = 0;
const fail = (where, what) => failures.push(`${where}: ${what}`);
const sheetMessages = page => page.evaluate(() => window.__fake.sent);
/** Nothing may be asked outside the made-up server's routes, and the CSP must never have had to step in. */
async function honest(page, where) {
    const { refused, csp } = await page.evaluate(() => ({ refused: window.__fake.refused, csp: window.__fake.csp }));
    for (const r of refused) fail(where, `asked for something unknown: ${r.method} ${r.path}`);
    for (const v of csp) fail(where, `CSP blocked ${v}`);
    for (const e of page.errors) fail(where, `console: ${e}`);
}

async function screen(browser, harness, name, size, options = {}) {
    const { shot, keyboard, ...opts } = options;
    const flow = flows[name];
    const where = `${name} ${size.width}x${size.height} ${opts.theme ?? 'dark'}${opts.zoom === 2 ? ' 200%' : ''}${opts.top ? ' insets' : ''}${keyboard ? ` keyboard(${keyboard})` : ''}`;
    const page = await openPage(browser, harness, { ...size, ...opts, ...flow.opts });
    try {
        await flow.run(page);
        let kb = 0;
        if (keyboard === 'resize') {
            // Android: the web view gets shorter.
            await page.setViewportSize({ width: size.width, height: Math.round(size.height / 2) });
            await page.waitForTimeout(400);
        } else if (keyboard === 'overlay') {
            // iOS: the page keeps its height and the keyboard lies over the lower half.
            kb = Math.round(size.height / 2);
            await page.evaluate(([h, k]) => { const s = document.documentElement.style; s.setProperty('--ph-vh', `${h}px`); s.setProperty('--ph-kb', `${k}px`); }, [size.height - kb, kb]);
            await page.waitForTimeout(400);
        }
        if (shot && shots) await page.screenshot({ path: path.join(shots, `${shot}.png`) });
        for (const problem of await page.evaluate(inspect, { top: opts.top ?? 0, bottom: opts.bottom ?? 0, keyboard: kb })) fail(where, problem);
        checked += 1;
        await honest(page, where);
    } catch (e) {
        fail(where, `the walk failed: ${e.message.split('\n')[0]}`);
        if (shots) await page.screenshot({ path: path.join(shots, `FAILED-${name}-${size.width}.png`) });
    }
    await page.context().close();
}

/** One tall picture of the whole editor (the sheet scrolls, so a screen-sized picture only shows its top). */
async function wholeEditor(browser, harness, name) {
    const page = await openPage(browser, harness, { ...SIZES[1], ...flows[name].opts });
    await flows[name].run(page);
    const height = await page.evaluate(() => document.querySelector('.mapp-auto-card').scrollHeight);
    await page.setViewportSize({ width: SIZES[1].width, height: Math.min(height, 7000) });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(shots, `${name}-375-whole-dark.png`), scale: 'css' });
    await page.context().close();
}

/** The check has to see a broken page as broken, or a clean run means nothing. */
async function provesItself(browser, harness) {
    const page = await openPage(browser, harness, { width: 360, height: 640, s: 'full' });
    await editFirst(page);
    const clean = await page.evaluate(inspect, {});
    await page.evaluate(() => {
        const set = (sel, style) => Object.assign(document.querySelector(sel).style, style);
        set('.mab-sentence', { width: '600px' });
        set('.mab-top .mk-link', { minHeight: '0', height: '20px', minWidth: '0', width: '20px', overflow: 'hidden' });
        set('.mab-title', { width: '60px', whiteSpace: 'nowrap', overflow: 'hidden' });
        const cover = document.createElement('div');
        Object.assign(cover.style, { position: 'fixed', left: '0', right: '0', bottom: '0', height: '55%', zIndex: '2147483647' });
        document.body.appendChild(cover);
    });
    const broken = await page.evaluate(inspect, {});
    const caught = {
        'too wide': broken.some(p => p.startsWith('off the side') && p.includes('mab-sentence')),
        'small target': broken.some(p => p.startsWith('small target') && p.includes('mk-link')),
        'cut-off text': broken.some(p => p.startsWith('cut off') && p.includes('mab-title')),
        'covered control': broken.some(p => p.startsWith('cannot be reached')),
    };
    await page.context().close();
    for (const [what, ok] of Object.entries(caught)) if (!ok) fail('self-test', `the check missed a broken case: ${what}`);
    console.log(`self-test: same screen clean before (${clean.length} findings), ${broken.length} findings when broken; caught ${Object.entries(caught).map(([k, v]) => `${k}=${v}`).join(', ')}`);
}

/** What the native app hears, step by step. */
async function walks(browser, harness) {
    const expect = (where, ok, what) => { if (!ok) fail(where, what); };
    const size = { width: 375, height: 667 };
    const back = async page => { const handled = await page.evaluate(() => window.clBack()); await page.waitForTimeout(400); return handled; };
    const types = async page => (await sheetMessages(page)).filter(m => m.type);
    const count = async (page, sel) => page.locator(sel).count();
    let ran = 0;
    const walk = async (name, opts, run) => {
        const page = await openPage(browser, harness, { ...size, ...opts });
        try { await run(page, name); ran += 1; await honest(page, name); } catch (e) { fail(name, `the walk failed: ${e.message.split('\n')[0]}`); }
        await page.context().close();
    };

    await walk('walk: make and save', { s: 'none' }, async (page, name) => {
        const first = await types(page);
        expect(name, first[0]?.type === 'ready', 'no ready first');
        expect(name, first.some(m => m.type === 'title' && m.title === 'When “join” is approved'), 'no title');
        await click(page, page.locator('.mab-field.is-role .selt').first());
        await click(page, page.getByRole('option', { name: 'Member', exact: true }));
        await click(page, button(page, 'Save automation'));
        const sent = await sheetMessages(page);
        const post = sent.find(m => m.method === 'POST' && m.path.endsWith('/automations'));
        expect(name, !!post && post.body && JSON.stringify(post.body).includes('app_submission_approved'), 'the save did not carry the automation');
        expect(name, sent.some(m => m.type === 'saved'), 'no saved message');
        expect(name, sent.filter(m => m.method).every(m => Object.keys(m).join() === 'id,method,path,query,body'), 'a request has another shape');
        expect(name, sent.filter(m => m.method).every(m => !/token|authorization|bearer/i.test(JSON.stringify(m))), 'a request carries a token');
        await click(page, button(page, 'Close').first());
        const close = (await types(page)).find(m => m.type === 'close');
        expect(name, close?.saved === true, `close said ${JSON.stringify(close)}`);
    });

    await walk('walk: system back with changes', { s: 'list' }, async (page, name) => {
        await editFirst(page);
        await page.getByRole('textbox', { name: 'Name' }).fill('Welcome new crew, again');
        await page.waitForTimeout(300);
        expect(name, (await types(page)).filter(m => m.type === 'unsaved').at(-1)?.value === true, 'unsaved was not announced');
        expect(name, await back(page) === true && await count(page, '.mod') === 2, 'back did not ask before discarding');
        expect(name, await back(page) === true && await count(page, '.mod') === 1 && await count(page, '.mab') === 1, 'back on the question did not keep editing');
        await back(page);
        await click(page, button(page, 'Discard changes'));
        expect(name, await count(page, '.mab') === 0, 'discard did not return to the list');
        expect(name, (await types(page)).filter(m => m.type === 'unsaved').at(-1)?.value === false, 'unsaved stayed on');
        expect(name, await back(page) === true, 'back on the list was not handled');
        const close = (await types(page)).find(m => m.type === 'close');
        expect(name, close?.saved === false, `close said ${JSON.stringify(close)}`);
        expect(name, await back(page) === false, 'back after closing should be the phone\'s');
    });

    await walk('walk: system back closes a picker first', { s: 'none' }, async (page, name) => {
        await click(page, page.locator('.mab-field.is-role .selt').first());
        expect(name, await count(page, '.selm.open') === 1, 'no picker');
        expect(name, await back(page) === true && await count(page, '.selm.open') === 0 && await count(page, '.mab') === 1, 'back did not just close the picker');
    });

    await walk('walk: create a role', { s: 'none' }, async (page, name) => {
        await flows['create-role'].run(page);
        await click(page, button(page, 'Create role'));
        const post = (await sheetMessages(page)).find(m => m.method === 'POST' && m.path.endsWith('/roles'));
        expect(name, post?.body?.name === 'Deck Hand', 'the role was not asked for');
        expect(name, (await page.locator('.mab-field.is-role .selt').first().innerText()).includes('Deck Hand'), 'the new role is not picked');
    });

    await walk('walk: may not create roles', { s: 'none', query: { roles: 'no' } }, async (page, name) => {
        await click(page, page.locator('.mab-field.is-role .selt').first());
        expect(name, await page.getByRole('option', { name: '+ Create a role…' }).count() === 0, 'offered anyway');
    });

    await walk('walk: wording goes to the phone', { s: 'full' }, async (page, name) => {
        await flows.wording.run(page);
        const post = (await sheetMessages(page)).find(m => m.method === 'POST' && m.path === '/native/templates');
        expect(name, post?.body?.kind === 'welcome' && post.body.text.includes('{user}'), 'the words were not handed to the phone');
        expect(name, await page.getByRole('button', { name: 'Saved', exact: true }).count() === 1, 'not shown as saved');
    });

    await walk('walk: the server says no', { s: 'list', query: { manual: '1' } }, async (page, name) => {
        await page.evaluate(() => { window.__fake.fail = { path: '/automations', status: 500 }; window.__fake.start(); });
        await page.waitForSelector('.mcm-err');
        await page.evaluate(() => { window.__fake.fail = null; });
        await click(page, button(page, 'Try again'));
        expect(name, await button(page, 'Edit').count() === 2, 'trying again did not load the list');
        page.errors.length = 0;
    });

    await walk('walk: second start replaces the first', { s: 'list' }, async (page, name) => {
        await page.evaluate(() => window.__fake.start());
        await page.waitForTimeout(600);
        expect(name, await count(page, '.mod') === 1, 'two sheets');
        expect(name, !(await types(page)).some(m => m.type === 'close'), 'the replaced one said close');
    });

    await walk('walk: bad start', { s: 'list', query: { manual: '1' } }, async (page, name) => {
        const ok = await page.evaluate(() => window.clStart({ serverId: '../x', app: {} }));
        expect(name, ok === false && (await types(page)).some(m => m.type === 'failed'), 'a bad start was accepted');
        page.errors.length = 0;
    });

    await walk('walk: German', { s: 'full', locale: 'de-DE' }, async (page, name) => {
        const catalog = await page.evaluate(() => window.__clCatalog ?? {});
        for (const word of ['Close', 'Cancel', 'Edit', 'Delete', 'Failed to create role', 'Save these words', 'This automation']) expect(name, !!catalog[word], `the German catalog lacks "${word}"`);
        expect(name, await button(page, catalog.Close).count() >= 1, 'the footer is not in German');
    });
    console.log(`bridge walks: ${ran} ran`);
}

const harness = await makeHarness();
const browser = await launch();
try {
    if (shots) fs.mkdirSync(shots, { recursive: true });
    await provesItself(browser, harness);
    await walks(browser, harness);
    const names = only ?? Object.keys(flows);
    for (const name of names) {
        // Every screen: each size in dark at normal and doubled text; 375 also in light and with a notch and home bar.
        for (const size of quick ? [SIZES[0]] : SIZES) {
            for (const zoom of [1, 2]) await screen(browser, harness, name, size, { zoom, shot: zoom === 1 ? `${name}-${size.width}x${size.height}-dark` : size.width === 360 ? `${name}-360x640-dark-200pct` : null });
        }
        await screen(browser, harness, name, SIZES[1], { theme: 'light', shot: `${name}-375x667-light` });
        await screen(browser, harness, name, SIZES[1], { top: 47, bottom: 34 });
    }
    if (shots) for (const name of ['editor-full', 'editor-triggers-2', 'editor-triggers-3'].filter(n => names.includes(n))) await wholeEditor(browser, harness, name);
    // The keyboard takes half the height while these are in use.
    for (const name of ['editor-new', 'create-role', 'team-email', 'wording', 'try-member', 'zone-picker', 'role-picker'].filter(n => names.includes(n))) {
        for (const size of quick ? [SIZES[0]] : SIZES) {
            await screen(browser, harness, name, size, { keyboard: 'overlay', shot: size.width === 375 ? `${name}-375x667-keyboard` : null });
            await screen(browser, harness, name, size, { keyboard: 'resize' });
            await screen(browser, harness, name, size, { keyboard: 'resize', zoom: 2 });
        }
    }
} finally {
    await browser.close();
    harness.remove();
}
const grouped = new Map();
for (const f of failures) { const key = f.replace(/^[^:]*: /, ''); grouped.set(key, [...(grouped.get(key) ?? []), f.split(':')[0]]); }
console.log(`${checked} screens checked, ${grouped.size} distinct problems (${failures.length} total)`);
for (const [what, where] of grouped) console.log(`- ${what}\n    ${where.length}x, e.g. ${where.slice(0, 3).join(' | ')}`);
process.exitCode = failures.length ? 1 : 0;
