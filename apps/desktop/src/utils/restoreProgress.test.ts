import { describe, expect, it } from 'vitest';
import { restoreBar } from './restoreProgress';

describe('restoreBar', () => {
    it('follows download bytes, then records applied, for a Drive restore', () => {
        const half = restoreBar({ phase: 'download', transfer: { done: 50, total: 100 } as never }, 'drive');
        expect(half).toEqual({ pct: 28, measured: true });
        expect(restoreBar({ phase: 'apply', attachments: { done: 5, total: 10 } }, 'drive', half.pct)).toEqual({ pct: 83, measured: true });
        expect(restoreBar({ phase: 'done' }, 'drive', 83)).toEqual({ pct: 100, measured: true });
    });
    it('never goes backwards and marks unmeasured phases', () => {
        expect(restoreBar({ phase: 'decrypt' }, 'drive', 55)).toEqual({ pct: 55, measured: false });
        expect(restoreBar({ phase: 'apply' }, 'local', 0)).toEqual({ pct: 30, measured: false });
        expect(restoreBar({ phase: 'apply', attachments: { done: 0, total: 10 } }, 'local', 60).pct).toBe(60);
        expect(restoreBar(null, 'local', 12)).toEqual({ pct: 12, measured: false });
    });
});
