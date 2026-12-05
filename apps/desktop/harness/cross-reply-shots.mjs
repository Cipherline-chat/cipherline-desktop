// Cross-channel replies in real Chromium: screenshots at every window size x theme, geometry checks, the leak check,
// and one end-to-end click-through (pick Reply in a read-only channel -> move -> send / Esc).
//
//   npx vite --config harness/cross-reply.vite.config.ts      (serves :5362)
//   node harness/cross-reply-shots.mjs                        (env: OUT=<dir> BASE=... PW_CHROMIUM_EXE=... THEMES=dark,light SIZE=1366)
//
// The page has no API: every request to anything but the harness server is aborted and counted, except the one POST the
// flow sends, which is answered here and recorded (its body is what the server would receive).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5362/harness/cross-reply.html';
const OUT = process.env.OUT ?? '/tmp/cross-reply-shots';
mkdirSync(OUT, { recursive: true });
const SIZES = [{ w: 1000, h: 720, dsf: 1 }, { w: 1366, h: 768, dsf: 1 }, { w: 1920, h: 1080, dsf: 1 }, { w: 1280, h: 800, dsf: 2 }];
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const ONLY = process.env.SIZE ?? null;
let failures = 0, passes = 0, shots = 0;
const check = (name, ok, extra = '') => { if (ok) passes++; else failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });

async function open(ctx, qs, blocked, errs) {
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', e => errs.push(e.message));
    await page.goto(`${BASE}?${qs}`, { timeout: 60000 });
    await page.waitForFunction(() => window.__booted && window.__xcr, null, { timeout: 30000 });
    await page.waitForSelector('[id^="msg-"]');
    await page.waitForTimeout(500);
    return page;
}
const quote = (page, rowId) => page.locator(`#msg-${rowId} [data-testid="reply-quote"]`);
/** No element inside the chat column is wider than its box (the clipping / overflow check), and nothing scrolls sideways. */
async function noOverflow(page, label) {
    const r = await page.evaluate(() => {
        const bad = [];
        for (const el of document.querySelectorAll('[data-testid="reply-quote"], [data-testid="cross-reply-chip"]')) {
            const b = el.getBoundingClientRect();
            const chat = document.querySelector('#chat').getBoundingClientRect();
            if (b.right > chat.right + 0.5 || b.left < chat.left - 0.5) bad.push(`${el.dataset.testid} outside the chat column`);
            if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'hidden') bad.push(`${el.dataset.testid} overflows`);
            for (const c of el.querySelectorAll('*')) {
                const cb = c.getBoundingClientRect();
                if (cb.width && (cb.right > b.right + 0.5 || cb.left < b.left - 0.5)) { bad.push(`${el.dataset.testid}: a child sticks out (${c.textContent?.slice(0, 30)})`); break; }
            }
        }
        const se = document.scrollingElement;
        if (se.scrollWidth > se.clientWidth) bad.push('page scrolls sideways');
        return bad;
    });
    check(`${label}: no clipping / overflow`, r.length === 0, r.join('; '));
}

