// Month One: behaviour checks + stills at the owner's window sizes, in real Chromium.
//
//   npx vite --config harness/month-one.vite.config.ts      (serves :5631)
//   node harness/month-one-shots.mjs                        (env: OUT=<dir> BASE=... PW_CORE=... PW_CHROMIUM_EXE=...)
//
// Prints PASS/FAIL lines and exits non-zero on any FAIL.
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5631/harness/month-one.html';
const OUT = process.env.OUT ?? '/tmp/month-one-shots';
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let failures = 0;
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };

const launch = { args: ['--no-sandbox'] };
if (process.env.PW_CHROMIUM_EXE) launch.executablePath = process.env.PW_CHROMIUM_EXE;
const browser = await chromium.launch(launch);

async function open(query, { size = [1366, 768], dpr = 1, reduced = false } = {}) {
    const ctx = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: dpr, reducedMotion: reduced ? 'reduce' : 'no-preference', timezoneId: 'America/Chicago' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(120000);
    page.on('pageerror', (e) => { failures++; console.log('FAIL  pageerror ' + e.message); });
    await page.route(/api\.cipherline\.chat/, (r) => r.abort());
    await page.goto(`${BASE}?${query}`);
    await page.evaluate(() => document.fonts.ready);
    return { ctx, page };
}
const shot = async (page, name) => { const f = `${OUT}/${name}.png`; await page.screenshot({ path: f }); console.log('SHOT  ' + f); return f; };

