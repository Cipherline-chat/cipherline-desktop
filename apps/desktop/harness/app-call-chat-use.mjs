// Uses the chat window beside an app like a member does, and checks what must hold (same server as app-call-chat-shots.mjs):
//   the divider with the mouse and the keyboard, quick drags, a cancelled drag, a smaller window, a reload, the X, Escape, focus,
//   and that neither the videos nor the message box are ever mounted anew.
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
const { chromium } = createRequire(process.env.PLAYWRIGHT_CORE ?? join(homedir(), '.local/share/playwright-mcp/package.json'))('playwright-core');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5561';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
let failed = 0;
const is = (what, ok, more = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'BAD '} ${what} ${more}`); };
const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => is('no error on the page', false, e.message.slice(0, 200)));
const url = (q) => `${BASE}/harness/app-call-chat.html?theme=dark&${q}`;
const open = async (q) => { await page.goto(url(q), { timeout: 120000 }); await page.waitForFunction('window.__ready', null, { timeout: 120000 }); await page.waitForSelector('.mapp-panelchat [contenteditable=true], .mapp-panelchat textarea', { timeout: 60000 }); await page.waitForTimeout(1500); };
const at = () => page.evaluate(() => {
    const box = (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) }; };
    const sep = document.querySelector('.mapp-panelchat-divider');
    return { chat: box('.mapp-panelchat'), divider: box('.mapp-panelchat-divider'), zone: box('[data-call-scroll-zone]'), dock: box('.cl-calldock'), input: box('.mapp-panelchat [contenteditable=true], .mapp-panelchat textarea'), panel: box('#panel'),
        now: Number(sep?.getAttribute('aria-valuenow')), min: Number(sep?.getAttribute('aria-valuemin')), max: Number(sep?.getAttribute('aria-valuemax')), people: document.querySelector('[data-call-people]')?.getAttribute('data-call-people'),
        dragging: !!document.querySelector('[data-panel-chat-drag]'), focus: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName, videos: [...document.querySelectorAll('#panel video')].map((v) => Math.round(v.getBoundingClientRect().width)) };
});
const whole = (s) => s.zone.bottom <= s.chat.top + 1 && s.dock.bottom <= s.chat.top + 1 && s.dock.top >= s.panel.top && s.input.bottom <= s.chat.bottom && s.input.h > 10 && s.chat.bottom <= s.panel.bottom + 1;
const drag = async (dy, steps = 12) => { const d = (await at()).divider, x = d.left + d.w / 2, y = d.top + d.h / 2; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + dy, { steps }); await page.mouse.up(); await page.waitForTimeout(350); };

await open('app=board&chat=app&people=4&cams=2');
await page.evaluate(() => { window.__marks = [...document.querySelectorAll('#panel video')]; window.__box = document.querySelector('.mapp-panelchat [contenteditable=true], .mapp-panelchat textarea'); window.__attachedAt = window.__attached; });
await page.locator('.mapp-panelchat [contenteditable=true], .mapp-panelchat textarea').first().click();
await page.keyboard.type('half a thought');
const same = () => page.evaluate(() => ({ videos: window.__marks.every((v) => v.isConnected && v.srcObject), again: window.__attached - window.__attachedAt, box: window.__box.isConnected, text: (window.__box.value ?? window.__box.textContent).trim() }));
const start = await at();
is('starts at half', Math.abs(start.chat.h / start.panel.h - 0.5) < 0.03, `${start.chat.h} of ${start.panel.h}`);
await drag(-120);
let s = await at();
is('dragged up 120 px it is 120 px taller', Math.abs(s.chat.h - start.chat.h - 120) <= 2, `${start.chat.h} -> ${s.chat.h}`);
is('nothing lies under the chat', whole(s));
await drag(-2000); s = await at();
is('as tall as it goes: the call keeps its room', whole(s) && s.now === s.max, `call ${s.zone.h}px, value ${s.now} of ${s.min}..${s.max}`);
await drag(3000); s = await at();
is('as small as it goes: the message box is whole', whole(s) && s.now === s.min, `chat ${s.chat.h}px, value ${s.now}`);
for (let i = 0; i < 8; i++) await drag(i % 2 ? 260 : -260, 2);
s = await at();
is('quick drags to and fro', whole(s) && !s.dragging, `chat ${s.chat.h}px`);
// Dragging over the app's frame, off the panel and out of the window: the pointer is held.
{ const d = s.divider; await page.mouse.move(d.left + 40, d.top + 6); await page.mouse.down(); await page.mouse.move(300, 300, { steps: 6 }); await page.mouse.move(-50, 380, { steps: 3 }); const mid = await at(); await page.mouse.up(); await page.waitForTimeout(300); s = await at(); is('a drag over the app and out of the window goes on, and ends', mid.dragging && !s.dragging && whole(s), `chat ${s.chat.h}px`); }
await page.locator('.mapp-panelchat-divider').dblclick(); await page.waitForTimeout(300); s = await at();
is('double click: the usual height', Math.abs(s.chat.h - start.chat.h) <= 1, `${s.chat.h}`);
await page.locator('.mapp-panelchat-divider').focus();
await page.keyboard.press('ArrowUp'); await page.waitForTimeout(150); let k = await at();
is('arrow up: taller', k.chat.h > s.chat.h, `${s.chat.h} -> ${k.chat.h}`);
await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.waitForTimeout(150); let k2 = await at();
is('arrow down: smaller', k2.chat.h < k.chat.h, `${k.chat.h} -> ${k2.chat.h}`);
await page.keyboard.press('Home'); await page.waitForTimeout(200); k = await at(); await page.keyboard.press('End'); await page.waitForTimeout(200); k2 = await at();
is('Home and End: the two ends', whole(k) && whole(k2) && new Set([k.now, k2.now]).size === 2 && [k.now, k2.now].every((v) => v === k.min || v === k.max), `${k.now} ${k2.now}`);
// A tall chat, then a smaller window.
await drag(-2000);
for (const [w, h] of [[1000, 720], [1000, 560], [1366, 768]]) { await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(500); s = await at(); is(`tall chat in ${w}x${h}`, whole(s) && s.input.w > 60, `chat ${s.chat.h}, call ${s.zone.h}, message box ${s.input.w}px`); }
let m = await same();
is('the same videos and the same message box all the way, the text still in it', m.videos && m.again === 0 && m.box && m.text === 'half a thought', JSON.stringify(m));
// After a restart.
await drag(200); s = await at(); await page.waitForTimeout(900);
await page.reload(); await page.waitForFunction('window.__ready', null, { timeout: 120000 }); await page.waitForTimeout(2500); k = await at();
is('the height is there after a restart', Math.abs(k.chat.h - s.chat.h) <= 2, `${s.chat.h} -> ${k.chat.h}`);
// Tab: the call's controls, then the divider, then the chat.
const order = await page.evaluate(() => { const all = [...document.querySelectorAll('#panel button, #panel [tabindex="0"], #panel [contenteditable=true], #panel textarea')], i = (q) => all.findIndex((e) => e.matches(q)); return [i('.cl-calldock button'), i('.mapp-panelchat-divider'), i('.mapp-panelchat [contenteditable=true], .mapp-panelchat textarea')]; });
is('the keyboard goes call, divider, chat', order[0] >= 0 && order[0] < order[1] && order[1] < order[2], order.join(' '));
// The line of pictures: menu, names.
await open('app=board&chat=app&people=4&cams=2&share=0.7');
const dots = await page.locator('.cl-peopleline-person').evaluateAll((l) => l.map((e) => e.getAttribute('aria-label')));
is('who is not on camera is in the line, by name', dots.length === 2 && dots.some((d) => /muted/i.test(d)), dots.join(' | '));
await page.locator('.cl-peopleline-person').first().click(); await page.waitForTimeout(400);
is('a click opens the menu of the row', await page.locator('[role=menu]').getByText('Mute', { exact: true }).count() > 0);
await page.keyboard.press('Escape'); await page.waitForTimeout(300);
is('Escape closes the menu, not the chat', !!(await at()).chat);
await page.mouse.click(500, 20); await page.waitForTimeout(300);
// Closing.
await page.locator('.mapp-panelchat [contenteditable=true], .mapp-panelchat textarea').first().click();
await page.keyboard.press('Escape'); await page.waitForTimeout(500); s = await at();
is('Escape closes the chat; the app and the call stay', !s.chat && s.zone.h > 600 && s.videos.length === 2 && await page.locator('iframe').count() > 0, `focus: ${s.focus}`);
is('the keyboard is on the button that opens it again', /chat/i.test(s.focus ?? ''), s.focus);
await page.keyboard.press('Enter'); await page.waitForTimeout(700); is('which opens it', !!(await at()).chat);
await page.getByRole('button', { name: 'Close this chat' }).click(); await page.waitForTimeout(500); is('X closes it', !(await at()).chat);
await open('app=board&chat=general&people=4');
await page.locator('.mapp-panelchat [contenteditable=true], .mapp-panelchat textarea').first().click();
await page.keyboard.press('Escape'); await page.waitForTimeout(500); s = await at();
is('Escape closes a channel beside the app too', !s.chat, `focus: ${s.focus}`);
await browser.close();
console.log(failed ? `${failed} failed` : 'everything holds');
process.exit(failed ? 1 : 0);
