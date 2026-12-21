import { describe, it, expect } from 'vitest';
import { ShareCeilingGovernor, applyShareCeiling, HOLD_MS, STEP_MS, RTT_ONLY_HOLD_MS, RTT_ONLY_TICKS } from './shareCeilingGovernor';
import type { ShareNetSnapshot } from './shareNetStats';

/** A snapshot every second sending `kbps`, with the given rtt / loss. */
function feed(g: ShareCeilingGovernor, seconds: number, o: { kbps: number; rtt?: number; loss?: number; avail?: number }, st: { t: number; bytes: number }) {
    const out = [];
    for (let i = 0; i < seconds; i++) {
        st.t += 1000;
        st.bytes += (o.kbps * 1000) / 8;
        const snap: ShareNetSnapshot = { at: st.t, layerSet: 'f', bytesSent: st.bytes, framesEncoded: st.t / 10, totalEncodeTime: st.t / 1000, rttMs: o.rtt ?? 20, lossPct: o.loss ?? 0, ...(o.avail ? { availBps: o.avail * 1000 } : {}) };
        const d = g.observe(snap, st.t);
        if (d) out.push(d);
    }
    return out;
}

describe('ShareCeilingGovernor', () => {
    it('a clean link is never touched', () => {
        const g = new ShareCeilingGovernor(24_600), st = { t: 0, bytes: 0 };
        expect(feed(g, 120, { kbps: 14_000 }, st)).toEqual([]);
        expect(g.currentCeilingKbps()).toBe(24_600);
    });
    it('two congested seconds in a row bring the ceiling to 85 % of what was sent', () => {
        const g = new ShareCeilingGovernor(24_600), st = { t: 0, bytes: 0 };
        feed(g, 20, { kbps: 12_000 }, st);
        const d = feed(g, 2, { kbps: 14_000, rtt: 110, loss: 1.4 }, st);
        expect(d).toHaveLength(1);
        expect(d[0].reason).toBe('congested');
        expect(d[0].kbps).toBeGreaterThan(10_000);
        expect(d[0].kbps).toBeLessThan(12_500);
    });
    it('a sawtooth (one lossy second every ~6 s, never two in a row) brings the ceiling down on the second lossy second', () => {
        const g = new ShareCeilingGovernor(24_600), st = { t: 0, bytes: 0 };
        feed(g, 20, { kbps: 12_000 }, st);
        const out = [];
        for (let c = 0; c < 2; c++) { out.push(...feed(g, 1, { kbps: 14_000, loss: 3 }, st)); out.push(...feed(g, 5, { kbps: 12_000 }, st)); }
        out.push(...feed(g, 1, { kbps: 14_000, loss: 3 }, st));
        expect(out).toHaveLength(1);
        expect(out[0].reason).toBe('congested');
    });
    it('NEGATIVE CONTROL: two lossy seconds more than the window apart do nothing', () => {
        const g = new ShareCeilingGovernor(24_600), st = { t: 0, bytes: 0 };
        feed(g, 20, { kbps: 12_000 }, st);
        expect(feed(g, 1, { kbps: 12_000, loss: 3 }, st)).toEqual([]);
        expect(feed(g, 20, { kbps: 12_000 }, st)).toEqual([]);
        expect(feed(g, 1, { kbps: 12_000, loss: 3 }, st)).toEqual([]);
    });
    it('one bad second alone does nothing', () => {
        const g = new ShareCeilingGovernor(24_600), st = { t: 0, bytes: 0 };
        feed(g, 20, { kbps: 12_000 }, st);
        expect(feed(g, 1, { kbps: 12_000, loss: 3 }, st)).toEqual([]);
        expect(feed(g, 5, { kbps: 12_000 }, st)).toEqual([]);
    });
    it('does not raise during the hold, then creeps up in small steps while the encoder uses the ceiling', () => {
        const g = new ShareCeilingGovernor(24_600), st = { t: 0, bytes: 0 };
        feed(g, 20, { kbps: 12_000 }, st);
        const down = feed(g, 2, { kbps: 14_000, rtt: 110, loss: 1.4 }, st)[0];
        const during = feed(g, HOLD_MS / 1000 - 2, { kbps: down.kbps }, st);
        expect(during).toEqual([]);
        const later = feed(g, STEP_MS / 1000 * 3, { kbps: down.kbps }, st);
        expect(later.length).toBeGreaterThanOrEqual(1);
        expect(later[0].reason).toBe('raise');
        expect(later[0].kbps / down.kbps).toBeLessThan(1.2);
    });
    it('never raises while the encoder is not using the ceiling (a still screen)', () => {
        const g = new ShareCeilingGovernor(24_600), st = { t: 0, bytes: 0 };
        feed(g, 20, { kbps: 12_000 }, st);
        feed(g, 2, { kbps: 14_000, rtt: 110, loss: 1.4 }, st);
        expect(feed(g, 120, { kbps: 800 }, st)).toEqual([]);
    });
    it('never goes under the floor, never over the cap', () => {
        const g = new ShareCeilingGovernor(24_600), st = { t: 0, bytes: 0 };
        feed(g, 10, { kbps: 12_000 }, st);
        for (let i = 0; i < 12; i++) feed(g, 2, { kbps: 5_000, rtt: 200, loss: 5 }, st);
        expect(g.currentCeilingKbps()).toBeGreaterThanOrEqual(6_150);
        for (let i = 0; i < 400; i++) feed(g, 1, { kbps: g.currentCeilingKbps() }, st);
        expect(g.currentCeilingKbps()).toBeLessThanOrEqual(24_600);
    });
    it('a counter reset (republish) is skipped, not read as congestion', () => {
        const g = new ShareCeilingGovernor(24_600), st = { t: 0, bytes: 0 };
        feed(g, 20, { kbps: 12_000 }, st);
        st.bytes = 0;
        expect(feed(g, 3, { kbps: 12_000 }, st)).toEqual([]);
    });
});