/** Everything that must be on screen: the card, its buttons, the preview. Returns problems. */
async function layoutProblems(page) {
    return page.evaluate(() => {
        const out = [];
        const vw = innerWidth, vh = innerHeight;
        if (document.documentElement.scrollWidth > vw + 1) out.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${vw})`);
        const need = ['.mo1-card', '.mo1-title', '.mo1-preview', '.dlg-foot-actions button:last-child', '.dlg-foot-actions button:first-child'];
        for (const sel of need) {
            const el = document.querySelector(sel);
            if (!el) { out.push(`missing ${sel}`); continue; }
            const r = el.getBoundingClientRect();
            if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) out.push(`${sel} off screen (${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)})`);
        }
        // Text clipped sideways inside the card.
        for (const el of document.querySelectorAll('.mo1-hero *, .dlg-foot *')) {
            if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'hidden') out.push(`clipped text in ${el.className}`);
        }
        return out;
    });
}

try {
    // ── 0. the overflow check catches a deliberately broken layout ─────────────
    {
        const { ctx, page } = await open('scene=dialog&delay=0&now=2026-12-14T16:00:00Z', { size: [1000, 720] });
        await page.waitForSelector('.mo1-card');
        await page.addStyleTag({ content: '.mo1-stage{flex-basis:900px!important}.mo1-preview{width:900px!important}' });
        await page.waitForTimeout(300);
        const p = await layoutProblems(page);
        check('overflow check flags a deliberately too-wide preview', p.length > 0, p.join('; '));
        await ctx.close();
    }

    // ── 1. window sizes: settled frame, nothing off screen ─────────────────────
    const SIZES = [['min-1000x720', [1000, 720], 1], ['laptop-1366x768', [1366, 768], 1], ['large-1920x1080', [1920, 1080], 1], ['hidpi-1706x960@1.5', [1706, 960], 1.5]];
    for (const [name, size, dpr] of SIZES) {
        const { ctx, page } = await open('scene=dialog&delay=0&now=2026-12-14T16:00:00Z', { size, dpr });
        await page.waitForSelector('.mo1-card');
        await page.mouse.move(size[0] * 0.62, size[1] * 0.4, { steps: 8 });
        await page.waitForTimeout(2600);
        const p = await layoutProblems(page);
        check(`${name}: everything on screen, no sideways scroll`, p.length === 0, p.join('; '));
        await shot(page, `size-${name}`);
        await ctx.close();
    }

    // ── 2. the reveal, frame by frame (CSS seek) ───────────────────────────────
    {
        const { ctx, page } = await open('scene=dialog&delay=0&now=2026-12-14T16:00:00Z', { size: [1366, 768] });
        await page.waitForSelector('.mo1-card');
        for (const ms of [150, 500, 900, 1250, 1700]) {
            await page.evaluate((t) => window.__mo1.seek(t, '.mo1-card'), ms);
            await page.waitForTimeout(80);
            await shot(page, `reveal-${String(ms).padStart(4, '0')}ms`);
        }
        await ctx.close();
    }

    // ── 3. claim: one claim call, one PATCH, confetti, "It's yours!" ───────────
    {
        const { ctx, page } = await open('scene=dialog&delay=0&prev=bubbles&now=2026-12-14T16:00:00Z', { size: [1366, 768] });
        await page.waitForSelector('.mo1-card');
        await page.waitForTimeout(2200);
        await page.getByRole('button', { name: 'Claim it' }).click();
        await page.waitForSelector('.mo1-card.is-claimed');
        await page.waitForTimeout(260);
        await shot(page, 'claim-confetti');
        const st = await page.evaluate(() => ({ claims: window.__mo1.claimCalls, patches: window.__mo1.patchCalls, title: document.querySelector('.mo1-title')?.textContent }));
        check('claim: POST /auth/cosmetics/claim once', st.claims === 1, JSON.stringify(st));
        check('claim: wears it (PATCH profile_effect month-one)', st.patches.length === 1 && st.patches[0].profile_effect === 'month-one');
        check('claim: title says It’s yours!', st.title === 'It’s yours!');
        await page.waitForTimeout(2600);
        await shot(page, 'claimed-settled');
        await page.getByRole('button', { name: 'Keep my old effect' }).click();
        await page.waitForTimeout(400);
        const st2 = await page.evaluate(() => ({ patches: window.__mo1.patchCalls, open: !!document.querySelector('.mo1-card') }));
        check('Keep my old effect: PATCH back to bubbles and closes', st2.patches.length === 2 && st2.patches[1].profile_effect === 'bubbles' && !st2.open, JSON.stringify(st2));
        await ctx.close();
    }

    // ── 4. claim refused after the day (403) ───────────────────────────────────
    {
        const { ctx, page } = await open('scene=dialog&delay=0&fail=403&now=2026-12-14T20:00:00Z', { size: [1366, 768] });
        await page.waitForSelector('.mo1-card');
        await page.waitForTimeout(1900);
        await page.getByRole('button', { name: 'Claim it' }).click();
        await page.waitForSelector('.dlg-error');
        const t = await page.textContent('.dlg-error');
        check('403: says the birthday is over, no crash', /birthday is over/.test(t ?? ''), t ?? '');
        await shot(page, 'claim-403');
        await ctx.close();
    }

    // ── 5. reduced motion: settled at once, no curtain, no confetti ────────────
    {
        const { ctx, page } = await open('scene=dialog&delay=0&now=2026-12-14T16:00:00Z', { size: [1366, 768], reduced: true });
        await page.waitForSelector('.mo1-card');
        await page.waitForTimeout(300);
        const n = await page.evaluate(() => ({ curtain: !!document.querySelector('.mo1-curtain'), anims: document.getAnimations().filter(a => { const t = a.effect?.target; return t && t.closest?.('.mo1-card') && !t.classList.contains('mo1-card'); }).map(a => a.animationName ?? a.transitionProperty).length,
            names: document.getAnimations().filter(a => a.effect?.target?.closest?.('.mo1-card')).map(a => `${a.effect.target.className?.baseVal ?? a.effect.target.className}:${a.animationName ?? a.transitionProperty}`) }));
        check('reduced motion: no curtain, no animations inside the card (the kit’s own open fade aside)', !n.curtain && n.anims === 0, JSON.stringify(n));
        await shot(page, 'reduced-motion');
        await ctx.close();
    }

    // ── 6. the host: waits for another pop-up, then the land delay ──────────────
    {
        const { ctx, page } = await open('scene=host&other=3000&now=2026-12-14T16:00:00Z', { size: [1366, 768] });
        await page.waitForTimeout(2500);
        const mid = await page.evaluate(() => ({ mo1: !!document.querySelector('.mo1-card'), other: !!document.querySelector('.other-popup') }));
        check('host: never opens while another pop-up is up', !mid.mo1 && mid.other, JSON.stringify(mid));
        await page.waitForSelector('.mo1-card', { timeout: 15000 });
        const t = await page.evaluate(() => ({ opened: window.__mo1.openedAt, other: window.__mo1.otherClosedAt, me: window.__mo1.meCalls, spot: window.__mo1.spotlight(), others: document.querySelectorAll('[aria-modal="true"]').length }));
        check('host: opens only after the other one closed', t.other && t.opened > t.other, JSON.stringify(t));
        check('host: re-reads /auth/me before opening, holds the spotlight, alone on screen', t.me >= 1 && t.spot === 'month-one' && t.others === 1, JSON.stringify(t));
        await shot(page, 'host-opened');
        await page.getByRole('button', { name: 'Not now' }).click();
        await page.waitForTimeout(400);
        const after = await page.evaluate(() => ({ spot: window.__mo1.spotlight(), open: !!document.querySelector('.mo1-card') }));
        check('Not now: closes and gives the spotlight back', !after.open && after.spot === null, JSON.stringify(after));
        await page.waitForTimeout(6000);
        check('Not now: does not come back on this device', !(await page.$('.mo1-card')));
        await ctx.close();
    }
    // ── 7. the host: claimed on another device = never opens; not the day = never opens ──
    for (const [label, query] of [['claimed elsewhere', 'scene=host&claimed=1&now=2026-12-14T16:00:00Z'], ['the day before', 'scene=host&now=2026-12-13T16:00:00Z'], ['the day after', 'scene=host&now=2026-12-15T07:30:00Z']]) {
        const { ctx, page } = await open(query, { size: [1366, 768] });
        await page.waitForTimeout(8000);
        check(`host: ${label} = no dialog`, !(await page.$('.mo1-card')));
        await ctx.close();
    }
    // ── 8. a brand-new account waits longer ─────────────────────────────────────
    {
        const { ctx, page } = await open('scene=host&fresh=1&now=2026-12-14T16:00:00Z', { size: [1366, 768] });
        await page.waitForTimeout(9000);
        check('host: fresh account not offered in the first 9 s', !(await page.$('.mo1-card')));
        await page.waitForSelector('.mo1-card', { timeout: 15000 });
        check('host: fresh account offered after the onboarding delay', true);
        await ctx.close();
    }
} finally {
    await browser.close();
}
console.log(failures ? `\n${failures} FAILED` : '\nALL PASS');
process.exit(failures ? 1 : 0);
