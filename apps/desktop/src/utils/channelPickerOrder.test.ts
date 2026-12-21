import { describe, expect, it } from 'vitest';
import { inServerOrder } from './channelPickerOrder';

describe('inServerOrder', () => {
    it('follows the channel list: loose channels, then categories by position, channels by position', () => {
        const cats = [{ category_id: 'staff', position: 4000 }, { category_id: 'start', position: 1000 }, { category_id: 'chat', position: 2000 }];
        const chans = [
            { channel_id: 'welcome', parent_category_id: 'start', position: 1000 }, { channel_id: 'mod-log', parent_category_id: 'staff', position: 2000 },
            { channel_id: 'rules', parent_category_id: 'start', position: 2000 }, { channel_id: 'general', parent_category_id: 'chat', position: 1000 },
            { channel_id: 'loose', parent_category_id: null, position: 5 }, { channel_id: 'mod-chat', parent_category_id: 'staff', position: 1000 },
        ];
        expect(inServerOrder(chans, cats).map(c => c.channel_id)).toEqual(['loose', 'welcome', 'rules', 'general', 'mod-chat', 'mod-log']);
    });
    it('without categories it still sorts by position, keeping ties stable', () => {
        expect(inServerOrder([{ channel_id: 'b', position: 2 }, { channel_id: 'a', position: 1 }, { channel_id: 'c', position: 2 }], null).map(c => c.channel_id)).toEqual(['a', 'b', 'c']);
    });
});
