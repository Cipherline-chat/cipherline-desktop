import { describe, expect, it } from 'vitest';
import { failure } from './execShared';

// An axios error carries its OWN code (ERR_BAD_REQUEST for every 4xx) next to the server's body code. The server's code is the one that means something:
// before this, a 403 AI_CHANGES_DISABLED reached the assistant and the user as "ERR_BAD_REQUEST".
const axiosLike = (status: number, bodyCode?: string) => ({ code: 'ERR_BAD_REQUEST', response: { status, data: bodyCode ? { code: bodyCode } : {} } });

describe('failure()', () => {
    it('prefers the server\u2019s body code over axios\u2019s own error code', () => {
        expect(failure(axiosLike(403, 'AI_CHANGES_DISABLED'))).toEqual({ ok: false, status: 403, code: 'AI_CHANGES_DISABLED' });
        expect(failure(axiosLike(409, 'BLUEPRINT_CONFLICT'))).toEqual({ ok: false, status: 409, code: 'BLUEPRINT_CONFLICT' });
    });
    it('falls back to the error code when the body has none, and to no code at all otherwise', () => {
        expect(failure(axiosLike(403))).toEqual({ ok: false, status: 403, code: 'ERR_BAD_REQUEST' });
        expect(failure({ response: { status: 500, data: { code: 'not a stable code' } } })).toEqual({ ok: false, status: 500 });
        expect(failure(null)).toEqual({ ok: false, status: 0 });
    });
});
