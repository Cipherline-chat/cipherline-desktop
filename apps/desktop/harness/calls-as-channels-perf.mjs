// The channel list at 200 channels, 50 live calls and 1,000 people in calls (harness page, scene=big). Fails when talking, muting, joining,
// leaving or the running clock redraws the list (or a join more than its own room). Times are printed, not judged: they
// depend on what else this computer is doing.
// Against a production build, or the numbers are React's development mode:
//   CC_OUT=<dir> npx vite build --config harness/calls-as-channels.vite.config.ts && npx vite preview --outDir <dir> --port 5289 --config harness/calls-as-channels.vite.config.ts
//   CC_PORT=5289 node harness/calls-as-channels-perf.mjs
import { createRequire } from 'module';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? '/home/antigravity/cl-call-test/')('playwright-core');
const port = process.env.CC_PORT ?? 5288, b = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const p = await (await b.newContext({ viewport: { width: 1366, height: 768 } })).newPage();
const c = await p.context().newCDPSession(p); await c.send('Performance.enable');
const cpu = async () => { const m = Object.fromEntries((await c.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value])); return { task: m.TaskDuration * 1000, script: m.ScriptDuration * 1000, style: (m.RecalcStyleDuration + m.LayoutDuration) * 1000 }; };
await p.goto(`http://127.0.0.1:${port}/harness/calls-as-channels.html?theme=dark&scene=big`, { waitUntil: 'commit' }); await p.waitForFunction('window.__ready === true', null, { timeout: 90000 }); await p.waitForTimeout(2500);
const nodes = await p.evaluate(() => ({ list: document.querySelectorAll('#list *').length, rows: document.querySelectorAll('#list [data-channel-id]').length, people: document.querySelectorAll('#list [data-call-person]').length }));
console.log('in the page', JSON.stringify(nodes));
let failed = 0;
/** `events` of one kind over `secs`; a page that does nothing for the same time is subtracted. */
const run = async (name, act, { secs = 4, rooms = 0 } = {}) => {
  await p.evaluate(() => { window.__long = []; window.__po ??= new PerformanceObserver(l => window.__long.push(...l.getEntries().map(e => Math.round(e.duration)))).observe({ type: 'longtask' }) ?? true; });
  const r0 = await p.evaluate(() => ({ ...window.__drawn })), m0 = await cpu();
  const events = act ? await p.evaluate(act, secs) : (await p.waitForTimeout(secs * 1000), 0);
  const m1 = await cpu(), r1 = await p.evaluate(() => ({ ...window.__drawn })), long = await p.evaluate(() => window.__long);
  const list = r1.list - r0.list, per = k => ((m1[k] - m0[k]) / secs).toFixed(1), bad = list > 0 || r1.room - r0.room > rooms * events || r1.person - r0.person > rooms * events; if (bad) failed++;
  console.log(`${bad ? 'FAIL' : 'ok  '} ${name}: ${events} events in ${secs} s, drawn: list ${list}x, rooms ${r1.room - r0.room}x, people ${r1.person - r0.person}x; main thread ${per('task')} ms/s (script ${per('script')}, style+layout ${per('style')}), long tasks ${long.length ? long.join(', ') + ' ms' : 'none'}`);
};
const every = (ms, body) => `async (secs) => { let n = 0; const end = performance.now() + secs * 1000; while (performance.now() < end) { (${body})(n++); await new Promise(r => setTimeout(r, ${ms})); } return n; }`;
const go = (src) => eval(`(${src})`);
await run('nothing happens (clock ticks)', null);
await run('people talk, 50 changes a second', go(every(20, `(n) => window.__cac.speak(n % 3 ? 'p' + (n % 19) : 'me', n % 2 === 0)`)));
await run('people come and go, 5 a second, 50 rooms', go(every(200, `(n) => (n % 2 ? window.__cac.go : window.__cac.come)('r' + (n >> 1) % 50, 'x' + (n >> 1))`)), { rooms: 1 });
await run('scrolling', go(`async (secs) => { const sc = [...document.querySelectorAll('#list *')].find(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 50); let n = 0; const end = performance.now() + secs * 1000; while (performance.now() < end) { sc.scrollTop = (n++ * 60) % (sc.scrollHeight - sc.clientHeight); await new Promise(r => requestAnimationFrame(r)); } return n; }`));
await b.close(); process.exit(failed ? 1 : 0);
