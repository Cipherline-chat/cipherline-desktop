import { afterEach, describe, expect, it, vi } from 'vitest';
import { finishSayHi, isNewHere, sayHiDone, SAY_HI_DAYS } from './sayHi';
import { secureLocalStore } from './secureLocalStore';

const day = 86_400_000;

describe('say hi starters', () => {
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it('offers only to someone who joined recently', () => {
        const now = Date.parse('2026-12-25T12:00:00Z');
        expect(isNewHere('2026-12-25T11:00:00Z', now)).toBe(true);
        expect(isNewHere(now - (SAY_HI_DAYS * day - 1), now)).toBe(true);
        expect(isNewHere(now - SAY_HI_DAYS * day, now)).toBe(false);
        expect(isNewHere(undefined, now)).toBe(false);
        expect(isNewHere('not a date', now)).toBe(false);
    });

    it('stays away once finished, per account', () => {
        const store = new Map<string, string>();
        const plain = { getItem: vi.fn(() => null), setItem: vi.fn() };
        vi.stubGlobal('localStorage', plain);
        vi.spyOn(secureLocalStore, 'getItem').mockImplementation((k) => store.get(k) ?? null);
        vi.spyOn(secureLocalStore, 'setItem').mockImplementation((k, v) => { store.set(k, v); });
        expect(sayHiDone('a')).toBe(false);
        finishSayHi('a');
        expect(sayHiDone('a')).toBe(true);
        expect(sayHiDone('b')).toBe(false);
        expect(plain.setItem).not.toHaveBeenCalled(); // an account id never goes to disk unencrypted
    });

    it('offers nothing when storage cannot be read', () => {
        vi.spyOn(secureLocalStore, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        expect(sayHiDone('a')).toBe(true);
    });
});
