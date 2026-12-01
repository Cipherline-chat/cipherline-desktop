import { describe, it, expect } from 'vitest';
import { presenceUserKey } from './presenceKey';

describe('presenceUserKey', () => {
    it('is stable across reordering, new object identities and unrelated fields', () => {
        const a = [{ other_user_id: 'b', title: 'x' }, { other_user_id: 'a' }, { other_user_id: null }];
        const b = [{ other_user_id: 'a', unread: 3 }, {}, { other_user_id: 'b' }];
        expect(presenceUserKey(a)).toBe('a,b');
        expect(presenceUserKey(b)).toBe(presenceUserKey(a));
    });

    it('changes when the listed users change, and de-duplicates', () => {
        expect(presenceUserKey([{ other_user_id: 'a' }, { other_user_id: 'a' }])).toBe('a');
        expect(presenceUserKey([{ other_user_id: 'a' }, { other_user_id: 'c' }])).toBe('a,c');
    });

    it('is empty when there is nobody to ask about', () => {
        expect(presenceUserKey([])).toBe('');
        expect(presenceUserKey([{ other_user_id: null }])).toBe('');
    });
});
