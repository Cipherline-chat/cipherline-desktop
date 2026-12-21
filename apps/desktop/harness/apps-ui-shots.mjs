// Screenshots + layout checks of the bot UI (T8) at the owner's four window sizes, in both themes.
//   APPS_PORT=5471 npx vite --config harness/apps-ui.vite.config.ts   then   node harness/apps-ui-shots.mjs
// Also proves the overflow check works: the same check is run on ?broken=1 (a 900px embed) and MUST fail there.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? undefined;
const BASE = process.env.BASE ?? 'http://127.0.0.1:5471/harness/apps-ui.html';
const OUT = process.env.OUT ?? '/tmp/apps-ui-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1706, 960, 1.5]];
const themes = (process.env.THEMES ?? 'dark,light').split(',');
const scenes = (process.env.SCENES ?? 'chat,palette,form,modal,settings,install,profile,members,memberprofile,report,botdm,dm,dmblocked').split(',');
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failures++; };

/** Every visible element inside the content column, the window, dialogs and popovers stays inside its bounds. */
async function layout(page) {
    return page.evaluate(() => {
        const out = [];
        const vw = innerWidth, vh = innerHeight;
        const doc = document.scrollingElement;
        if (doc.scrollWidth > vw + 1) out.push(`page scrolls sideways (${doc.scrollWidth} > ${vw})`);
        const col = document.querySelector('[data-testid=chat]') ?? document.querySelector('[data-testid=settings]');
        if (col) {
            const c = col.getBoundingClientRect();
            const scroller = col.querySelector('[data-testid=scroll]') ?? col.querySelector('.app-dm-scroll') ?? col;
            if (scroller.scrollWidth > scroller.clientWidth + 1) out.push(`column scrolls sideways (${scroller.scrollWidth} > ${scroller.clientWidth})`);
            for (const el of col.querySelectorAll('.app-msg *, .app-tail *, .app-settings *, .app-card *, .app-dm *')) {
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height) continue;
                if (getComputedStyle(el).position === 'fixed') continue;
                // A blurred picture is scaled up 8% INSIDE its guard's overflow clip (explicit-blur.css); the guard itself is checked.
                if (el.closest('.cl-xb-content--blurred')) continue;
                if (r.right > c.right + 1 || r.left < c.left - 1) { out.push(`${el.className || el.tagName} sticks out of the column (${Math.round(r.left)}-${Math.round(r.right)} vs ${Math.round(c.left)}-${Math.round(c.right)})`); break; }
            }
        }
        // 9.5.f: the member list column (bot rows with BOT tag + status line) and the chat header (bot DM).
        for (const sel of ['[data-testid=members]', '[data-testid=chat-head]']) {
            const box = document.querySelector(sel);
            if (!box) continue;
            const c = box.getBoundingClientRect();
            if (box.scrollWidth > box.clientWidth + 1) out.push(`${sel} scrolls sideways (${box.scrollWidth} > ${box.clientWidth})`);
            for (const el of box.querySelectorAll('*')) {
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height || getComputedStyle(el).position === 'fixed' || el.closest('.app-profile-pop')) continue;
                if (r.right > c.right + 1 || r.left < c.left - 1) { out.push(`${el.className || el.tagName} sticks out of ${sel} (${Math.round(r.left)}-${Math.round(r.right)} vs ${Math.round(c.left)}-${Math.round(c.right)})`); break; }
            }
        }
        for (const el of document.querySelectorAll('.app-profile-pop')) {
            const r = el.getBoundingClientRect();
            if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) out.push(`profile card leaves the window (${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)})`);
            for (const k of el.querySelectorAll('*')) {
                const r2 = k.getBoundingClientRect();
                if (r2.width && (r2.right > r.right + 1 || r2.left < r.left - 1)) { out.push(`${k.className || k.tagName} sticks out of the profile card`); break; }
            }
        }
        // Item 11: inside the Command permissions dialog nothing may stick out of the card.
        const card = document.querySelector('.cperm-card');
        if (card) {
            const c = card.getBoundingClientRect();
            for (const el of card.querySelectorAll('*')) {
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height) continue;
                if (r.right > c.right + 1 || r.left < c.left - 1) { out.push(`${el.className || el.tagName} sticks out of the Command permissions dialog`); break; }
            }
            for (const el of card.querySelectorAll('.cperm-list, .cperm-pane, .cperm-pick-list')) {
                if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'auto') out.push(`${el.className} scrolls sideways`);
            }
        }
        for (const el of document.querySelectorAll('[role=dialog], [role=listbox], .app-palette, .app-cmdform, [role=menu], [data-reactors-tooltip]')) {
            const r = el.getBoundingClientRect();
            if (!r.width) continue;
            if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) out.push(`${el.getAttribute('role') ?? el.className} leaves the window (${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)})`);
            if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') out.push(`${el.getAttribute('role') ?? el.className} scrolls sideways`);
        }
        const list = document.querySelector('[data-testid=dmlist]');
        if (list) {
            const c = list.getBoundingClientRect();
            if (list.scrollWidth > list.clientWidth + 1) out.push(`DM list scrolls sideways (${list.scrollWidth} > ${list.clientWidth})`);
            for (const el of list.querySelectorAll('.app-dm-list *')) {
                const r = el.getBoundingClientRect();
                if (r.width && (r.right > c.right + 1 || r.left < c.left - 1)) { out.push(`${el.className || el.tagName} sticks out of the DM list`); break; }
            }
        }
        // Text that is cut off without wrapping (clipped, no ellipsis, inside our components).
        for (const el of document.querySelectorAll('.app-msg *, .app-tail *, .app-settings *, .app-palette *, .app-cmdform *, .app-dm *, .app-dm-list *, [role=dialog] *')) {
            const cs = getComputedStyle(el);
            if (el.children.length === 0 && el.scrollWidth > el.clientWidth + 1 && cs.overflowX === 'hidden' && cs.textOverflow !== 'ellipsis' && el.clientWidth > 0) { out.push(`text clipped in ${el.className || el.tagName}`); break; }
        }
        return out;
    });
}

