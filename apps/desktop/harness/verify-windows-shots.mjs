// The Verification windows at the desktop's sizes: card inside the window, nothing sticking out, buttons always reachable.
//   OUT=<dir> BASE=http://127.0.0.1:5417/harness/verify-windows.html node harness/verify-windows-shots.mjs
import { mkdirSync } from 'node:fs';
import { launch } from '../../../packages/miniapps-builtin/verification/test/dev/pw.mjs';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5417/harness/verify-windows.html', OUT = process.env.OUT ?? '/tmp/verify-windows';
mkdirSync(OUT, { recursive: true });
const CHECK = () => {
    const out = [], card = document.querySelector('.mcard'); if (!card) return ['no window'];
    const c = card.getBoundingClientRect();
    if (c.left < 0 || c.top < 0 || c.right > innerWidth + .5 || c.bottom > innerHeight + .5) out.push(`window off the screen ${Math.round(c.top)}..${Math.round(c.bottom)}`);
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page scrolls sideways');
    for (const el of card.querySelectorAll('*')) { const r = el.getBoundingClientRect(); if (r.width && (r.right > c.right + 1 || r.left < c.left - 1)) out.push(`sticks out: ${String(el.className).slice(0, 40)}`); if (el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflowX !== 'visible') out.push(`cut off: ${String(el.className).slice(0, 40)}`); }
    for (const b of card.querySelectorAll('.dlg-foot button')) { const r = b.getBoundingClientRect(), top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); if (!b.contains(top)) out.push(`button not reachable: ${b.textContent}`); }
    return out;
};
const browser = await launch();
let n = 0, bad = 0;
const open = async (w, h, dsf, query) => { const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf }), p = await ctx.newPage(); await p.goto(`${BASE}?${query}`); await p.waitForFunction(() => window.__ready && document.querySelector('.mcard')); await p.waitForTimeout(600); return [ctx, p]; };
{ // the check has to notice a broken window before its word counts
    const [ctx, p] = await open(1000, 720, 1, 'd=apply'); await p.evaluate(() => { document.querySelector('.mcard').style.cssText += ';max-height:none;height:2000px;flex:none'; });
    const f = await p.evaluate(CHECK); if (!f.length) throw new Error('the check did not notice a broken window'); console.log('proven on a broken window:', f[0]); await ctx.close();
}
for (const d of ['apply', 'long', 'undo', 'answers']) for (const [theme, lang] of [['dark', 'en'], ['light', 'de']]) for (const [w, h, dsf] of [[1000, 720, 1], [1366, 768, 1], [1920, 1080, 1], [1707, 960, 1.5]]) {
    const [ctx, p] = await open(w, h, dsf, `d=${d}&theme=${theme}&lang=${lang}`);
    const f = await p.evaluate(CHECK); n++; if (f.length) { bad++; console.log(`${d} ${theme} ${w}x${h}:`, [...new Set(f)].join(' | ')); }
    await p.screenshot({ path: `${OUT}/${d}-${theme}-${w}x${h}.png` });
    if (w === 1000) { await p.keyboard.press('Escape'); await p.waitForFunction(() => '__said' in window); const s = JSON.stringify(await p.evaluate(() => window.__said)); if (!/false/.test(s)) { bad++; console.log(`${d}: Escape said ${s}`); } }
    await ctx.close();
}
await browser.close();
console.log(`${n} pictures, ${bad} with problems`); process.exitCode = bad ? 1 : 0;
