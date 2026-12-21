import { describe, it, expect } from 'vitest';
import { pairBatchResults } from './channelIntegrity';

type Res = { ok: true; value: string } | { ok: false; error: string };

describe('pairBatchResults', () => {
    it('pairs by position: two rows sharing a message id each keep their own result', () => {
        // A malicious server serves two rows with the same id but different senders.
        const alice = { id: 'X', sender_user_id: 'alice' };
        const carol = { id: 'X', sender_user_id: 'carol' };
        const results: Res[] = [{ ok: true, value: 'alice-plaintext' }, { ok: true, value: 'carol-plaintext' }];
        const paired = pairBatchResults<typeof alice, Res>([alice, carol], results)!;
        expect(paired.get(alice)).toEqual({ ok: true, value: 'alice-plaintext' });
        expect(paired.get(carol)).toEqual({ ok: true, value: 'carol-plaintext' });
        expect(paired.size).toBe(2);
    });

    it('a failed duplicate does not borrow its twin\'s plaintext', () => {
        const a = { id: 'X' };
        const b = { id: 'X' };
        const paired = pairBatchResults<typeof a, Res>([a, b], [{ ok: false, error: 'bad sig' }, { ok: true, value: 'p' }])!;
        expect(paired.get(a)).toEqual({ ok: false, error: 'bad sig' });
        expect(paired.get(b)).toEqual({ ok: true, value: 'p' });
    });

    it('returns undefined when the host result does not line up', () => {
        const a = { id: '1' };
        expect(pairBatchResults(([a, { id: '2' }]), [{ ok: true, value: 'x' }])).toBeUndefined();
        expect(pairBatchResults([a], null)).toBeUndefined();
        expect(pairBatchResults([a], 'nope')).toBeUndefined();
    });
});
