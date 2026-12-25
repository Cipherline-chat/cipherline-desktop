// The joined channel list (calls and apps as rows + the drop-over-a-category fix): drags on the real component, pictures
// and what was actually written. Page: harness/calls-as-channels-main.tsx?apps=1.
//   CC_PORT=5288 npx vite --config harness/calls-as-channels.vite.config.ts      (another shell)
//   node harness/join-drags.mjs --out=<dir>
import { createRequire } from 'module';
import fs from 'fs';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? '/home/antigravity/cl-call-test/')('playwright-core');
const out = (process.argv.find(a => a.startsWith('--out=')) ?? '--out=/tmp/join-drags').slice(6), port = process.env.CC_PORT ?? 5288;
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
let fail = 0;
const open = async (w, h) => {
    const p = await (await b.newContext({ viewport: { width: w, height: h }, reducedMotion: 'reduce' })).newPage();
    p.on('pageerror', e => { console.log('PAGEERROR', e.message); fail++; });
    await p.goto(`http://127.0.0.1:${port}/harness/calls-as-channels.html?theme=dark&apps=1`, { waitUntil: 'commit' });
    await p.waitForFunction('window.__ready === true', null, { timeout: 90000 }); await p.waitForTimeout(900);
    return p;
};
const row = (id) => `#list [data-channel-id="${id}"]`;
for (const [w, h] of [[1000, 720], [1366, 768]]) {
    const size = `${w}x${h}`;
    let p = await open(w, h);
    await p.screenshot({ path: `${out}/${size}-0-list.png` });
    const ids = await p.evaluate(() => [...document.querySelectorAll('#list [data-channel-id]')].map(e => e.dataset.channelId));
    for (const id of ['aw', 'ab', 'porch', 'hangout']) if (!ids.includes(id)) { console.log(`FAIL ${size}: row ${id} missing`); fail++; }
    await p.close();
    // [name, what is dragged, the category header it is dropped on]
    for (const [name, id, header] of [['text', null, '[aria-label="Community, category"]'], ['call', 'porch', '[aria-label="Community, category"]'], ['app', 'aw', '[aria-label="Community, category"]']]) {
        p = await open(w, h);
        const dragged = id ?? await p.evaluate(() => [...document.querySelectorAll('#list [data-channel-id]')].filter(e => !['porch', 'aw'].includes(e.dataset.channelId) && e.compareDocumentPosition(document.querySelector('#list [aria-label="Community, category"]')) & 4).at(-1).dataset.channelId);
        const from = await p.locator(row(dragged)).first().boundingBox();
        const head = p.locator(header).first(); await head.scrollIntoViewIfNeeded();
        const to = await head.boundingBox();
        const start = await p.locator(row(dragged)).first().boundingBox() ?? from;
        await p.mouse.move(start.x + 60, start.y + 14); await p.mouse.down(); await p.mouse.move(start.x + 66, start.y + 30, { steps: 4 });
        // Lower half of the header: the old preview said "inside" and the drop landed above.
        const at = await head.boundingBox() ?? to;
        await p.mouse.move(at.x + 90, at.y + at.height * 0.75, { steps: 12 }); await p.waitForTimeout(350);
        await p.screenshot({ path: `${out}/${size}-${name}-1-drag.png` });
        await p.mouse.up(); await p.waitForTimeout(600);
        const sent = await p.evaluate(() => window.__cac.sent);
        const body = sent.map(s => { try { return JSON.parse(s.slice(s.indexOf(' ', s.indexOf(' ') + 1) + 1)); } catch { return null; } }).filter(Boolean);
        const into = body.flatMap(x => x.containers ?? []).find(c => (c.items ?? []).some(i => i.id === dragged))?.parent_category_id;
        console.log(`${into === 'community' ? 'PASS' : 'FAIL'} ${size}: ${name} (${dragged}) dropped on the Community header -> ${into ?? JSON.stringify(sent).slice(0, 200)}`);
        if (into !== 'community') fail++;
        await p.screenshot({ path: `${out}/${size}-${name}-2-dropped.png` });
        await p.close();
    }
    p = await open(w, h);
    for (const c of ['Games', 'Community']) await p.locator(`#list [aria-label="${c}, category"]`).first().click();
    await p.waitForTimeout(500);
    await p.screenshot({ path: `${out}/${size}-collapsed.png` });
    const kept = await p.evaluate(() => !!document.querySelector('#list [data-call-row="c2"], #list [data-channel-id="hangout"]'));
    console.log(`${kept ? 'PASS' : 'FAIL'} ${size}: my call stays in a folded category`); if (!kept) fail++;
    await p.close();
}
await b.close(); console.log(`${fail} failed`); process.exit(fail ? 1 : 0);
