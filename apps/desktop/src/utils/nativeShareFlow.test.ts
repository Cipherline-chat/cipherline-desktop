/**
 * Frame-level backpressure (owner 2026-12-15, "adapt, don't degrade"): the worker schedules stand-in ticks itself (never a burst), acks every
 * carried access unit to the host, resyncs on a host GAP marker, and the page's starvation watchdog never switches a LIVE share for a hitch.
 */
import { describe, it, expect } from 'vitest';
import { installNativeInjector, FLOW_TICKS_MAX, TICK_LOST_MS, TICK_MIN_GAP_MS } from './nativeShareWorker';
import { dummyPublishOptions, dummySimulcastPublishOptions, STANDIN_MAX_FPS } from './nativeShareDummy';
import { AccessUnitParser, NativeInjector, FLOW_INJECTOR_OPTIONS } from './nativeShareInject';
import { starveVerdict, flowWindowStarved, LIVE_ZERO_WINDOWS, ZERO_FLOW_WINDOWS, STARVE_WINDOWS } from './nativeSharePipeline';

const IDR = new Uint8Array([0, 0, 0, 1, 0x65, 9]);
const DELTA = new Uint8Array([0, 0, 0, 1, 0x41, 7]);
function wire(flags: number, payload: Uint8Array, doneUs: number) {
    const out = new Uint8Array(24 + payload.length); const dv = new DataView(out.buffer);
    dv.setUint32(0, payload.length, true); out[4] = flags; dv.setBigUint64(16, BigInt(doneUs), true); out.set(payload, 24); return out;
}
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

async function session() {
    const posted: { kind?: string; data?: Record<string, unknown> }[] = [];
    const tickAt: number[] = [];
    let encodeOut: ReadableStream | null = null;
    const s = {
        onmessage: ((ev: MessageEvent) => { const m = ev.data as { kind?: string; data?: { readableStream?: ReadableStream } }; if (m?.kind === 'encode') encodeOut = m.data!.readableStream!; }) as ((ev: MessageEvent) => unknown) | null,
        postMessage: (m: unknown) => { posted.push(m as never); if ((m as { kind?: string }).kind === 'cl:native-au') tickAt.push(performance.now()); },
    };
    installNativeInjector(s);
    const { port1, port2 } = new MessageChannel();
    const cmds: { cmd?: string; t?: number }[] = [];
    port2.onmessage = (e) => { cmds.push(e.data); };
    s.onmessage!({ data: { kind: 'cl:native-share', data: { trackId: 'd', port: port1, tick: true } } } as MessageEvent);
    s.onmessage!({ data: { kind: 'cl:native-flow', data: { trackId: 'd' } } } as MessageEvent);
    // The stand-in's encoded frames: the test writes dummy frames in, reads what the stage lets out.
    const ts = new TransformStream<{ data: ArrayBuffer; type?: string }, { data: ArrayBuffer; type?: string }>();
    s.onmessage!({ data: { kind: 'encode', data: { trackId: 'd', readableStream: ts.readable } } } as MessageEvent);
    const writer = ts.writable.getWriter();
    const reader = (encodeOut as unknown as ReadableStream<{ data: ArrayBuffer }>).getReader();
    const out: Uint8Array[] = [];
    void (async () => { for (;;) { const r = await reader.read(); if (r.done) return; out.push(new Uint8Array(r.value.data)); } })();
    const ticks = () => posted.filter((m) => m.kind === 'cl:native-au').length;
    const standInFrame = async (n = 1) => { for (let i = 0; i < n; i++) await writer.write({ data: new ArrayBuffer(4), type: 'delta' }); await wait(5); };
    return { s, posted, cmds, port2, out, ticks, tickAt, standInFrame, close: () => { port1.close(); port2.close(); } };
}

