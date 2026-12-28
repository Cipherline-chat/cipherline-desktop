import { describe, it, expect } from 'vitest';
import { channelChoices, channelChoiceLabel } from './commandModel';

const list = [
    { id: 't', name: 'general', type: 0 },
    { id: 'c', name: 'Calls', type: 2 },
    { id: 'k', name: 'Info', type: 4 },
];

describe('a command channel option', () => {
    it('limited to voice lists only Calls channels, sent as type 2', () => {
        const got = channelChoices({ channel_types: [2] }, list);
        expect(got.map((c) => c.id)).toEqual(['c']);
        expect(got[0].type).toBe(2);
        expect(channelChoiceLabel(got[0])).toBe('🔊 Calls');
    });
    it('with no limit lists every channel', () => {
        expect(channelChoices({}, list)).toHaveLength(3);
        expect(channelChoices({ channel_types: [] }, list)).toHaveLength(3);
    });
    it('limited to text lists only text channels', () => {
        expect(channelChoices({ channel_types: [0] }, list).map((c) => c.id)).toEqual(['t']);
    });
});
