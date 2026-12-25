import { describe, expect, it } from 'vitest';
import { liveStateEvent } from '../sync/eventReader';

describe('a live event as the app gets it', () => {
    const e = { seq: 2, type: 'list.add', body: { sv: 1, text: 'x' }, author: 'b'.repeat(26), client_event_id: 'evt-2-000000' };
    it('keeps the rule stamps: a reducer that asks for one rejects the event without them', () => {
        const out = liveStateEvent({ ...e, rules: ['924a6882d9cbff7d3bd88db5'] });
        expect(out.rules).toEqual(['924a6882d9cbff7d3bd88db5']);
    });
    it('adds no rules key to an event that has none', () => {
        expect(liveStateEvent(e)).toEqual(e);
    });
});
