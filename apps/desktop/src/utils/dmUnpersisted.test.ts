import { describe, it, expect } from 'vitest';
import { createPersistFailureTracker, PERSIST_FAILURE_TOAST_AFTER, UNPERSISTED_DM_CAP } from './dmUnpersisted';

describe('unpersisted DM limits', () => {
    it('bounds the held plaintext', () => {
        expect(UNPERSISTED_DM_CAP).toBe(500);
    });

    it('warns once per streak of failures', () => {
        const t = createPersistFailureTracker();
        const warned = Array.from({ length: 10 }, () => t.failed());
        expect(warned.filter(Boolean)).toHaveLength(1);
        expect(warned.indexOf(true)).toBe(PERSIST_FAILURE_TOAST_AFTER - 1);
    });

    it('a success resets the streak', () => {
        const t = createPersistFailureTracker(2);
        expect(t.failed()).toBe(false);
        t.succeeded();
        expect(t.failed()).toBe(false);
        expect(t.failed()).toBe(true);
    });
});
