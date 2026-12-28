import { describe, expect, it } from 'vitest';
import { PLUS_MORE_COMING, PLUS_PERKS } from '@cipherline/shared';
import { PLUS_MORE_COMING_MESSAGE, PLUS_PERK_MESSAGES } from './plusCopy';

describe('Ultra copy', () => {
    it('matches the shared list every other screen uses', () => {
        expect([...PLUS_PERK_MESSAGES]).toEqual([...PLUS_PERKS]);
        expect(PLUS_MORE_COMING_MESSAGE).toBe(PLUS_MORE_COMING);
    });
});