for (const theme of THEMES) {
    for (const sz of SIZES) {
        if (ONLY && String(sz.w) !== ONLY) continue;
        const tag = `${theme}-${sz.w}x${sz.h}${sz.dsf !== 1 ? '@' + sz.dsf + 'x' : ''}`;
        const ctx = await browser.newContext({ viewport: { width: sz.w, height: sz.h }, deviceScaleFactor: sz.dsf, reducedMotion: 'reduce' });
        const blocked = [];
        const posted = [];
        await ctx.route('**/*', (route) => {
            const req = route.request();
            const url = new URL(req.url());
            if (url.protocol === 'data:' || url.protocol === 'blob:' || (url.hostname === '127.0.0.1' && url.port === '5362')) return route.continue();
            if (url.hostname === '127.0.0.1' && url.port === '9' && req.method() === 'POST' && /\/v1\/channels\/[^/]+\/messages$/.test(url.pathname)) {
                const body = JSON.parse(req.postData() ?? '{}');
                posted.push({ path: url.pathname, body });
                return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: `srv-${posted.length}`, created_at: new Date().toISOString(), sender_user_id: 'a0000000-0000-4000-8000-000000000001', ...(body.reply_to_channel_id ? { reply_to_channel_id: body.reply_to_channel_id } : {}) }) });
            }
            blocked.push(`${req.method()} ${url.host}${url.pathname}`);
            return route.abort();
        });
        const errs = [];
        const shot = async (page, name) => { await page.mouse.move(2, 2); await page.waitForTimeout(250); const p = `${OUT}/${tag}-${name}.png`; await page.screenshot({ path: p }); shots++; console.log(`SHOT  ${p}`); };

        // 1. The chip in another channel.
        {
            const page = await open(ctx, `theme=${theme}&scene=chip`, blocked, errs);
            const chip = page.locator('[data-testid="cross-reply-chip"]');
            check(`${tag} chip: shown in #general`, await chip.count() === 1);
            const label = await chip.getAttribute('aria-label');
            check(`${tag} chip: "Replying to @mira in #announcements"`, label === 'Replying to @mira in #announcements', label);
            const vis = await chip.evaluate(el => { const b = el.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight && b.width > 200; });
            check(`${tag} chip: fully on screen`, vis);
            await noOverflow(page, `${tag} chip`);
            await shot(page, '01-chip-in-other-channel');
            await page.close();
        }
        // 2. The same pending reply, still in the read-only source channel.
        {
            const page = await open(ctx, `theme=${theme}&scene=chip-source`, blocked, errs);
            const text = await page.locator('[data-testid="cross-reply-chip"]').textContent();
            check(`${tag} chip (read-only source): says to open a channel you can post in`, /Open a channel you can post in/.test(text ?? ''), text);
            await noOverflow(page, `${tag} chip-source`);
            await shot(page, '02-chip-in-readonly-source');
            await page.close();
        }
        // 3. Insider: the sent reply as seen by someone who can see the source (+ the deleted-source state, + control).
        {
            const page = await open(ctx, `theme=${theme}&scene=insider`, blocked, errs);
            const ids = await page.evaluate(() => window.__xcr.ids);
            await page.waitForFunction((id) => document.querySelector(`#msg-${id} [data-testid="reply-quote"]`)?.getAttribute('data-reply-state') === 'resolved', ids.G4, { timeout: 8000 }).catch(() => {});
            await page.waitForFunction((id) => document.querySelector(`#msg-${id} [data-testid="reply-quote"]`)?.getAttribute('data-reply-state') === 'deleted', ids.G5, { timeout: 8000 }).catch(() => {});
            const g2 = await quote(page, ids.G2).textContent();
            check(`${tag} insider: the #staff reply shows author, channel and content`, /sol/.test(g2) && /staff/.test(g2) && /posting rules/.test(g2), g2);
            const g4 = quote(page, ids.G4);
            check(`${tag} insider: the original NOT cached was fetched and resolves (#announcements)`, await g4.getAttribute('data-reply-state') === 'resolved' && /announcements/.test(await g4.textContent()) && /maintenance/.test(await g4.textContent()));
            const g5 = quote(page, ids.G5);
            check(`${tag} deleted source: "Original message was deleted" in #announcements, not a button`, await g5.getAttribute('data-reply-state') === 'deleted' && /Original message was deleted/.test(await g5.textContent()) && (await g5.evaluate(e => e.tagName)) !== 'BUTTON');
            const same = quote(page, ids.G6);
            check(`${tag} control: a same-channel reply draws today's quote (no cross state)`, await same.count() === 1 && (await same.getAttribute('data-reply-state')) === null);
            await noOverflow(page, `${tag} insider`);
            await shot(page, '03-reply-seen-by-insider');
            await g5.screenshot({ path: `${OUT}/${tag}-05-deleted-source.png` }); shots++;
            // 4. The jump: click the quote -> #announcements, the original centred + flashed.
            await g4.click();
            await page.waitForFunction((ann) => window.__xcr.state().active === ann, ids.ANN, { timeout: 8000 }).catch(() => {});
            const landed = await page.waitForFunction((m) => document.querySelector(`#msg-${m}.msg-reply-highlight`) !== null, ids.M_ANN, { timeout: 8000 }).then(() => true, () => false);
            check(`${tag} jump: opened #announcements and highlighted the original`, (await page.evaluate(() => window.__xcr.state().active)) === ids.ANN && landed);
            const inView = await page.evaluate((m) => { const b = document.querySelector(`#msg-${m}`)?.getBoundingClientRect(); return !!b && b.top >= 0 && b.bottom <= innerHeight; }, ids.M_ANN);
            check(`${tag} jump: the original is on screen`, inView);
            await page.screenshot({ path: `${OUT}/${tag}-06-jump-result.png` }); shots++; console.log(`SHOT  ${OUT}/${tag}-06-jump-result.png`);
            await page.close();
        }
        // 5. Outsider: the same reply as seen by someone who cannot see #staff. Leak check with a positive control above.
        {
            const page = await open(ctx, `theme=${theme}&scene=outsider`, blocked, errs);
            const ids = await page.evaluate(() => window.__xcr.ids);
            await page.waitForTimeout(700);
            const g2 = quote(page, ids.G2);
            check(`${tag} outsider: "Replying to a message you can't see"`, (await g2.textContent()) === "Replying to a message you can't see" && (await g2.getAttribute('data-reply-state')) === 'hidden');
            const leak = await page.evaluate(() => ({ text: document.body.innerText, html: document.body.innerHTML, fetches: window.__fetches ?? [] }));
            check(`${tag} outsider LEAK: no "staff", no original text, no author line anywhere on the page`, !/staff/i.test(leak.text) && !/posting rules/.test(leak.html), '');
            check(`${tag} outsider LEAK: the original was never fetched`, !leak.fetches.some(f => f.cid === ids.STAFF), JSON.stringify(leak.fetches));
            await noOverflow(page, `${tag} outsider`);
            await shot(page, '04-reply-seen-by-outsider');
            await page.close();
        }
        // 6. Loading state (the original's fetch never answers).
        {
            const page = await open(ctx, `theme=${theme}&scene=loading`, blocked, errs);
            const ids = await page.evaluate(() => window.__xcr.ids);
            check(`${tag} loading: spinner state while the original loads`, (await quote(page, ids.G4).getAttribute('data-reply-state')) === 'loading');
            await quote(page, ids.G4).screenshot({ path: `${OUT}/${tag}-07-loading.png` }); shots++;
            await page.close();
        }
        check(`${tag}: no page errors`, errs.length === 0, errs.slice(0, 3).join(' | '));
        const cipherline = blocked.filter(b => /cipherline/i.test(b));
        check(`${tag}: no request left the machine for a Cipherline host`, cipherline.length === 0, cipherline.slice(0, 3).join(', '));
        await ctx.close();
    }
}

