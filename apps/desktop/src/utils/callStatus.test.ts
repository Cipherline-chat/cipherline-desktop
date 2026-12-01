import { describe, it, expect } from 'vitest';
import { activeCallIds, formatCallClock, mergeCallStatuses, type CallStates } from './callStatus';

const T0 = '2026-01-01T00:00:00Z';
const now = Date.parse(T0) + 90_000;

describe('mergeCallStatuses', () => {
    it('adds new calls and ignores entries with no creation time', () => {
        const next = mergeCallStatuses({}, {
            a: { created_at: T0, active: true },
            b: { created_at: T0, ended_at: '2026-01-01T00:01:05Z', active: false },
            c: { active: true },
        }, now);
        expect(next).toEqual({ a: { duration: 90, active: true }, b: { duration: 65, active: false } });
    });

    it('returns the same object while a running call only grows longer', () => {
        const prev: CallStates = { a: { duration: 90, active: true } };
        expect(mergeCallStatuses(prev, { a: { created_at: T0, active: true } }, now + 3000)).toBe(prev);
    });

    it('takes the final duration when the call ends, then settles', () => {
        const prev: CallStates = { a: { duration: 90, active: true }, b: { duration: 5, active: false } };
        const ended = { a: { created_at: T0, ended_at: '2026-01-01T00:02:00Z', active: false } };
        const next = mergeCallStatuses(prev, ended, now);
        expect(next.a).toEqual({ duration: 120, active: false });
        expect(next.b).toBe(prev.b); // an untouched row keeps its identity (MemoRow dep)
        expect(mergeCallStatuses(next, ended, now)).toBe(next);
    });

    it('corrects the duration of an ended call', () => {
        const prev: CallStates = { a: { duration: 1, active: false } };
        const next = mergeCallStatuses(prev, { a: { created_at: T0, ended_at: '2026-01-01T00:00:07Z', active: false } }, now);
        expect(next.a.duration).toBe(7);
    });
});

describe('activeCallIds / formatCallClock', () => {
    it('lists only running calls', () => {
        expect(activeCallIds({ a: { duration: 1, active: true }, b: { duration: 1, active: false } })).toEqual(['a']);
    });
    it('formats below and above an hour', () => {
        expect(formatCallClock(0)).toBe('00:00');
        expect(formatCallClock(65)).toBe('01:05');
        expect(formatCallClock(3599)).toBe('59:59');
        expect(formatCallClock(3600)).toBe('1:00:00');
    });
});