describe('recovery tuning (report 9bc6fea8)', () => {
    it('an RTT spike while the share sends little (game load) is ignored', () => {
        const g = new ShareCeilingGovernor(23_000), st = { t: 0, bytes: 0 };
        feed(g, 20, { kbps: 12_000 }, st);
        expect(feed(g, 3, { kbps: 3_500, rtt: 154 }, st)).toEqual([]);
        expect(g.currentCeilingKbps()).toBe(23_000);
    });
    it('an RTT-only streak shorter than RTT_ONLY_TICKS does nothing; loss still acts in two', () => {
        const g = new ShareCeilingGovernor(23_000), st = { t: 0, bytes: 0 };
        feed(g, 20, { kbps: 12_000 }, st);
        expect(feed(g, RTT_ONLY_TICKS - 1, { kbps: 12_000, rtt: 154 }, st)).toEqual([]);
        feed(g, 3, { kbps: 12_000 }, st);
        expect(feed(g, 2, { kbps: 12_000, loss: 2 }, st)).toHaveLength(1);
    });
    it('backs off from the best clean rate, not from a depressed last-3-seconds average', () => {
        const g = new ShareCeilingGovernor(23_000), st = { t: 0, bytes: 0 };
        feed(g, 30, { kbps: 12_000 }, st);
        const d = feed(g, RTT_ONLY_TICKS, { kbps: 11_000, rtt: 154 }, st);
        expect(d).toHaveLength(1);
        expect(d[0].kbps).toBeGreaterThan(9_800);
    });
    it('after an RTT-only event it holds 10 s then jumps to 80 % of the transport estimate', () => {
        const g = new ShareCeilingGovernor(23_000), st = { t: 0, bytes: 0 };
        feed(g, 30, { kbps: 10_000, avail: 15_000 }, st);
        const down = feed(g, RTT_ONLY_TICKS, { kbps: 10_000, rtt: 154, avail: 15_000 }, st)[0];
        expect(down).toBeTruthy();
        const up = feed(g, RTT_ONLY_HOLD_MS / 1000 + 10, { kbps: down.kbps, avail: 15_000 }, st);
        expect(up[0].reason).toBe('raise');
        expect(up[0].kbps).toBe(12_000);
    });
    it('after a loss event it keeps the long hold and creeps (no jump to the estimate)', () => {
        const g = new ShareCeilingGovernor(23_000), st = { t: 0, bytes: 0 };
        feed(g, 20, { kbps: 12_000, avail: 20_000 }, st);
        const down = feed(g, 2, { kbps: 12_000, loss: 2, avail: 20_000 }, st)[0];
        expect(feed(g, HOLD_MS / 1000 - 2, { kbps: down.kbps, avail: 20_000 }, st)).toEqual([]);
        const up = feed(g, 12, { kbps: down.kbps, avail: 20_000 }, st);
        expect(up[0].kbps).toBeLessThan(down.kbps * 1.2);
    });
});

describe('applyShareCeiling', () => {
    it('puts the rest of the total on the top layer and leaves the lighter copy alone', async () => {
        const encs = [{ rid: 'q', active: true, scaleResolutionDownBy: 2, maxBitrate: 2_200_000 }, { rid: 'f', active: true, scaleResolutionDownBy: 1, maxBitrate: 22_400_000 }];
        let set: unknown;
        const sender = { getParameters: () => ({ encodings: encs }), setParameters: async (p: unknown) => { set = p; } };
        expect(await applyShareCeiling(sender, 12_000)).toBe(true);
        expect(encs[1].maxBitrate).toBe(9_800_000);
        expect(encs[0].maxBitrate).toBe(2_200_000);
        expect(set).toBeTruthy();
    });
    it('a low total caps the lighter copy at 20 % and gives it back as the total rises', async () => {
        const encs = [{ rid: 'q', active: true, scaleResolutionDownBy: 2, maxBitrate: 2_200_000 }, { rid: 'f', active: true, scaleResolutionDownBy: 1, maxBitrate: 20_800_000 }];
        const sender = { getParameters: () => ({ encodings: encs }), setParameters: async () => {} };
        expect(await applyShareCeiling(sender, 5_750)).toBe(true);
        expect(encs[0].maxBitrate).toBe(1_150_000);
        expect(encs[1].maxBitrate).toBe(4_600_000);
        expect(await applyShareCeiling(sender, 23_000)).toBe(true);
        expect(encs[0].maxBitrate).toBe(2_200_000);
        expect(encs[1].maxBitrate).toBe(20_800_000);
    });
    it('a setParameters that throws is swallowed', async () => {
        const sender = { getParameters: () => ({ encodings: [{ active: true, maxBitrate: 20_000_000 }] }), setParameters: async () => { throw new Error('x'); } };
        expect(await applyShareCeiling(sender, 10_000)).toBe(false);
    });
});
