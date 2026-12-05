import { describe, it, expect } from 'vitest';
import { parseInviteInput } from './inviteInput';

describe('parseInviteInput: what was pasted into "Join a Server" -> the invite code', () => {
    it.each([
        ['a bare code', 'AbCd1234', 'AbCd1234'],
        ['a bare code with spaces around it', '  AbCd1234 \n', 'AbCd1234'],
        ['the web link', 'https://cipherline.chat/invite/AbCd_1234-x', 'AbCd_1234-x'],
        ['the web link with a trailing slash', 'https://cipherline.chat/invite/AbCd1234/', 'AbCd1234'],
        ['the web link with a query', 'https://cipherline.chat/invite/AbCd1234?ref=x', 'AbCd1234'],
        ['the deep link', 'cipherline://invite/Zz99', 'Zz99'],
        ['a link without the scheme', 'cipherline.chat/invite/Q1', 'Q1'],
    ])('%s', (_n, input, code) => {
        expect(parseInviteInput(input)).toBe(code);
    });

    it.each([
        ['empty', ''],
        ['only spaces', '   '],
        ['a sentence', 'join my server'],
        ['punctuation in a bare code', 'AbCd!234'],
        ['a link to something else', 'https://example.com/page'],
        ['a 65-character code', 'a'.repeat(65)],
    ])('not an invite: %s', (_n, input) => {
        expect(parseInviteInput(input)).toBeNull();
    });

    it('the longest code accepted is 64 characters', () => {
        expect(parseInviteInput('a'.repeat(64))).toBe('a'.repeat(64));
    });
});
