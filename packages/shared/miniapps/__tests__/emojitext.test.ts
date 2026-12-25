import { describe, expect, it } from 'vitest';
import { clipEmojiText, hasServerEmoji, plainEmojiText, splitEmojiText, validate, BRIDGE_METHODS, validateParams } from '../index';

const id = '0a1b2c3d-0000-4000-8000-000000000001';
const blob = `<:blob:${id}>`;

describe('server emojis in app text', () => {
    it('splits text and tokens, in order', () => {
        expect(splitEmojiText(`${blob} Octopus ${blob}`)).toEqual([
            { name: 'blob', id, token: blob }, { text: ' Octopus ' }, { name: 'blob', id, token: blob },
        ]);
        expect(splitEmojiText('<:blob:nope> x')).toEqual([{ text: '<:blob:nope> x' }]);
    });
    it('writes :name: where no picture fits', () => {
        expect(plainEmojiText(`${blob} Octopus`)).toBe(':blob: Octopus');
        expect(hasServerEmoji(blob)).toBe(true);
        expect(hasServerEmoji(':blob:')).toBe(false);
    });
    it('never cuts a token or a character in half', () => {
        expect(clipEmojiText(`ab${blob}cd`, 10)).toBe('ab');
        expect(clipEmojiText(`ab${blob}cd`, 2 + blob.length + 1)).toBe(`ab${blob}c`);
        expect(clipEmojiText('a🐙', 2)).toBe('a');
    });
    it('a card may carry a token in a title of up to 200 characters', () => {
        const card = { title: `${blob} ${'n'.repeat(100)}`, body: '', button: { label: 'Open', payload: {} } };
        expect(() => validateParams('chat.postCard', card)).not.toThrow();
    });
});

describe('the limits on text an app hands to the host', () => {
    const blob = '<:blob:0a1b2c3d-0000-4000-8000-000000000001>';
    const toast = (message: string) => validate(BRIDGE_METHODS['ui.toast'].params, { message });
    it('counts what is read: an emoji as its name, however long it is written', () => {
        expect(toast(`${'x'.repeat(130)}${blob}`)).toEqual([]);
        expect(toast('x'.repeat(141))).not.toEqual([]);
        expect(toast(`${'x'.repeat(138)}${blob}`)).not.toEqual([]);
    });
});
