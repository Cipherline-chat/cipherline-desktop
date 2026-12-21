/* eslint-disable -- bench harness, not shipped */
// In-page scenarios for the feed bench, so the SAME code runs headless here and in a Chrome on another machine:
//   await __feedBench.all()  ->  JSON report.   Single steps: openState, scrollUp, scrollDown, jump, readerHold.
// "jump" metric: each frame, the first fully visible row's SCREEN top is compared with the previous frame;
// the only legitimate change is the step this script itself scrolled. Anything else is the feed moving under the reader.
const raf = () => new Promise<number>(r => requestAnimationFrame(r));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const feed = () => (window as any).__feed.el() as HTMLElement;
const nodes = () => document.getElementsByTagName('*').length;
const rowsMounted = () => document.querySelectorAll('[id^="msg-"]').length;
const pct = (a: number[], p: number) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };

function firstVisibleRow(el: HTMLElement) {
    const fr = el.getBoundingClientRect();
    for (const row of Array.from(el.querySelectorAll<HTMLElement>('[id^="msg-"]'))) {
        const r = row.getBoundingClientRect();
        if (r.top >= fr.top + 2 && r.top < fr.bottom - 40) return { id: row.id, top: r.top - fr.top };
        if (r.top >= fr.bottom) break;
    }
    return null;
}
function rowTop(el: HTMLElement, id: string) {
    const row = el.querySelector<HTMLElement>('#' + CSS.escape(id));
    return row ? row.getBoundingClientRect().top - el.getBoundingClientRect().top : null;
}

/** Scroll `dir` (-1 up, +1 down) by `step` px per frame for `frames` frames (or until an end), sampling stability + frame cost. */
async function scrollRun(dir: -1 | 1, step: number, frames: number) {
    const el = feed();
    const dts: number[] = []; const devs: number[] = []; const rows: number[] = []; const nds: number[] = [];
    // Frames in which rows were ADDED (a history page mounted): their length is what the reader feels as a stutter.
    const mountDts: number[] = []; let lastRows = rowsMounted();
    const longTasks: number[] = [];
    const po = typeof PerformanceObserver !== 'undefined' ? new PerformanceObserver(l => { for (const e of l.getEntries()) longTasks.push(e.duration); }) : null;
    try { po?.observe({ type: 'longtask', buffered: false } as any); } catch { /* not supported */ }
    let prev = await raf(); let tracked = firstVisibleRow(el); let moved = 0;
    for (let f = 0; f < frames; f++) {
        // set scrollTop; read the clamped result so an end-stop is not counted as a move
        const before = el.scrollTop;
        el.scrollTop = before + dir * step;
        const applied = el.scrollTop - before;
        moved += applied;
        const t = await raf();
        dts.push(t - prev);
        const rNow = rowsMounted(); if (rNow > lastRows) mountDts.push(t - prev); lastRows = rNow;
        prev = t;
        if (tracked) {
            const now = rowTop(el, tracked.id);
            if (now !== null) devs.push(Math.abs((now - tracked.top) + applied));
        }
        tracked = firstVisibleRow(el);
        if (f % 10 === 0) { rows.push(rowsMounted()); nds.push(nodes()); }
        if (applied === 0 && f > 3) break;
    }
    await raf(); po?.disconnect();
    return {
        pageMounts: mountDts.length, pageMountMsP50: +pct(mountDts, .5).toFixed(1), pageMountMsMax: +Math.max(0, ...mountDts).toFixed(1),
        longTasks: longTasks.length, longTaskMsP50: +pct(longTasks, .5).toFixed(1), longTaskMsP90: +pct(longTasks, .9).toFixed(1), longTaskMsMax: +Math.max(0, ...longTasks).toFixed(1),
        frames: dts.length, movedPx: Math.round(moved),
        frameMsP50: +pct(dts, .5).toFixed(1), frameMsP95: +pct(dts, .95).toFixed(1), frameMsMax: +Math.max(...dts).toFixed(1),
        framesOver33ms: dts.filter(d => d > 33).length, framesOver100ms: dts.filter(d => d > 100).length,
        jumpMaxPx: +Math.max(0, ...devs).toFixed(1),
        // ~1 step off = the app's own scrollTop write landed over this script's (a one-frame stall of the driver, not a move of content); more than 1.5 steps = content moved under the reader
        stalls: devs.filter(d => d > 2 && d <= step * 1.5).length, realJumps: devs.filter(d => d > step * 1.5).length,
        rowsMax: Math.max(...rows), nodesMax: Math.max(...nds),
    };
}