async function open(page, scene, theme, extra = '') {
    const real = { form: 'palette', install: 'settings', pick: 'eph', pickch: 'eph', formpick: 'formsel', report: 'memberprofile' }[scene] ?? (scene.startsWith('cmdperms') ? 'cmdperms' : scene);
    await page.goto(`${BASE}?scene=${real}&theme=${theme}${extra}`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await sleep(600);
    if (scene === 'chat') await sleep(3200);
    if (scene === 'reactions') await sleep(800); // marker rows open, then the "who reacted" card is shown // let the 3 s "did not respond" timer of the waiting row pass? (it is deferred: stays "thinking")
    if (scene === 'palette' || scene === 'form') {
        await page.focus('[data-testid=composer]');
        await sleep(400);
    }
    if (scene === 'form') {
        await page.keyboard.type('ticket op');
        await sleep(200);
        await page.keyboard.press('Enter');
        await sleep(500);
    }
    // Contract 9.5.d: open a bot's member menu (multi, with search) / channel menu / a member menu inside a form.
    if (scene === 'eph') {
        await page.evaluate(() => { const s = document.querySelector('[data-testid=scroll]'); s.scrollTop = s.scrollHeight; });
        await sleep(150);
    }
    if (scene === 'pick' || scene === 'pickch') {
        await page.evaluate(() => { const s = document.querySelector('[data-testid=scroll]'); s.scrollTop = s.scrollHeight; });
        await sleep(150);
        const trig = page.locator('.app-ephemeral .app-pick-trigger').nth(scene === 'pick' ? 0 : 3);
        await trig.click();
        await sleep(300);
        if (scene === 'pick') { await page.keyboard.type('m'); await sleep(150); await page.keyboard.press('ArrowDown'); }
        await sleep(250);
    }
    if (scene === 'formpick') {
        await page.locator('[role=dialog] .app-pick-trigger').first().click();
        await sleep(400);
    }
    // Item 11: Server settings → Bots → Ticketbot → Command permissions; `-cmd` selects a command with its own rules,
    // `-pick` also opens the role/member picker.
    if (scene.startsWith('cmdperms')) {
        await page.getByRole('button', { name: 'Command permissions' }).first().click();
        await page.waitForSelector('.cperm-grid', { timeout: 10000 });
        await sleep(400);
        if (scene !== 'cmdperms') {
            await page.locator('[data-target]').filter({ hasText: '/purge-closed-tickets-older-than' }).click();
            await sleep(200);
        }
        if (scene === 'cmdperms-pick') {
            await page.getByRole('button', { name: 'Add a role or member' }).click();
            await page.keyboard.type('e');
            await sleep(300);
        }
    }
    if (scene === 'profile') {
        await sleep(2600);
        await page.locator('.app-who').first().click();
        await sleep(700);
    }
    // 9.5.f: the member list reads the server's bots; memberprofile opens the first bot's card; report opens the
    // "Report profile" dialog from it; botdm opens the card from the bot DM header.
    if (scene === 'members' || scene === 'memberprofile' || scene === 'report' || scene === 'botdm') {
        await page.waitForSelector(scene === 'botdm' ? '.app-bot-header' : '[data-member-bot]', { timeout: 15000 });
        await sleep(900);
    }
    if (scene === 'memberprofile' || scene === 'report') await page.waitForSelector('.app-profile-pop', { timeout: 10000 }).then(() => sleep(500));
    if (scene === 'report') {
        await page.getByRole('button', { name: 'Report profile' }).click();
        await page.waitForSelector('[role=dialog]', { timeout: 5000 });
        await sleep(400);
    }
    if (scene === 'install') {
        await page.getByRole('button', { name: 'Use an install link' }).click(); // the directory replaced the old "Add a bot" button
        await page.getByRole('textbox', { name: 'Install link' }).fill('https://cipherline.chat/oauth2/authorize?client_id=00000000-0000-4000-8000-000000000012&scope=bot');
        await page.getByRole('button', { name: 'Next' }).click();
        await sleep(600);
    }
}

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    // 1) The check must catch a deliberately broken layout.
    {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
        const page = await ctx.newPage();
            page.setDefaultNavigationTimeout(180000);
        await open(page, 'chat', 'dark', '&broken=1');
        const probs = await layout(page);
        check(probs.length > 0, `overflow check catches the deliberately broken 900px embed (${probs[0] ?? 'nothing found'})`);
        await page.screenshot({ path: `${OUT}/broken-proof-1000x720.png` });
        await open(page, 'members', 'dark', '&broken=status');
        const p9 = await layout(page);
        check(p9.length > 0, `overflow check catches a deliberately 900px bot status line in the member list (${p9[0] ?? 'nothing found'})`);
        await page.screenshot({ path: `${OUT}/broken-proof-status-1000x720.png` });
        await open(page, 'cmdperms-cmd', 'dark', '&broken=cperm');
        const p2 = await layout(page);
        check(p2.length > 0, `overflow check catches a deliberately too-wide Command permissions row (${p2[0] ?? 'nothing found'})`);
        await page.screenshot({ path: `${OUT}/broken-proof-cmdperms-1000x720.png` });
        await ctx.close();
    }
    // 1b) Command permissions behaviour: edit, save (optimistic "Saved"), keyboard, refused save keeps the edit.
    if (scenes.some((x) => x.startsWith('cmdperms'))) {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
        const page = await ctx.newPage();
        page.setDefaultNavigationTimeout(180000);
        await open(page, 'cmdperms', 'dark');
        // Keyboard: arrow down through the list selects the next command.
        await page.locator('[data-target].is-sel').focus();
        await page.keyboard.press('ArrowDown');
        check((await page.locator('.cperm-pane-title').innerText()).trim() === '/ticket', 'cmdperms: ArrowDown selects the next command');
        // Give /ticket its own rules, deny @everyone via the picker + Allow/Deny, save.
        await page.getByRole('switch', { name: 'Use the bot-wide defaults' }).click().catch(async () => { await page.locator('.cperm-sync').first().click(); });
        await page.getByRole('button', { name: 'Add a role or member' }).click();
        await page.keyboard.type('everyone');
        await page.keyboard.press('Enter');
        await page.keyboard.press('Escape');
        await page.getByRole('radio', { name: /Deny/ }).first().click();
        check(await page.getByText('You have unsaved changes.').count() === 1, 'cmdperms: edits mark the dialog unsaved');
        await page.getByRole('button', { name: 'Save changes' }).click();
        await page.waitForSelector('.cperm-saved', { timeout: 5000 }).catch(() => undefined);
        check(await page.locator('.cperm-saved').count() === 1, 'cmdperms: Save shows Saved');
        check((await page.locator('[data-target]').filter({ hasText: '/ticket' }).innerText()).includes('Custom'), 'cmdperms: /ticket is marked Custom after saving');
        await page.screenshot({ path: `${OUT}/cmdperms-saved-dark-1000x720.png` });
        // A refused save keeps the edit and says why.
        await open(page, 'cmdperms', 'dark', '&saveFail=1');
        await page.getByRole('switch', { name: 'All channels' }).click().catch(async () => { await page.locator('.cperm-sync').last().click(); });
        await page.getByRole('button', { name: 'Save changes' }).click();
        await page.waitForSelector('.dlg-error', { timeout: 5000 }).catch(() => undefined);
        const errText = await page.locator('.dlg-error').innerText().catch(() => '');
        check(/Slow down/.test(errText) && await page.getByText('You have unsaved changes.').count() === 1, `cmdperms: a refused save rolls back and keeps the edit (${errText})`);
        await page.screenshot({ path: `${OUT}/cmdperms-error-dark-1000x720.png` });
        // Closing with unsaved edits asks first.
        await page.getByRole('button', { name: 'Cancel' }).click();
        check(await page.getByText('Discard your changes?').count() === 1, 'cmdperms: closing with unsaved edits asks first');
        await ctx.close();
    }
    // 2) The real thing.
    for (const [name, w, h, dsf] of sizes) {
        for (const theme of themes) {
            const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
            const page = await ctx.newPage();
            page.setDefaultNavigationTimeout(180000);
            const errors = [];
            page.on('pageerror', e => errors.push(e.message));
            for (const scene of scenes) {
                await open(page, scene, theme);
                const probs = await layout(page);
                check(probs.length === 0, `${scene} ${theme} ${name}: nothing clipped or off-screen${probs.length ? ' -> ' + probs.join('; ') : ''}`);
                if (scene === 'chat') {
                    const m = await page.evaluate(() => ({
                        rows: document.querySelectorAll('[data-app-row]').length,
                        tags: document.querySelectorAll('.app-tag').length,
                        eph: !!document.querySelector('.app-ephemeral'),
                        failedRow: document.body.innerText.includes('could not be checked') || document.body.innerText.includes('not shown'),
                        chatW: Math.round(document.querySelector('[data-testid=chat]').getBoundingClientRect().width),
                    }));
                    check(m.rows >= 5 && m.tags >= 4, `${scene} ${theme} ${name}: bot rows drawn with BOT/WEBHOOK tags (rows ${m.rows}, tags ${m.tags}, chat ${m.chatW}px)`);
                    check(m.eph, `${scene} ${theme} ${name}: the private reply is shown`);
                }
                if (scene === 'reactions') {
                    // Bot reactions (contract 9.5.b): markers fold onto their targets and are never rows; chips wrap; BOT in the card.
                    const r = await page.evaluate(() => {
                        const poll = document.getElementById('msg-00000000-0000-4000-8000-000000000053');
                        const chips = poll ? [...poll.querySelectorAll('[data-app-reactions] button')].map((b) => b.textContent ?? '') : [];
                        const tip = document.querySelector('[data-reactors-tooltip]');
                        return {
                            rows: document.querySelectorAll('[data-app-row]').length,
                            chips,
                            note: !!poll?.textContent?.includes('Reactions here are shared with'),
                            reactBtn: !!poll?.querySelector('button[aria-label="Add reaction"]'),
                            tipBot: tip?.querySelector('[data-reactor-bot]')?.textContent ?? '',
                            memberBotChip: [...document.querySelectorAll('.cl-msg-row:not([data-app-row]) button')].some((b) => (b.textContent ?? '').includes('✅')),
                            saysApp: /\bapp\b/i.test(document.body.innerText),
                        };
                    });
                    check(r.rows === 2, `${scene} ${theme} ${name}: reaction marker rows are not drawn (rows ${r.rows})`);
                    check(r.chips.some((c) => c.includes('🎉')) && r.chips.some((c) => c.includes('👍') && c.includes('4')), `${scene} ${theme} ${name}: the bot's reactions show on its post like a member's (${r.chips.join(' ')})`);
                    check(r.memberBotChip, `${scene} ${theme} ${name}: the bot's reaction shows on a member's message`);
                    check(r.note && r.reactBtn, `${scene} ${theme} ${name}: "shared with" note and React button on the bot post`);
                    check(r.tipBot.includes('Ticketbot') && r.tipBot.includes('BOT'), `${scene} ${theme} ${name}: who-reacted card names the bot with the BOT tag (${r.tipBot})`);
                    check(!r.saysApp, `${scene} ${theme} ${name}: never says "app"`);
                }
                if (scene === 'chat') {
                    const pics = await page.evaluate(() => ({ app: document.querySelectorAll('[data-app-row] .app-who [data-app-avatar=picture]').length, hook: document.querySelectorAll('[data-app-row] .app-msg-gutter > img.wh-avatar-img').length, letters: document.querySelectorAll('[data-app-row] [data-app-avatar=letter]').length }));
                    check(pics.app >= 1 && pics.hook === 1 && pics.letters >= 1, `${scene} ${theme} ${name}: bot + webhook pictures decrypted, letter tile for a bot without one (bot ${pics.app}, webhook ${pics.hook}, letters ${pics.letters})`);
                }
                if (scene === 'palette') check(await page.locator('.app-palette [data-app-avatar=picture]').count() >= 1, `${scene} ${theme} ${name}: palette shows the bot picture`);
                if (scene === 'profile') {
                    const pr = await page.evaluate(() => ({ pop: !!document.querySelector('.app-profile-pop'), banner: !!document.querySelector('.app-profile-pop [data-app-banner=picture]'), icon: !!document.querySelector('.app-profile-pop [data-app-avatar=picture]') }));
                    check(pr.pop && pr.banner && pr.icon, `${scene} ${theme} ${name}: profile card open with banner + picture (${JSON.stringify(pr)})`);
                }
                if (scene === 'install') check(await page.locator('[role=dialog] [data-app-banner=picture]').count() === 1, `${scene} ${theme} ${name}: install review shows the banner`);
                // ── 9.5.f status line + bio ──
                if (scene === 'install') {
                    const st = await page.locator('[role=dialog] .app-bot-status').first().innerText().catch(() => '');
                    check(st === 'Listening to lo-fi beats', `${scene} ${theme} ${name}: install review shows the status line (${st})`);
                }
                if (scene === 'settings') {
                    const st = await page.evaluate(() => ({
                        lines: [...document.querySelectorAll('.app-settings .app-bot-status, [data-testid=settings] .app-bot-status')].map((e) => e.textContent),
                        bios: document.querySelectorAll('[data-testid=settings] [data-app-bio]').length,
                    }));
                    check(st.lines.includes('Watching the support queue') && st.bios >= 1, `${scene} ${theme} ${name}: Bots page shows status lines + bio (${JSON.stringify(st)})`);
                }
                if (scene === 'members') {
                    const m = await page.evaluate(() => {
                        const rows = [...document.querySelectorAll('[data-member-bot]')];
                        const st = rows.map((r) => r.querySelector('.app-bot-status'));
                        return {
                            rows: rows.length,
                            tags: rows.filter((r) => r.querySelector('.app-tag')).length,
                            lines: st.map((e) => e?.textContent ?? ''),
                            ellipsis: st.map((e) => e && getComputedStyle(e).textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth),
                            title: st[1]?.getAttribute('title') ?? '',
                            saysApp: /\bapps?\b/i.test(document.querySelector('[data-testid=members]')?.innerText ?? ''),
                        };
                    });
                    check(m.rows === 2 && m.tags === 2, `${scene} ${theme} ${name}: both bots in the member list with the BOT tag (${m.rows}, ${m.tags})`);
                    check(m.lines[0] === 'Watching the support queue', `${scene} ${theme} ${name}: status line with its prefix under the bot's name (${m.lines[0]})`);
                    check(m.ellipsis[1] === true && m.title.startsWith('Polls close'), `${scene} ${theme} ${name}: a long status ends in an ellipsis, full text in the tooltip`);
                    check(!m.saysApp, `${scene} ${theme} ${name}: no "app" wording in the member list`);
                }
                if (scene === 'memberprofile' || scene === 'botdm') {
                    if (scene === 'botdm') {
                        const h = await page.evaluate(() => ({ name: document.querySelector('.app-bot-header .app-card-name')?.textContent, tag: !!document.querySelector('.app-bot-header .app-tag'), st: document.querySelector('.app-bot-header .app-bot-status')?.textContent }));
                        check(h.name === 'Ticketbot' && h.tag && h.st === 'Watching the support queue', `${scene} ${theme} ${name}: bot DM header with name, BOT tag and status (${JSON.stringify(h)})`);
                        await page.locator('.app-bot-header').click();
                        await page.waitForSelector('.app-profile-pop', { timeout: 10000 });
                        await sleep(500);
                    }
                    const pr = await page.evaluate(() => {
                        const pop = document.querySelector('.app-profile-pop');
                        const bio = pop?.querySelector('[data-app-bio]');
                        return {
                            status: pop?.querySelector('.app-profile-status')?.textContent ?? '',
                            clamped: !!bio && bio.scrollHeight > bio.clientHeight + 1,
                            more: !!pop?.querySelector('.app-bio-more'),
                            report: !!pop?.querySelector('.app-profile-report'),
                        };
                    });
                    check(pr.status === 'Watching the support queue' && pr.clamped && pr.more && pr.report, `${scene} ${theme} ${name}: card shows status, clamped bio with Show more, Report profile (${JSON.stringify(pr)})`);
                    const p3 = await layout(page);
                    check(p3.length === 0, `${scene}-card ${theme} ${name}: nothing clipped or off-screen${p3.length ? ' -> ' + p3.join('; ') : ''}`);
                    await page.screenshot({ path: `${OUT}/${scene}-card-${theme}-${name}.png` });
                    // Keyboard: the toggle is a button; Enter opens the whole bio.
                    await page.locator('.app-profile-pop .app-bio-more').focus();
                    await page.keyboard.press('Enter');
                    await sleep(250);
                    const open = await page.evaluate(() => {
                        const bio = document.querySelector('.app-profile-pop [data-app-bio]');
                        return { full: !!bio && bio.scrollHeight <= bio.clientHeight + 1, label: document.querySelector('.app-profile-pop .app-bio-more')?.textContent, exp: document.querySelector('.app-profile-pop .app-bio-more')?.getAttribute('aria-expanded') };
                    });
                    check(open.full && open.label === 'Show less' && open.exp === 'true', `${scene} ${theme} ${name}: Enter on Show more opens the whole bio (${JSON.stringify(open)})`);
                    const p4 = await layout(page);
                    check(p4.length === 0, `${scene}-open ${theme} ${name}: expanded card stays inside the window${p4.length ? ' -> ' + p4.join('; ') : ''}`);
                    await page.screenshot({ path: `${OUT}/${scene}-card-open-${theme}-${name}.png` });
                }
                if (scene === 'report') {
                    const r = await page.evaluate(() => ({ title: document.querySelector('[role=dialog]')?.textContent ?? '' }));
                    check(r.title.includes('Report Ticketbot') && r.title.includes('Its status line'), `${scene} ${theme} ${name}: Report profile dialog open on "Its status line"`);
                }
                if (scene === 'dm' || scene === 'dmblocked') {
                    const d = await page.evaluate(() => ({
                        text: document.body.innerText,
                        tags: [...document.querySelectorAll('.app-tag')].map(e => e.textContent.trim()),
                        items: document.querySelectorAll('.app-dm-item').length,
                        composer: !!document.querySelector('.app-dm-input'),
                    }));
                    check(d.items === 2 && d.tags.length >= 2 && d.tags.every(x => /BOT/.test(x)) && !d.tags.some(x => /\bAPP\b/.test(x)), `${scene} ${theme} ${name}: Bots list has 2 rows, tags read BOT (${[...new Set(d.tags)].join(',')})`);
                    if (scene === 'dm') {
                        check(d.text.includes('Ticket #142') && d.text.includes('My voice keeps dropping') && d.composer, `${scene} ${theme} ${name}: bot + own messages opened, composer shown`);
                        check(/Try again/.test(d.text), `${scene} ${theme} ${name}: failed send offers Try again`);
                        check(!d.text.includes('DECRYPT_FAILED') , `${scene} ${theme} ${name}: unreadable message shows no raw error code`);
                    } else {
                        check(/You blocked Ticketbot/.test(d.text) && /Unblock/.test(d.text) && !d.composer, `${scene} ${theme} ${name}: blocked banner replaces the composer`);
                    }
                }
                if (scene === 'palette') check(await page.locator('.app-palette').count() === 1, `${scene} ${theme} ${name}: palette open`);
                if (scene === 'form') check(await page.locator('.app-cmdform').count() === 1, `${scene} ${theme} ${name}: command form open`);
                if (scene === 'eph') {
                    const e = await page.evaluate(() => ({
                        pickers: document.querySelectorAll('.app-ephemeral .app-pick-trigger:not([disabled])').length,
                        buttons: document.querySelectorAll('.app-ephemeral button.app-btn:not([disabled]), .app-ephemeral .app-row button:not([disabled]):not(.app-pick-trigger)').length,
                        saysApp: /\bapps?\b/i.test(document.querySelector('.app-ephemeral')?.innerText ?? ''),
                    }));
                    check(e.pickers === 4 && e.buttons >= 3, `${scene} ${theme} ${name}: private reply has 4 working menus + working buttons (${e.pickers}, ${e.buttons})`);
                    check(!e.saysApp, `${scene} ${theme} ${name}: no "app" wording`);
                }
                if (scene === 'pick' || scene === 'pickch' || scene === 'formpick') {
                    const n = await page.locator('.app-pick-menu [role=option]').count();
                    check(n > 0, `${scene} ${theme} ${name}: menu open with ${n} entries`);
                    if (scene === 'pick') {
                        const k = await page.evaluate(() => ({ q: document.querySelector('.app-pick-menu input')?.value, focusIn: !!document.activeElement?.closest('.app-pick-menu') }));
                        check(k.q === 'm' && k.focusIn, `${scene} ${theme} ${name}: typing goes to the search and arrows move inside the menu (${JSON.stringify(k)})`);
                    }
                }
                if (scene === 'formsel') check(await page.locator('[role=dialog] .app-pick-trigger').count() === 3, `${scene} ${theme} ${name}: form shows 3 member/role/channel menus`);
                if (scene.startsWith('cmdperms')) check(await page.locator('.cperm-grid').count() === 1, `${scene} ${theme} ${name}: Command permissions open`);
                if (scene === 'modal' || scene === 'install' || scene === 'formsel') check(await page.locator('[role=dialog]').count() >= 1, `${scene} ${theme} ${name}: dialog open`);
                await page.screenshot({ path: `${OUT}/${scene}-${theme}-${name}.png` });
                if (scene === 'chat') {
                    // Hover a bot post: Report + moderator Delete must show inside the column; the bot name opens the profile.
                    const row = page.locator('[data-app-row]:has(.app-msg-name--link)').first();
                    await row.scrollIntoViewIfNeeded();
                    await row.hover();
                    await sleep(250);
                    const hv = await page.evaluate(() => {
                        const bar = [...document.querySelectorAll('.app-msg-actions')].find((b) => getComputedStyle(b).opacity === '1');
                        const col = document.querySelector('[data-testid=chat]').getBoundingClientRect();
                        const r = bar?.getBoundingClientRect();
                        return { shown: !!bar, report: !!bar?.querySelector('[aria-label="Report message"]'), del: !!bar?.querySelector('.app-icon-btn--danger'),
                            inside: !!r && r.left >= col.left - 1 && r.right <= col.right + 1 && r.top >= 0 };
                    });
                    check(hv.shown && hv.report && hv.del && hv.inside, `${scene}-hover ${theme} ${name}: Report + Delete shown on hover, inside the column (${JSON.stringify(hv)})`);
                    await page.screenshot({ path: `${OUT}/${scene}-hover-${theme}-${name}.png` });
                    await page.evaluate(() => { window.__dmOpened = false; window.addEventListener('cipherline:open-app-dm', () => { window.__dmOpened = true; }, { once: true }); });
                    await row.locator('.app-icon-btn--danger').click();
                    await row.locator('.app-msg-name--link').click();
                    // The bot's name opens its DM when bot DMs are on, else its profile.
                    const clicked = await page.evaluate(() => ({ del: !!window.__deleted, answered: !!window.__profile || !!window.__dmOpened }));
                    check(clicked.del && clicked.answered, `${scene}-hover ${theme} ${name}: Delete and the bot name both answer a click`);
                    await page.mouse.move(0, 0);
                    await page.evaluate(() => { const s = document.querySelector('[data-testid=scroll]'); s.scrollTop = s.scrollHeight; });
                    await sleep(200);
                    const p2 = await layout(page);
                    check(p2.length === 0, `${scene}-bottom ${theme} ${name}: nothing clipped or off-screen${p2.length ? ' -> ' + p2.join('; ') : ''}`);
                    await page.screenshot({ path: `${OUT}/${scene}-bottom-${theme}-${name}.png` });
                }
            }
            check(errors.length === 0, `${theme} ${name}: no page errors${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
            await ctx.close();
        }
    }
} finally { await browser.close(); }
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
