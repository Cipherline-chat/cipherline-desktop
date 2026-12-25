import { describe, expect, it } from 'vitest';
import { DM_NOTIFY_TYPES, cardNotifText } from './messageNotifText';

describe('what a direct message says in a notification', () => {
    it('an invite from an app notifies and counts as unread', () => {
        expect(DM_NOTIFY_TYPES.has('miniapp_card')).toBe(true);
        expect(DM_NOTIFY_TYPES.has('card')).toBe(true);
    });
    it('edits, deletes, reactions and call keys stay silent', () => {
        for (const t of ['edit', 'delete', 'reaction', 'call_key', 'call_end']) expect(DM_NOTIFY_TYPES.has(t)).toBe(false);
    });
    it('names the card in one line, never its payload', () => {
        const card = { type: 'miniapp_card', title: 'Chess with alicia', body: 'One seat\n is free', button: { label: 'Join', payload: '{"room":"secret"}' } };
        expect(cardNotifText(card)).toBe('Chess with alicia: One seat is free');
        expect(cardNotifText({ ...card, body: '' })).toBe('Chess with alicia');
        expect(cardNotifText({ ...card, body: 'x'.repeat(500) })!.length).toBe(200);
    });
    it('leaves other kinds and broken cards to their own words', () => {
        expect(cardNotifText({ type: 'text', text: 'hi' })).toBeNull();
        expect(cardNotifText({ type: 'miniapp_card', title: 7 })).toBeNull();
        expect(cardNotifText(null)).toBeNull();
    });
});