/**
 * A reader, not a flick: scroll `burst` px (40 px a frame), stop for `pauseMs` (reading), repeat until `px`. Frame
 * cost is counted only while SCROLLING (what the reader feels), and long tasks are split into those that hit a
 * scroll burst and those that ran while the reader was still.
 */
async function readRun(px: number, burst: number, pauseMs: number) {
    const el = feed(); const step = 40;
    const dts: number[] = []; const devs: number[] = [];
    const tasks: Array<{ start: number; dur: number }> = [];
    const po = new PerformanceObserver(l => { for (const e of l.getEntries()) tasks.push({ start: e.startTime, dur: e.duration }); });
    try { po.observe({ type: 'longtask', buffered: false } as any); } catch { /* */ }
    const bursts: Array<[number, number]> = [];
    let moved = 0; let edgeHits = 0; const stillDevs: number[] = [];
    // Rows added / removed while the reader was scrolling (a page mount / a trim landing in a flick), with the frame each took.
    let lastRows = rowsMounted(); let burstMounts = 0; let burstTrims = 0; const burstMountMs: number[] = []; const burstTrimMs: number[] = [];
    while (Math.abs(moved) < px) {
        let prev = await raf(); const b0 = prev; let tracked = firstVisibleRow(el); let stop = false;
        for (let f = 0; f < Math.ceil(burst / step); f++) {
            const before = el.scrollTop; el.scrollTop = before - step; const applied = el.scrollTop - before; moved += applied;
            const t = await raf(); dts.push(t - prev); prev = t;
            if (tracked) { const now = rowTop(el, tracked.id); if (now !== null) devs.push(Math.abs((now - tracked.top) + applied)); }
            tracked = firstVisibleRow(el);
            if (el.scrollTop < 80) edgeHits++;
            const rn = rowsMounted(); if (rn > lastRows) { burstMounts++; burstMountMs.push(dts[dts.length - 1]); } else if (rn < lastRows) { burstTrims++; burstTrimMs.push(dts[dts.length - 1]); } lastRows = rn;
            if (applied === 0 && f > 3) { stop = true; break; }
        }
        bursts.push([b0, prev]);
        if (stop) break;
        // Still: the row being read must not move at all (a warm-up mounting rows above it, an image landing).
        const held = firstVisibleRow(el); const until = performance.now() + pauseMs;
        while (performance.now() < until) { await raf(); lastRows = rowsMounted(); if (held) { const n = rowTop(el, held.id); if (n !== null) stillDevs.push(Math.abs(n - held.top)); } }
    }
    await raf(); po.disconnect();
    const inBurst = tasks.filter(t => bursts.some(([a, b]) => t.start < b && t.start + t.dur > a));
    const still = tasks.filter(t => !inBurst.includes(t));
    return {
        bursts: bursts.length, movedPx: Math.round(moved), edgeHits,
        scrollFrameMsP95: +pct(dts, .95).toFixed(1), scrollFrameMsMax: +Math.max(...dts).toFixed(1),
        scrollFramesOver50ms: dts.filter(d => d > 50).length, scrollFramesOver100ms: dts.filter(d => d > 100).length,
        longTasksInScroll: inBurst.length, longTaskInScrollMsMax: +Math.max(0, ...inBurst.map(t => t.dur)).toFixed(1),
        longTasksWhileStill: still.length, longTaskWhileStillMsMax: +Math.max(0, ...still.map(t => t.dur)).toFixed(1),
        realJumps: devs.filter(d => d > step * 1.5).length, jumpMaxPx: +Math.max(0, ...devs).toFixed(1),
        burstMounts, burstMountFrameMsMax: +Math.max(0, ...burstMountMs).toFixed(1), burstTrims, burstTrimFrameMsMax: +Math.max(0, ...burstTrimMs).toFixed(1),
        stillShiftsOver2px: stillDevs.filter(d => d > 2).length, stillShiftMaxPx: +Math.max(0, ...stillDevs).toFixed(1),
        rowsMounted: rowsMounted(),
    };
}

/**
 * Row MOUNT cost: jump to the top of what is mounted so the feed mounts the next older page (and the idle warm-up
 * mounts another), `reps` times. Each animation frame in which rows were added is timed with the Long Animation
 * Frame API (script + style + layout + paint prep, i.e. what the reader waits for), split into script and
 * style/layout. Frames under 50 ms are not reported by LoAF, so those count as < 50.
 */
