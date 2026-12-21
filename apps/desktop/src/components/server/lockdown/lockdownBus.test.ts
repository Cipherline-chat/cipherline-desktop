import { describe, expect, it } from 'vitest';

import { noteOwnLockdownStart, startedHereRecently } from './lockdownBus';
describe('own lockdown start', () => {
    it('is remembered for a short while and forgotten on failure', () => {
        noteOwnLockdownStart('s1');
        expect(startedHereRecently('s1')).toBe(true);
        expect(startedHereRecently('s1', Date.now() + 60_000)).toBe(false);
        expect(startedHereRecently('s2')).toBe(false);
        noteOwnLockdownStart('s1', false);
        expect(startedHereRecently('s1')).toBe(false);
    });
});
