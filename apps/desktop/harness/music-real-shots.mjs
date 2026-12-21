// Shots + layout check for the SHIPPED music cards (2026-12-12): harness/music-cards.html?concept=real.
// The services' players are stood in for by local pages served on their own origins (Playwright routes). They
// speak the same messages the real ones do (SoundCloud Widget API, Spotify playback_update), so "playing" is
// drawn by our own message handling. env: BASE, OUT, SIZES, DPR, BREAK
import { chromium, exe } from './reaction-center-measure.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5477';
const OUT = process.env.OUT ?? './music-real-shots';
mkdirSync(OUT, { recursive: true });
const SIZES = [['min', 1000, 720], ['laptop', 1366, 768], ['large', 1920, 1080]].filter(([l]) => !process.env.SIZES || process.env.SIZES.split(',').includes(l));
const DPR = Number(process.env.DPR ?? 1);
const scFake = (dur) => `<!doctype html><body style="margin:0;background:#f50"><script>
let pos=97000;
const tell=(m,v)=>parent.postMessage(JSON.stringify(v===undefined?{method:m}:{method:m,value:v}),'*');
addEventListener('message',e=>{let d;try{d=JSON.parse(e.data)}catch{return}
 if(d.method==='addEventListener'&&d.value==='playProgress'){tell('play');tell('playProgress',{currentPosition:pos})}
 if(d.method==='getDuration')tell('getDuration',${dur});
 if(d.method==='getCurrentSoundIndex')tell('getCurrentSoundIndex',0);
 if(d.method==='pause')tell('pause'); if(d.method==='play')tell('play');
 if(d.method==='seekTo'){pos=d.value;tell('playProgress',{currentPosition:pos})}});
setTimeout(()=>tell('ready'),50);
</script>`;
const SP_FAKE = `<!doctype html><body style="margin:0;height:80px;background:#282828;color:#fff;font:600 13px sans-serif;display:flex;align-items:center;gap:12px;padding:0 14px;box-sizing:border-box">
<div style="width:52px;height:52px;border-radius:6px;background:#1db954"></div><div style="flex:1">Spotify's own player bar (stand-in)<div style="height:4px;background:#555;border-radius:2px;margin-top:10px"><div style="width:33%;height:4px;background:#fff;border-radius:2px"></div></div></div>
<script>setTimeout(()=>parent.postMessage({type:'playback_update',payload:{isPaused:false,position:71000,duration:214000}},'*'),80)</script>`;
const YT_FAKE = `<!doctype html><body style="margin:0;background:#000;color:#fff;font:600 12px sans-serif;display:grid;place-items:center;height:100vh">YouTube player (stand-in)</body>`;
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const report = [];
for (const [label, w, h] of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: DPR });
    await ctx.route('https://w.soundcloud.com/**', (r) => r.fulfill({ contentType: 'text/html', body: scFake(r.request().url().includes('sets') ? 2890000 : 252000) }));
    await ctx.route('https://open.spotify.com/embed/**', (r) => r.fulfill({ contentType: 'text/html', body: SP_FAKE }));
    await ctx.route('https://www.youtube-nocookie.com/**', (r) => r.fulfill({ contentType: 'text/html', body: YT_FAKE }));
    const page = await ctx.newPage();
    const outside = [];
    page.on('request', (rq) => { const u = new URL(rq.url()); if (u.protocol.startsWith('http') && u.hostname !== '127.0.0.1') outside.push(u.hostname); });
    for (const layout of ['expanded', 'compact']) for (const theme of ['dark', 'light']) for (const state of ['rest', 'playing']) {
        outside.length = 0;
        await page.goto(`${BASE}/harness/music-cards.html?concept=real&layout=${layout}&theme=${theme}&state=${state}${process.env.BREAK ? '&break=1' : ''}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
        await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });
        await page.waitForTimeout(500);
        const beforePlay = [...outside];
        if (state === 'playing') {
            for (const b of await page.$$('.cl-mu-play')) await b.click();
            await page.waitForTimeout(1000);
        }
        const m = await page.evaluate(() => {
            const feed = document.querySelector('#feed').getBoundingClientRect();
            const probs = [];
            for (const card of document.querySelectorAll('.cl-se')) {
                const c = card.getBoundingClientRect();
                if (c.right > feed.right + 0.5 || c.left < feed.left - 0.5) probs.push(`card off feed ${Math.round(c.right)}>${Math.round(feed.right)}`);
                for (const e of card.querySelectorAll('*')) {
                    if (e.closest('.cl-se-amb') || e.closest('.cl-mu-engine')) continue;
                    const b = e.getBoundingClientRect();
                    if (b.width === 0 || b.height === 0) continue;
                    if (b.right > c.right + 0.5 || b.left < c.left - 0.5) probs.push(`${e.tagName}.${String(e.className).slice(0, 30)} out of card`);
                    if ((e.tagName === 'BUTTON' || e.tagName === 'A') && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible') probs.push(`${e.tagName}.${String(e.className).slice(0, 30)} clipped`);
                }
            }
            const cards = [...document.querySelectorAll('[data-embed="music"]')].map((c) => `${c.getAttribute('data-music-provider')}:${c.getAttribute('data-playing') ?? '-'}:${c.querySelector('.cl-mu-time')?.textContent ?? ''}`);
            const chat = document.querySelector('#chat').getBoundingClientRect();
            return { probs, cards, hScroll: document.documentElement.scrollWidth > innerWidth, chatW: Math.round(chat.width), h: document.querySelector('#feed').scrollHeight };
        });
        report.push({ label, layout, theme, state, chatW: m.chatW, problems: m.probs.length, sample: m.probs.slice(0, 4), hScroll: m.hScroll, cards: m.cards, requestsBeforePlay: beforePlay });
        await page.setViewportSize({ width: w, height: Math.max(h, Math.min(3200, m.h + 90)) });
        await page.waitForTimeout(200);
        const chat = await page.evaluate(() => document.querySelector('#chat').getBoundingClientRect().toJSON());
        await page.screenshot({ path: `${OUT}/${layout}-${state}-${theme}-${label}.png`, clip: { x: chat.x, y: chat.y, width: chat.width, height: chat.height } });
        await page.setViewportSize({ width: w, height: h });
    }
    await ctx.close();
}
await browser.close();
writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 1));
for (const r of report) console.log(`${r.label.padEnd(6)} chat=${r.chatW} ${r.layout.padEnd(8)} ${r.theme.padEnd(5)} ${r.state.padEnd(7)} problems=${r.problems} hScroll=${r.hScroll} preReq=${r.requestsBeforePlay.length} ${r.cards.join(' ')} ${r.sample.join(' | ')}`);
