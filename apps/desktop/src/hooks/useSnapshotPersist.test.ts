import { describe, it, expect } from 'vitest';
import { isEmptySnapshot } from './useSnapshotPersist';

describe('isEmptySnapshot', () => {
    it('treats {}, [] and 0 as empty', () => {
        for (const v of [{}, [], 0]) expect(isEmptySnapshot(v)).toBe(true);
    });

    it('treats a cleared-but-keyed map and real values as non-empty', () => {
        for (const v of [{ a: 0 }, [1], 2]) expect(isEmptySnapshot(v)).toBe(false);
    });
});
