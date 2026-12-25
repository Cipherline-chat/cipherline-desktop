// Screenshots + an automated overflow check of the in-chat apps UI (P5) at the owner's window sizes, dark and light:
// 1000x720 (Electron minimum, channel list + member list open), 1366x768, 1920x1080, 1920x1080 at deviceScaleFactor 1.5.
//   npx vite --config harness/miniapps-ui.vite.config.ts      then      OUT=<dir> node harness/miniapps-ui-shots.mjs
// Checks per shot: no horizontal page scroll; nothing inside the channel list, the main pane or the member panel sticks
// out of its pane sideways; every dialog card and every header button is inside the window; the app frame sits inside
// its slot; the stub app finished its handshake (proves the real bridge ran). BROKEN=1 loads long names that refuse to
// wrap: the check MUST then fail (exit 1).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.7977.30/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5371/harness/miniapps-ui.html';
const OUT = process.env.OUT ?? '/tmp/miniapps-ui-shots';
const BROKEN = process.env.BROKEN === '1';
const SCENES = (process.env.SCENES ?? 'center,split,right,full,stopped,settings,install,member,gate,gate-minor,blocked,link,unrev-settings').split(',');
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
mkdirSync(OUT, { recursive: true });
const sizes = [
    { name: 'min-1000x720', width: 1000, height: 720, dpr: 1 },
    { name: 'laptop-1366x768', width: 1366, height: 768, dpr: 1 },
    { name: 'large-1920x1080', width: 1920, height: 1080, dpr: 1 },
    { name: 'hidpi-1920x1080@1.5', width: 1920, height: 1080, dpr: 1.5 },
];
let failures = 0;
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    for (const theme of THEMES) for (const scene of SCENES) for (const s of sizes) {
        const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: s.dpr });
        const page = await ctx.newPage();
        await page.goto(`${BASE}?scene=${scene}${theme === 'light' ? '&theme=light' : ''}${BROKEN ? '&broken=1' : ''}`, { waitUntil: 'load', timeout: 120000 });
        const framed = ['center', 'split', 'right', 'full'].includes(scene);
        if (framed) {
            await page.waitForSelector('iframe.mapp-frame', { timeout: 20000 });
            const f = page.frameLocator('iframe.mapp-frame');
            await f.locator('#log li', { hasText: 'ready' }).first().waitFor({ timeout: 20000 });
        }
        const waitFor = { gate: '.mapp-gate', 'gate-minor': '.mapp-gate', 'phone-nochat': '.mapp-elsewhere', 'phone-chat': '.mapp-elsewhere', 'phone-cards': '.mapp-room[data-room-state="live"]', 'phone-install': '.dlg-card', 'phone-settings': '.mapp-phone-pill', blocked: '.mapp-notice-ic', link: '.mapp-unrev-sheet', 'unrev-settings': '.mapp-unrev-card' }[scene];
        if (waitFor) await page.waitForSelector(waitFor, { timeout: 20000 });
        await page.waitForTimeout(600);
        const r = await page.evaluate(({ framed }) => {
            const vw = innerWidth, vh = innerHeight, problems = [];
            if (document.documentElement.scrollWidth > vw + 1) problems.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${vw})`);
            const name = (el) => `<${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 40)}">`;
            for (const pane of document.querySelectorAll('.hx-list, .hx-main, .hx-members')) {
                const pb = pane.getBoundingClientRect();
                let n = 0;
                for (const el of pane.querySelectorAll('*')) {
                    const b = el.getBoundingClientRect();
                    if (!b.width || !b.height) continue;
                    if (b.right > pb.right + 1.5 || b.left < pb.left - 1.5) { if (++n <= 2) problems.push(`${name(el)} sticks out of ${pane.className} (${Math.round(b.left)}..${Math.round(b.right)} vs ${Math.round(pb.left)}..${Math.round(pb.right)})`); }
                }
            }
            for (const el of document.querySelectorAll('.dlg-card, .mapp-head button, .mapp-full-exit')) {
                const b = el.getBoundingClientRect();
                if (!b.width) continue;
                if (b.left < -0.5 || b.top < -0.5 || b.right > vw + 0.5 || b.bottom > vh + 0.5) problems.push(`${name(el)} leaves the window`);
            }
            if (framed) {
                const pos = document.querySelector('.mapp-positioned');
                const slot = document.querySelector('.mapp-positioned--full') ? null : document.querySelector('[data-mapp-slot], .mapp-main-slot, .mapp-rp-slot');
                const p = pos?.getBoundingClientRect();
                if (!p || p.width < 100) problems.push('app frame not placed');
                if (p && slot) { const sb = slot.getBoundingClientRect(); if (Math.abs(p.left - sb.left) > 1.5 || Math.abs(p.top - sb.top) > 1.5 || Math.abs(p.width - sb.width) > 1.5) problems.push(`frame (${Math.round(p.left)},${Math.round(p.top)} ${Math.round(p.width)}w) is not on its slot (${Math.round(sb.left)},${Math.round(sb.top)} ${Math.round(sb.width)}w)`); }
            }
            return problems;
        }, { framed });
        const file = `${OUT}/${BROKEN ? 'BROKEN-' : ''}${scene}-${theme}-${s.name}.png`;
        await page.screenshot({ path: file });
        const ok = r.length === 0;
        if (!ok) failures++;
        console.log(`${ok ? 'ok  ' : 'FAIL'} ${scene} ${theme} ${s.name}${ok ? '' : `\n     - ${r.join('\n     - ')}`}`);
        await ctx.close();
    }
} finally { await browser.close(); }
console.log(failures ? `${failures} shot(s) FAILED` : 'all shots ok');
process.exit(failures ? 1 : 0);
