// §39 proximity on a REAL Web Audio graph in Chrome: the stage of miniapps/abilities/proximity/mix.ts, rendered offline.
//   node harness/ab-proximity-audio.mjs          (env: PW_CHROMIUM_EXE, PW_CORE)
// Checks level over time, ramp length, no steps (clicks) also when an update lands mid-ramp, and unity when it is put in.
// Measures what 25 panned people cost to render.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const esbuild = require(process.env.ESBUILD ?? '/home/antigravity/Cipherline/node_modules/esbuild');
const here = path.dirname(fileURLToPath(import.meta.url));
const code = (await esbuild.build({ entryPoints: [path.join(here, '../src/miniapps/abilities/proximity/mix.ts')], bundle: true, write: false, format: 'iife', globalName: 'mix' })).outputFiles[0].text;

let failures = 0;
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_EXE ?? '/usr/bin/google-chrome', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
await page.addScriptTag({ content: code });

const r = await page.evaluate(async () => {
    const RATE = 48000, SECONDS = 2;
    const ctx = new OfflineAudioContext(2, RATE * SECONDS, RATE);
    // A constant 1.0: the output IS the gain, so steps and ramp lengths read directly.
    const src = new ConstantSourceNode(ctx, { offset: 1 });
    const vol = new GainNode(ctx, { gain: 1 });
    const master = new GainNode(ctx);
    src.connect(vol); vol.connect(master); master.connect(ctx.destination);
    let stage;
    const at = (t, fn) => ctx.suspend(t).then(() => { fn(); return ctx.resume(); });
    at(0.25, () => { vol.disconnect(); stage = mix.buildStage(ctx, vol, master, { l: 1, r: 1 }); });
    at(0.50, () => mix.rampStage(stage, mix.sideGains({ v: 0.2, pan: 0 }), ctx.currentTime));
    at(1.00, () => mix.rampStage(stage, mix.sideGains({ v: 1, pan: -1 }), ctx.currentTime));
    // An update in the middle of that ramp.
    at(1.06, () => mix.rampStage(stage, mix.sideGains({ v: 0.5, pan: 1 }), ctx.currentTime));
    at(1.50, () => mix.rampStage(stage, mix.sideGains({ v: 0, pan: 0 }), ctx.currentTime));
    src.start();
    const out = await ctx.startRendering();
    const L = out.getChannelData(0), R = out.getChannelData(1);
    let maxStep = 0, peak = 0;
    for (let i = 1; i < L.length; i++) {
        maxStep = Math.max(maxStep, Math.abs(L[i] - L[i - 1]), Math.abs(R[i] - R[i - 1]));
        peak = Math.max(peak, L[i], R[i]);
    }
    const sample = (t) => [L[Math.round(t * RATE)], R[Math.round(t * RATE)]];
    const from = Math.round(0.5 * RATE);
    let start = -1, end = -1;
    for (let i = from; i < from + RATE / 2; i++) {
        if (start < 0 && L[i] < 0.999) start = i;
        if (end < 0 && L[i] <= 0.2005) { end = i; break; }
    }
    return { maxStep, peak, rampMs: ((end - start) / RATE) * 1000, before: sample(0.2), inserted: sample(0.3), low: sample(0.9), mid: sample(1.059), right: sample(1.4), silent: sample(1.9) };
});
const near = (a, b) => Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01;
const fmt = (a) => a.map((x) => x.toFixed(3)).join('/');
check('before the stage: the voice in both ears', near(r.before, [1, 1]), fmt(r.before));
check('the stage put in at 1/1 changes nothing', near(r.inserted, [1, 1]), fmt(r.inserted));
check('v 0.2 reached', near(r.low, [0.2, 0.2]), fmt(r.low));
check('ramp length about 120 ms', Math.abs(r.rampMs - 120) < 5, `${r.rampMs.toFixed(1)} ms`);
check('v 0.5 panned right: left silent, right at 0.5', near(r.right, [0, 0.5]), fmt(r.right));
check('v 0 is silence', near(r.silent, [0, 0]), fmt(r.silent));
check('never above the member\'s own volume', r.peak <= 1.0001, `peak ${r.peak.toFixed(4)}`);
// A 120 ms ramp over the whole range moves 1/5760 per sample; a click would be a step many times that.
check('no step anywhere (no click), also mid-ramp', r.maxStep < 0.002, `largest step ${r.maxStep.toFixed(5)}`);

// ── what 25 people cost ───────────────────────────────────────────────────────
const cost = await page.evaluate(async () => {
    const RATE = 48000, SECONDS = 30, N = 25;
    const run = async (mode) => {
        const ctx = new OfflineAudioContext(2, RATE * SECONDS, RATE);
        const master = new GainNode(ctx);
        master.connect(ctx.destination);
        const stages = [];
        for (let i = 0; i < N; i++) {
            const src = new OscillatorNode(ctx, { frequency: 150 + i * 17 });
            const vol = new GainNode(ctx, { gain: 1 / N });
            src.connect(vol);
            if (mode === 'plain') vol.connect(master);
            else stages.push(mix.buildStage(ctx, vol, master, { l: 1, r: 1 }));
            src.start();
        }
        if (mode === 'moving') {
            // Ten updates a second for everybody.
            for (let k = 1; k < SECONDS * 10; k++) void ctx.suspend(k / 10).then(() => {
                stages.forEach((s, i) => mix.rampStage(s, mix.sideGains({ v: 0.5 + 0.5 * Math.sin(k / 7 + i), pan: Math.sin(k / 11 + i) }), ctx.currentTime));
                return ctx.resume();
            });
        }
        const t = performance.now();
        await ctx.startRendering();
        return ((performance.now() - t) / (SECONDS * 1000)) * 100;
    };
    const live = new AudioContext();
    await live.resume();
    await new Promise((res) => setTimeout(res, 300));
    const latency = { base: live.baseLatency * 1000, output: live.outputLatency * 1000 };
    await live.close();
    return { plain: await run('plain'), stage: await run('stage'), moving: await run('moving'), latency };
});
console.log(`25 voices, % of one core to render: graph without proximity ${cost.plain.toFixed(2)}, with the two gains ${cost.stage.toFixed(2)}, moving 10 times a second ${cost.moving.toFixed(2)}`);
console.log(`AudioContext latency on this machine: base ${cost.latency.base.toFixed(1)} ms, output ${cost.latency.output.toFixed(1)} ms (a headless box; not a member's sound card)`);
check('25 moving people stay under 10 % of a core', cost.moving < 10);
await browser.close();
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
