// Drags channels all over the real list with the pointer: every row must land exactly where the drop line was shown, with call
// channels stored between them that the list does not draw (they are in the right panel). One page, going on from the moved list. Page: harness/calls-as-channels-main.tsx (see -shots).
//   node harness/calls-as-channels-drops.mjs [--drops=60]
import { createRequire } from 'module';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? '/home/antigravity/cl-call-test/')('playwright-core');
const drops = Number((process.argv.find(a => a.startsWith('--drops=')) ?? '--drops=60').slice(8)), port = process.env.CC_PORT ?? 5288;
const b = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const p = await (await b.newContext({ viewport: { width: 1366, height: 2100 }, reducedMotion: 'reduce' })).newPage();
await p.goto(`http://127.0.0.1:${port}/harness/calls-as-channels.html?theme=dark`, { waitUntil: 'commit' }); await p.waitForFunction('window.__ready === true', null, { timeout: 60000 }); await p.waitForTimeout(500);
const rows = () => p.evaluate(() => [...document.querySelectorAll('#list [data-channel-id]')].map(e => { const r = e.getBoundingClientRect(); return { id: e.dataset.channelId, top: r.top, bottom: r.bottom }; }).filter(r => r.bottom > r.top).sort((x, z) => x.top - z.top));
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
let bad = 0, none = 0; const places = new Set();
for (let n = 0; n < drops; n++) {
  const before = await rows(), me = before[Math.floor(rnd() * before.length)], top = before[0].top, bottom = before.at(-1).bottom, y = top + (bottom - top) * rnd();
  await p.mouse.move(90 + 60, me.top + 16); await p.mouse.down(); await p.mouse.move(156, me.top + 26, { steps: 3 }); await p.mouse.move(160, y, { steps: 6 }); await p.waitForTimeout(120);
  const line = await p.evaluate(() => document.querySelector('[data-drop-indicator]')?.getBoundingClientRect().top ?? null), now = (await rows()).filter(r => r.id !== me.id);
  await p.mouse.up(); await p.waitForTimeout(160);
  if (line === null) { none++; continue; }
  const want = [now.filter(r => r.top < line - 6).pop()?.id, now.find(r => r.top >= line - 6)?.id], after = (await rows()).map(r => r.id), i = after.indexOf(me.id), got = [after[i - 1], after[i + 1]];
  places.add(want.join('>'));
  if (want.join() !== got.join()) { bad++; console.log(`BAD ${me.id} y=${Math.round(y)}: line between ${want.join(' and ')}, landed between ${got.join(' and ')}`); }
}
console.log(`${drops} drops, ${none} with no line (a header lit up, or nothing to change), ${places.size} different places, ${bad} landed somewhere else`);
await b.close(); process.exit(bad || places.size < drops / 4 ? 1 : 0);
