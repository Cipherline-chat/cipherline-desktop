import { describe, expect, it, vi } from 'vitest';
vi.mock('./keyFastPathsInstance', () => ({ keyFastPathsFor: () => ({ afterJoin: vi.fn() }) }));
import { parseInviteSecret, rememberInviteSecret, takeInviteSecret, withInviteSecret } from './inviteKeySecret';

const S = 'MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM';

describe('invite secret parsing (review S2)', () => {
    it('accepts exactly #k= plus 43 base64url characters', () => {
        expect(parseInviteSecret(`https://cipherline.chat/invite/abcd1234#k=${S}`)).toBe(S);
        expect(parseInviteSecret(`cipherline://invite/abcd1234#k=${S}`)).toBe(S);
    });
    it('drops anything else', () => {
        expect(parseInviteSecret('https://cipherline.chat/invite/abcd1234')).toBeNull();
        expect(parseInviteSecret(`https://x/invite/a#k=${S}=`)).toBeNull(); // padding
        expect(parseInviteSecret(`https://x/invite/a#k=${S}x`)).toBeNull(); // 44
        expect(parseInviteSecret(`https://x/invite/a#k=${S.slice(1)}`)).toBeNull(); // 42
        expect(parseInviteSecret(`https://x/invite/a#k=${S}&x=1`)).toBeNull();
        expect(parseInviteSecret(`https://x/invite/a#x=1&k=${S}`)).toBeNull();
        expect(parseInviteSecret(`https://x/invite/a#k=${S.slice(0, 40)}+/=`)).toBeNull();
        expect(parseInviteSecret(null)).toBeNull();
        expect(parseInviteSecret('#k=' + 'A'.repeat(900))).toBeNull();
    });
});

describe('held secret', () => {
    it('is taken once, then gone', () => {
        rememberInviteSecret('code1234', S);
        expect(takeInviteSecret('code1234')).toBe(S);
        expect(takeInviteSecret('code1234')).toBeNull();
    });
    it('ignores a malformed secret', () => {
        rememberInviteSecret('code1234', 'short');
        expect(takeInviteSecret('code1234')).toBeNull();
    });
    it('expires', () => {
        vi.useFakeTimers();
        rememberInviteSecret('code5678', S);
        vi.advanceTimersByTime(11 * 60_000);
        expect(takeInviteSecret('code5678')).toBeNull();
        vi.useRealTimers();
    });
    it('a link only carries a valid secret', () => {
        expect(withInviteSecret('https://cipherline.chat/invite/abcd', S)).toBe(`https://cipherline.chat/invite/abcd#k=${S}`);
        expect(withInviteSecret('https://cipherline.chat/invite/abcd', null)).toBe('https://cipherline.chat/invite/abcd');
        expect(withInviteSecret('https://cipherline.chat/invite/abcd', 'bad')).toBe('https://cipherline.chat/invite/abcd');
    });
});
