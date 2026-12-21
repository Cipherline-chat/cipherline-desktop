import { describe, it, expect } from 'vitest';
import { announcesNothing, notifyHintHeaders } from './notifyHint';

describe('x-notify: 0 sender hint', () => {
    it('marks content no banner ever shows', () => {
        for (const type of ['edit', 'delete', 'pin', 'channel_key', 'profile_update', 'near_offer', 'near_answer', 'near_msg']) {
            expect(announcesNothing({ type }), type).toBe(true);
        }
        expect(announcesNothing({ type: 'reaction', target_id: 'm', emoji: '👍', action: 'remove' })).toBe(true);
        expect(notifyHintHeaders({ type: 'edit' })).toEqual({ 'x-notify': '0' });
    });

    it('keeps the alert for anything that may announce, or is unknown', () => {
        expect(announcesNothing({ type: 'reaction', target_id: 'm', emoji: '👍', action: 'add' })).toBe(false);
        for (const type of ['text', 'attachment', 'server_invite', 'safety_number', 'klipy_gif', 'call_event', 'system', 'pro_gift', 'card', 'call_key', 'call_key_request', 'group_update', 'brand_new']) {
            expect(announcesNothing({ type }), type).toBe(false);
        }
        expect(announcesNothing(null)).toBe(false);
        expect(announcesNothing({})).toBe(false);
        expect(notifyHintHeaders({ type: 'text' })).toEqual({});
    });
});
