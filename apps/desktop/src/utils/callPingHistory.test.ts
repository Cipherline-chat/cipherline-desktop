import { describe, it, expect, beforeEach } from 'vitest';
import { pushPingSample, resetPingHistory, getPingHistory, summarizePing, pingScaleMax, pingGraphPaths, PING_HISTORY_MAX } from './callPingHistory';

beforeEach(() => resetPingHistory());

describe('call ping history (insights card)', () => {
    it('keeps the last PING_HISTORY_MAX samples, oldest first', () => {
        for (let i = 0; i < PING_HISTORY_MAX + 7; i++) pushPingSample({ t: i, pingMs: i, lossPercent: 0 });
        const h = getPingHistory();
        expect(h.length).toBe(PING_HISTORY_MAX);
        expect(h[0].t).toBe(7);
        expect(h[h.length - 1].t).toBe(PING_HISTORY_MAX + 6);
    });

    it('reset clears it (a new call starts a fresh graph)', () => {
        pushPingSample({ t: 1, pingMs: 20, lossPercent: 0 });
        resetPingHistory();
        expect(getPingHistory()).toEqual([]);
    });

    it('summary: average and last skip unmeasured samples; loss is the window mean', () => {
        const s = summarizePing([
            { t: 1, pingMs: 20, lossPercent: 0 },
            { t: 2, pingMs: 40, lossPercent: 3 },
            { t: 3, pingMs: null, lossPercent: null },
        ]);
        expect(s).toEqual({ avgMs: 30, lastMs: 40, maxMs: 40, lossPercent: 1.5 });
        expect(summarizePing([])).toEqual({ avgMs: null, lastMs: null, maxMs: null, lossPercent: null });
    });

    it('scale: 40 ms floor, then the next step above the highest sample', () => {
        expect(pingScaleMax(null)).toBe(40);
        expect(pingScaleMax(22)).toBe(40);
        expect(pingScaleMax(41)).toBe(80);
        expect(pingScaleMax(187)).toBe(200);
        expect(pingScaleMax(1700)).toBe(2000);
    });

    it('graph: a gap (no ping) splits the line; newest sample sits at the right edge', () => {
        const paths = pingGraphPaths([
            { t: 0, pingMs: 20, lossPercent: 0 }, { t: 3000, pingMs: 22, lossPercent: 0 },
            { t: 6000, pingMs: null, lossPercent: null },
            { t: 9000, pingMs: 25, lossPercent: 0 },
        ], 9000, 40, 300000);
        expect(paths.length).toBe(2);
        expect(paths[1].split(',')[0]).toBe('226.0');
    });
});
