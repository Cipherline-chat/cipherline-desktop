// A shared forum post says "No replies yet" once: the card has its own line for the count.
import { describe, expect, it } from 'vitest';
import { withoutReplyCount } from '../cards/postWords';

describe('the words of a shared post', () => {
    it('lose the last line that only repeats the reply count', () => {
        expect(withoutReplyCount('Which day?\nNo replies yet', 0)).toBe('Which day?');
        expect(withoutReplyCount('Which day?\n1 reply', 1)).toBe('Which day?');
        expect(withoutReplyCount('Which day?\n12 replies', 12)).toBe('Which day?');
        expect(withoutReplyCount('No replies yet', 0)).toBe('');
    });
    it('keep everything a person wrote themselves', () => {
        expect(withoutReplyCount('I got\n2 replies', 3)).toBe('I got\n2 replies');
        expect(withoutReplyCount('Still no replies yet', 0)).toBe('Still no replies yet');
        expect(withoutReplyCount('Hello', 0)).toBe('Hello');
    });
});