async function mountRun(reps: number) {
    const el = feed();
    const frames: Array<{ start: number; dur: number; script: number; layout: number; render: number }> = [];
    const po = new PerformanceObserver(l => { for (const e of l.getEntries() as any[]) {
        frames.push({ start: e.startTime, dur: e.duration, script: (e.scripts ?? []).reduce((a: number, s: any) => a + s.duration, 0),
            layout: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0, render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0 });
    } });
    try { po.observe({ type: 'long-animation-frame', buffered: false } as any); } catch { /* */ }
    const adds: Array<{ t: number; n: number }> = [];
    let last = rowsMounted();
    const mo = new MutationObserver(() => { const n = rowsMounted(); if (n > last) adds.push({ t: performance.now(), n: n - last }); last = n; });
    mo.observe(el, { childList: true, subtree: true });
    for (let i = 0; i < reps; i++) {
        el.scrollTop = 0;
        await sleep(1400);
    }
    await sleep(300); po.disconnect(); mo.disconnect();
    // A frame "mounted rows" when a row insertion was observed inside it (MutationObserver runs as a microtask in that task).
    const hit = frames.filter(f => adds.some(a => a.t >= f.start && a.t <= f.start + f.dur + 1));
    const durs = hit.map(f => f.dur);
    const mean = (a: number[]) => a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : 0;
    return {
        mounts: adds.length, rowsAdded: adds.reduce((a, b) => a + b.n, 0), mountFramesOver50: hit.length,
        mountFrameMsMean: mean(durs), mountFrameMsP50: +pct(durs, .5).toFixed(1), mountFrameMsMax: +Math.max(0, ...durs).toFixed(1),
        scriptMsMean: mean(hit.map(f => f.script)), renderMsMean: mean(hit.map(f => f.render)), layoutMsMean: mean(hit.map(f => f.layout)),
        rowsMounted: rowsMounted(),
    };
}

export const bench = {
    async openState() {
        await sleep(1500);
        const el = feed();
        return { rows: rowsMounted(), nodes: nodes(), scrollHeight: el.scrollHeight, atBottom: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) };
    },
    /** Read history from the bottom upward: `px` px total, 40 px per frame. */
    async scrollUp(px = 60000, step = 40) { await sleep(500); return scrollRun(-1, step, Math.ceil(px / step)); },
    async scrollDown(px = 60000, step = 40) { return scrollRun(1, step, Math.ceil(px / step)); },
    /** Read up like a person: 600 px flicks with 800 ms pauses (see readRun). */
    async readUp(px = 12000, burst = 600, pauseMs = 800) { await sleep(500); return readRun(px, burst, pauseMs); },
    /** Row mount cost: see mountRun. Reload between runs (it walks up the history). */
    async mountCost(reps = 14) { await sleep(500); return mountRun(reps); },
    /** Jump to the message at relative position `at` (0..1) of the history; time to centre, centring error, then 1.5 s of stillness. */
    async jump(at = 0.5) {
        const ids: string[] = (window as any).__feed.ids; const id = ids[Math.floor(ids.length * at)];
        const el = feed(); const t0 = performance.now();
        (window as any).__feed.jumpTo(id);
        let landed = -1;
        for (let i = 0; i < 120; i++) { await raf(); if (rowTop(el, 'msg-' + id) !== null) { landed = performance.now() - t0; break; } }
        await sleep(1200);
        const top = rowTop(el, 'msg-' + id);
        const centreErr = top === null ? null : Math.round(top + (document.getElementById('msg-' + id)!.offsetHeight / 2) - el.clientHeight / 2);
        const s1 = el.scrollTop; await sleep(1500); const drift = Math.round(el.scrollTop - s1);
        return { id, landedMs: Math.round(landed), centreErrPx: centreErr, driftAfterSettlePx: drift, rows: rowsMounted(), nodes: nodes() };
    },
    /** Sit at a spot far above the bottom and watch whether late images / new rows ever move the reader. */
    async readerHold(ms = 4000) {
        const el = feed(); const t = firstVisibleRow(el); if (!t) return { ok: false };
        const devs: number[] = []; const end = performance.now() + ms;
        while (performance.now() < end) { await raf(); const n = rowTop(el, t.id); if (n !== null) devs.push(Math.abs(n - t.top)); }
        return { maxDevPx: +Math.max(0, ...devs).toFixed(1) };
    },
    async all(upPx = 60000) {
        const out: any = { ua: navigator.userAgent.replace(/.*\((.*?)\).*Chrome\/([\d.]+).*/, '$1 Chrome $2'), cores: navigator.hardwareConcurrency, messages: (window as any).__feed.ids.length };
        out.open = await bench.openState();
        out.up = await bench.scrollUp(upPx);
        out.hold = await bench.readerHold(2500);
        out.down = await bench.scrollDown(upPx);
        out.jumpMid = await bench.jump(0.5);
        out.jumpFar = await bench.jump(0.05);
        out.heapMB = (performance as any).memory ? +((performance as any).memory.usedJSHeapSize / 1048576).toFixed(1) : null;
        return out;
    },
};
