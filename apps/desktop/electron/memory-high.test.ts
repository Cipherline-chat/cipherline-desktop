import { describe, it, expect } from 'vitest';
import { totalMemoryMb, shouldCaptureMemHigh, fitRow, writeMemHigh, takeMemHigh, MEM_HIGH_MB, MEM_HIGH_GAP_MS } from './memory-high';

const mem = (m: Array<[number, number | undefined]>) => m.map(([ws, p]) => ({ type: 'Tab', cpu: { percentCPUUsage: 0 }, memory: { workingSetSize: ws, privateBytes: p } }));

describe('memory-high capture', () => {
    it('uses private memory when present, else the working set (KB in, MB out)', () => {
        expect(totalMemoryMb(mem([[1024 * 100, 1024 * 50], [1024 * 100, 1024 * 50]]))).toBe(100);
        expect(totalMemoryMb(mem([[1024 * 100, undefined], [1024 * 100, undefined]]))).toBe(200);
    });
    it('captures at the threshold, then not again inside the gap', () => {
        expect(shouldCaptureMemHigh(MEM_HIGH_MB - 1, 1, 0)).toBe(false);
        expect(shouldCaptureMemHigh(MEM_HIGH_MB, 1, 0)).toBe(true);
        expect(shouldCaptureMemHigh(MEM_HIGH_MB, 1000 + MEM_HIGH_GAP_MS - 1, 1000)).toBe(false);
        expect(shouldCaptureMemHigh(MEM_HIGH_MB, 1000 + MEM_HIGH_GAP_MS, 1000)).toBe(true);
        expect(shouldCaptureMemHigh(NaN, 1, 0)).toBe(false);
    });
    it('fitRow drops trailing sections until the row passes, and never keeps a bad character', () => {
        const long = `browser 1.0% 100MB | tab 2.0% 900MB | gpu 1.0% 400MB | total 1400MB private 1300MB | ${'x'.repeat(300)}`;
        expect(fitRow(long)).toBe('browser 1.0% 100MB | tab 2.0% 900MB | gpu 1.0% 400MB | total 1400MB private 1300MB');
        expect(fitRow('has a "quote"')).toBe('');
    });
    it('round-trips once and deletes the file; a tampered file is dropped', () => {
        const files = new Map<string, string>();
        const fs = {
            writeFileSync: (p: string, d: string) => { files.set(p, d); },
            readFileSync: (p: string) => { const v = files.get(p); if (v === undefined) throw new Error('ENOENT'); return v; },
            unlinkSync: (p: string) => { files.delete(p); },
        };
        expect(writeMemHigh(fs, 'f', 'tab 1.0% 5000MB | total 5000MB private 4900MB', 130.4)).toBe(true);
        expect(takeMemHigh(fs, 'f')).toEqual({ row: 'tab 1.0% 5000MB | total 5000MB private 4900MB', upMin: 130 });
        expect(takeMemHigh(fs, 'f')).toBeNull();
        files.set('f', JSON.stringify({ v: 1, up_min: 1, row: 'C:\\Users\\someone\\x' }));
        expect(takeMemHigh(fs, 'f')).toBeNull();
        files.set('f', 'not json');
        expect(takeMemHigh(fs, 'f')).toBeNull();
    });
});
