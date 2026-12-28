// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseBlocked } from './serverBlocked';

describe('parseBlocked', () => {
    it('keeps only rows this build can show', () => {
        const ok = { kind: 'bot_paused', id: 'a', name: 'Dice', tab: 'apps' };
        expect(parseBlocked({ items: [ok, { ...ok, kind: 'something_new' }, { ...ok, tab: 'nowhere' }, { kind: 'bot_paused' }, null] })).toEqual([ok]);
    });
    it('reads anything else as nothing stopped', () => {
        for (const body of [null, undefined, [], {}, { items: 'x' }]) expect(parseBlocked(body)).toEqual([]);
    });
});
