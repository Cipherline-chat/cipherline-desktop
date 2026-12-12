import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';

vi.mock('axios', () => ({ default: { post: vi.fn() } }));
import { acksFrozen, beginHandoverFreeze, HANDOVER_FREEZE_MS, resetHandoverFreeze } from './handoverFreeze';
import { ackMessageEnvelopes } from './messageAck';

afterEach(() => { resetHandoverFreeze(); });

describe('handover ack freeze', () => {
    it('is off by default, on after begin, and lifts itself after the window', () => {
        expect(acksFrozen(1000)).toBe(false);
        beginHandoverFreeze(1000);
        expect(acksFrozen(1000)).toBe(true);
        expect(acksFrozen(1000 + HANDOVER_FREEZE_MS - 1)).toBe(true);
        expect(acksFrozen(1000 + HANDOVER_FREEZE_MS)).toBe(false);
    });

    it('keeps DM envelopes on the server while frozen (no POST), acks normally otherwise', async () => {
        const post = axios.post as unknown as ReturnType<typeof vi.fn>;
        post.mockReset();
        post.mockResolvedValue({ data: {} });
        expect(await ackMessageEnvelopes('http://api', ['e1'], 't', 'd')).toEqual({ ok: true });
        expect(post).toHaveBeenCalledTimes(1);
        beginHandoverFreeze();
        const r = await ackMessageEnvelopes('http://api', ['e2'], 't', 'd');
        expect(r.ok).toBe(false);
        expect(post).toHaveBeenCalledTimes(1);
    });
});
