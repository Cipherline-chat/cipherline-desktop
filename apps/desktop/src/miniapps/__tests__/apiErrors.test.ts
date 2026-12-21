import { describe, expect, it, vi } from 'vitest';
vi.mock('axios', () => ({ default: { create: () => ({}), isAxiosError: () => false } }));
import { apiErrorToMiniapp, mapApiErrors } from '../runtime/apiErrors';
import { MiniappsApiError } from '../api';
import { MiniappError } from '../contract';

describe('apiErrorToMiniapp: REST failures reach apps as their bridge codes, never MINIAPP_INTERNAL', () => {
    const cases: Array<[string | null, number | null, string]> = [
        ['MINIAPP_STORAGE_FULL', 413, 'MINIAPP_STORAGE_FULL'],
        [null, 413, 'MINIAPP_TOO_LARGE'],
        ['MINIAPP_RATE_LIMITED', 429, 'MINIAPP_RATE_LIMITED'],
        [null, 429, 'MINIAPP_RATE_LIMITED'],
        ['MINIAPP_ACTION_DENIED', 403, 'MINIAPP_NOT_ALLOWED'],
        [null, 403, 'MINIAPP_NOT_ALLOWED'],
        [null, 404, 'MINIAPP_NOT_FOUND'],
        [null, 410, 'MINIAPP_NOT_FOUND'],
        [null, 400, 'MINIAPP_BAD_REQUEST'],
        [null, 409, 'MINIAPP_BAD_REQUEST'],
        [null, null, 'MINIAPP_OFFLINE'],
        [null, 500, 'MINIAPP_INTERNAL'],
    ];
    for (const [code, status, want] of cases) {
        it(`${code ?? 'no code'} / ${status} -> ${want}`, () => {
            expect(apiErrorToMiniapp(new MiniappsApiError(code ?? 'ERROR', status as number)).code).toBe(want);
        });
    }

    it('mapApiErrors translates API errors and leaves MiniappErrors and unknown errors alone', async () => {
        const h = mapApiErrors({
            a: async () => { throw new MiniappsApiError('x', 403); },
            b: async () => { throw new MiniappError('MINIAPP_BAD_REQUEST', 'mine'); },
            c: async () => { throw new TypeError('boom'); },
            d: async () => 'fine',
        });
        await expect(h.a({})).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        await expect(h.b({})).rejects.toMatchObject({ code: 'MINIAPP_BAD_REQUEST', message: 'mine' });
        await expect(h.c({})).rejects.toBeInstanceOf(TypeError);
        await expect(h.d({})).resolves.toBe('fine');
    });
});