// 7. End to end (dark, 1366): Reply in the read-only channel -> #general -> send; then Reply -> #general -> Esc.
{
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
    const posted = [];
    await ctx.route('**/*', (route) => {
        const req = route.request(); const url = new URL(req.url());
        if (url.protocol === 'data:' || url.protocol === 'blob:' || (url.hostname === '127.0.0.1' && url.port === '5362')) return route.continue();
        if (url.port === '9' && req.method() === 'POST' && /\/v1\/channels\/[^/]+\/messages$/.test(url.pathname)) {
            const body = JSON.parse(req.postData() ?? '{}'); posted.push({ path: url.pathname, body });
            return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: 'srv-1', created_at: new Date().toISOString(), sender_user_id: 'a0000000-0000-4000-8000-000000000001', reply_to_channel_id: body.reply_to_channel_id }) });
        }
        return route.abort();
    });
    const errs = [];
    const page = await open(ctx, 'theme=dark&scene=flow', [], errs);
    const ids = await page.evaluate(() => window.__xcr.ids);
    const row = page.locator(`#msg-${ids.M_ANN}`);
    await row.hover();
    const replyBtn = row.locator('button[aria-label="Reply"]');
    const offered = await replyBtn.waitFor({ state: 'visible', timeout: 4000 }).then(() => true, () => false);
    check('flow: Reply is offered in the read-only #announcements (another channel takes posts)', offered && await replyBtn.count() === 1);
    await replyBtn.click();
    await page.waitForTimeout(200);
    check('flow: the chip in #announcements says to open a channel you can post in', /Open a channel you can post in/.test(await page.locator('[data-testid="cross-reply-chip"]').textContent() ?? ''));
    await page.click('[data-channel="general"]');
    await page.waitForTimeout(400);
    const label = await page.locator('[data-testid="cross-reply-chip"]').getAttribute('aria-label');
    check('flow: in #general the chip reads "Replying to @mira in #announcements"', label === 'Replying to @mira in #announcements', label);
    await page.screenshot({ path: `${OUT}/flow-01-chip-followed.png` }); shots++;
    // Keyboard: Tab reaches the chip's controls.
    const tabbable = await page.evaluate(() => [...document.querySelectorAll('[data-testid="cross-reply-chip"] button')].every(b => b.tabIndex >= 0));
    check('flow: the chip\'s controls are keyboard-reachable buttons', tabbable);
    const composer = page.locator('[contenteditable="true"]').last();
    await composer.click();
    await page.keyboard.type('Same here, moving our raid to tomorrow.');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-testid="cross-reply-chip"]') === null, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(800);
    check('flow: one POST, to #general', posted.length === 1 && posted[0]?.path === `/v1/channels/${ids.GEN}/messages`, JSON.stringify(posted.map(p => p.path)));
    const body = posted[0]?.body ?? {};
    check('flow: POST declares reply_to_id + reply_to_channel_id (plaintext the server already derives)', body.reply_to_id === ids.M_ANN && body.reply_to_channel_id === ids.ANN, JSON.stringify({ r: body.reply_to_id, c: body.reply_to_channel_id }));
    const inner = (() => { try { return Buffer.from(body.ciphertext_b64 ?? '', 'base64').toString('utf8'); } catch { return ''; } })();
    check('flow: the encrypted content carries reply_to_id ...', inner.includes(ids.M_ANN), inner.slice(0, 120));
    check('flow: ... and NOT the source channel, the quoted text or its author', !inner.includes(ids.ANN) && !/maintenance/i.test(inner) && !/mira/.test(inner), inner.slice(0, 200));
    check('flow: the chip is gone after sending', await page.locator('[data-testid="cross-reply-chip"]').count() === 0);
    const own = await page.evaluate((m) => [...document.querySelectorAll('[data-testid="reply-quote"]')].map(e => e.getAttribute('data-reply-state') + '|' + e.textContent).find(t => /raid to tomorrow/.test(document.body.innerText) && /announcements/.test(t) && /maintenance/.test(t)), ids.M_ANN);
    check('flow: the sender\'s own copy quotes the original "in #announcements"', !!own, own);
    await page.screenshot({ path: `${OUT}/flow-02-sent.png` }); shots++;
    // Esc cancels and returns focus to the composer.
    await page.click('[data-channel="announcements"]');
    await page.waitForTimeout(300);
    await row.hover();
    await row.locator('button[aria-label="Reply"]').click();
    await page.click('[data-channel="general"]');
    await page.waitForTimeout(300);
    check('flow: picked again, the chip follows', await page.locator('[data-testid="cross-reply-chip"]').count() === 1);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    check('flow: Esc cancels the pending reply', await page.locator('[data-testid="cross-reply-chip"]').count() === 0 && (await page.evaluate(() => window.__xcr.state().pending)) === null);
    const focusInComposer = await page.evaluate(() => !!document.activeElement?.closest('[contenteditable="true"]') || document.activeElement?.getAttribute('contenteditable') === 'true');
    check('flow: focus is back in the composer', focusInComposer);
    check('flow: no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
    await ctx.close();
}

await browser.close();
console.log(`\n${passes} passed, ${failures} failed, ${shots} screenshots in ${OUT}`);
process.exit(failures ? 1 : 0);
