// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { verifyStepUp, StepUpError } from './stepUp';
import { secondsUntilNextTotpStep, normaliseTotpInput } from '../utils/totpStep';

vi.mock('axios');
const post = vi.mocked(axios.post);
const fail = (status: number, data: unknown = {}) => Object.assign(new Error('x'), { response: { status, data } });
const kindOf = async (p: Promise<void>) => { try { await p; return 'resolved'; } catch (e) { return e instanceof StepUpError ? e.kind : 'other'; } };

describe('verifyStepUp (the shared desktop step-up helper)', () => {
    beforeEach(() => post.mockReset());

    it('labels a genuine-but-spent code code_used, and a plain 401 stays rejected', async () => {
        post.mockRejectedValueOnce(fail(401, { error: 'totp_code_already_used', message: 'x' }));
        expect(await kindOf(verifyStepUp('t', 'totp', '123456'))).toBe('code_used');
        post.mockRejectedValueOnce(fail(401, { message: 'Verification failed.' }));
        expect(await kindOf(verifyStepUp('t', 'totp', '123456'))).toBe('rejected');
        post.mockRejectedValueOnce(fail(429));
        expect(await kindOf(verifyStepUp('t', 'totp', '123456'))).toBe('rate_limited');
    });

    it('sends the code as six bare digits however the authenticator showed it', async () => {
        post.mockResolvedValue({ data: {} });
        await verifyStepUp('t', 'totp', '123 456');
        expect(post.mock.calls[0][1]).toEqual({ code: '123456' });
    });
});

describe('totpStep helpers', () => {
    it('counts to the next 30 s boundary of the clock', () => {
        expect(secondsUntilNextTotpStep(Date.UTC(2026, 10, 28, 0, 16, 40))).toBe(20);
        expect(secondsUntilNextTotpStep(Date.UTC(2026, 10, 28, 0, 17, 0))).toBe(30);
        expect(secondsUntilNextTotpStep(Date.UTC(2026, 10, 28, 0, 16, 59, 900))).toBe(1);
    });
    it('normalises like main does', () => { expect(normaliseTotpInput(' 123-456 ')).toBe('123456'); expect(normaliseTotpInput('abcd-efgh-jkmn-pqrs')).toBe('abcd-efgh-jkmn-pqrs'); });
});
