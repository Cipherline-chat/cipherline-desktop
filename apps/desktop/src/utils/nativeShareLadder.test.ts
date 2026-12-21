import { describe, expect, it } from 'vitest';
import { ladderLogFields, ladderNoticeText, parseLadderEvent } from './nativeShareLadder';

const report = {
    gpu: '10de:RTX', vendor: 'nvidia', order: ['nvenc', 'mf', 'chromium_hw', 'software'], rung: 'mf', restarts: 2,
    attempts: [
        { rung: 'nvenc', ok: false, why: 'stalled', detail: 'encoder_stalled', atMs: 9000 },
        { rung: 'mf', ok: true, why: null, detail: '', atMs: 9100 },
    ],
    faults: [],
};

describe('native share ladder events', () => {
    it('parses a host event and keeps the notice', () => {
        const e = parseLadderEvent({ event: 'ladder', report, notice: 'encoder_stopped' });
        expect(e.notice).toBe('encoder_stopped');
        expect(e.report?.rung).toBe('mf');
        expect(e.report?.attempts).toHaveLength(2);
    });
    it('turns a malformed event into an empty report, never a throw', () => {
        expect(parseLadderEvent({ event: 'ladder', report: 5 })).toEqual({ report: null, notice: null });
        const e = parseLadderEvent({ event: 'ladder', report: { attempts: 'x', order: 7 }, notice: 42 });
        expect(e.report?.attempts).toEqual([]);
        expect(e.report?.order).toEqual([]);
        expect(e.notice).toBeNull();
    });
    it('bounds long strings and long lists', () => {
        const e = parseLadderEvent({ report: { ...report, gpu: 'x'.repeat(500), attempts: Array(100).fill(report.attempts[0]) } });
        expect(e.report!.gpu.length).toBe(120);
        expect(e.report!.attempts.length).toBe(24);
    });
    it('says every fallback in words, and has a line for an unknown code', () => {
        const all = ['hardware_unavailable', 'encoder_stopped', 'software_tier', 'something_new', null].map(ladderNoticeText);
        expect(new Set(all).size).toBe(4); // the unknown code and null share the generic line
        for (const t of all) expect(t.length).toBeGreaterThan(30);
    });
    it('flattens the report for the call log', () => {
        const f = ladderLogFields(parseLadderEvent({ report, notice: 'encoder_stopped' }));
        expect(f).toMatchObject({ rung: 'mf', order: 'nvenc>mf>chromium_hw>software', restarts: 2, failed: 1, last_fail: 'nvenc:stalled', notice: 'encoder_stopped', injected: false });
    });
});