describe('frame-level backpressure (worker)', () => {
    it('asks for ONE stand-in frame at a time, however many AUs arrive at once (no burst)', async () => {
        expect(FLOW_TICKS_MAX).toBe(1);
        const x = await session();
        x.port2.postMessage(wire(1, IDR, 1).buffer);
        for (let i = 2; i <= 8; i++) x.port2.postMessage(wire(0, DELTA, i).buffer);
        await wait();
        expect(x.ticks()).toBe(1);
        await x.standInFrame(1);
        await wait(TICK_MIN_GAP_MS + 10);
        expect(x.ticks()).toBe(2);   // one pulled -> one more asked for
        x.close();
    });
    it('never asks for two stand-in frames closer than TICK_MIN_GAP_MS (Chromium drops the second)', async () => {
        const x = await session();
        x.port2.postMessage(wire(1, IDR, 1).buffer);
        for (let i = 2; i <= 12; i++) x.port2.postMessage(wire(0, DELTA, i).buffer);
        await wait(5);
        for (let i = 0; i < 10; i++) await x.standInFrame(1);   // pulled at once each time: the next ask must still wait out the gap
        await wait(TICK_MIN_GAP_MS * 3);
        expect(x.ticks()).toBeGreaterThanOrEqual(8);
        for (let i = 1; i < x.tickAt.length; i++) expect(x.tickAt[i] - x.tickAt[i - 1]).toBeGreaterThanOrEqual(TICK_MIN_GAP_MS - 1);
        x.close();
    });
    it('the stand-in is published with room for the catch-up ticks (maxFramerate >= 1000 / TICK_MIN_GAP_MS) for both layouts, single-layer included', () => {
        expect(STANDIN_MAX_FPS).toBeGreaterThanOrEqual(1000 / TICK_MIN_GAP_MS);
        const one = dummyPublishOptions(90, 20_000_000) as { screenShareEncoding?: { maxFramerate: number; maxBitrate: number } };
        // LiveKit reads ONLY screenShareEncoding for a ScreenShare source: without it a one-layer stand-in was held to 15 fps / 2.5 Mbps.
        expect(one.screenShareEncoding).toEqual(expect.objectContaining({ maxFramerate: STANDIN_MAX_FPS, maxBitrate: 20_000_000 }));
        expect(dummySimulcastPublishOptions(90, { maxBitrate: 20_000_000 }, { maxBitrate: 2_500_000, maxFramerate: 30 }).screenShareEncoding.maxFramerate).toBe(STANDIN_MAX_FPS);
    });
    it('acks every carried access unit with its done time, in order', async () => {
        const x = await session();
        x.port2.postMessage(wire(1, IDR, 11).buffer);
        x.port2.postMessage(wire(0, DELTA, 12).buffer);
        x.port2.postMessage(wire(0, DELTA, 13).buffer);
        await wait();
        await x.standInFrame(3);
        await wait();
        expect(x.cmds.filter((c) => c.cmd === 'ack').map((c) => c.t)).toEqual([11, 12, 13]);
        expect(x.out.length).toBe(3);
        x.close();
    });
    it('a lost stand-in frame (Chromium dropped it) is asked for again', async () => {
        const x = await session();
        x.port2.postMessage(wire(1, IDR, 1).buffer);
        await wait();
        expect(x.ticks()).toBe(1);
        await wait(TICK_LOST_MS + 40);   // nobody pulled
        expect(x.ticks()).toBeGreaterThanOrEqual(2);
        x.close();
    });
    it('a host GAP marker breaks the chain: the next delta is never carried, a key frame is asked for', async () => {
        const x = await session();
        x.port2.postMessage(wire(1, IDR, 1).buffer);
        await wait();
        await x.standInFrame(1);
        x.port2.postMessage(wire(8, new Uint8Array([0]), 2).buffer);   // the host dropped unit 2
        x.port2.postMessage(wire(0, DELTA, 3).buffer);
        await wait();
        await x.standInFrame(2);
        await wait();
        expect(x.out.length).toBe(1);                                   // only the IDR went out; the delta after the gap was discarded
        expect(x.cmds.some((c) => c.cmd === 'idr')).toBe(true);
        x.close();
    });
    it('the parser marks flag 8 as a gap, never as an access unit', () => {
        const [au] = new AccessUnitParser().push(wire(8, new Uint8Array([0]), 5));
        expect(au.gap).toBe(true);
        expect(au.key).toBe(false);
    });
    it('NEGATIVE CONTROL: without backpressure the old rules drop a unit that waited through a 600 ms hitch (chain broken)', () => {
        let t = 0; const idr: number[] = [];
        for (const [opts, expectCarried] of [[undefined, false], [FLOW_INJECTOR_OPTIONS, true]] as const) {
            const inj = new NativeInjector(() => idr.push(t), () => t, opts);
            inj.onAu({ key: true, captureUs: 0, doneUs: 1, data: IDR }); expect(inj.next().kind).toBe('replace');
            inj.onAu({ key: false, captureUs: 0, doneUs: 2, data: DELTA });
            t += 600;   // the renderer hitched
            expect(inj.next().kind === 'replace').toBe(expectCarried);
        }
    });
});

describe('live share: a hitch never switches it (page watchdog)', () => {
    it('a live share needs ~30 s of nothing; a starting one keeps the 8 s silent-start rule', () => {
        expect(starveVerdict(ZERO_FLOW_WINDOWS, ZERO_FLOW_WINDOWS, false)).toBe(true);
        expect(starveVerdict(ZERO_FLOW_WINDOWS, ZERO_FLOW_WINDOWS, true)).toBe(false);
        expect(starveVerdict(STARVE_WINDOWS + 5, 0, true)).toBe(false);          // a trickle never switches a live share
        expect(starveVerdict(LIVE_ZERO_WINDOWS, LIVE_ZERO_WINDOWS, true)).toBe(true);
    });
    it('with backpressure a window is starved when AUs came and none was carried', () => {
        expect(flowWindowStarved({ pulls: 0, aus: 6, secs: 2, senderActive: true })).toBe(true);
        expect(flowWindowStarved({ pulls: 1, aus: 6, secs: 2, senderActive: true })).toBe(false);
        expect(flowWindowStarved({ pulls: 0, aus: 6, secs: 2, senderActive: false })).toBe(false);
    });
});
