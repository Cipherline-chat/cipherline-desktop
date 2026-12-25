import { describe, expect, it, vi } from 'vitest';
vi.mock('axios', () => ({ default: { create: () => ({}), isAxiosError: () => false } }));
import { apiErrorToMiniapp, mapApiErrors } from '../runtime/apiErrors';
import { bridgeError } from '../runtime/dataErrors';
import { MiniappsApiError } from '../api';
import { MiniappError } from '../contract';

describe('apiErrorToMiniapp: REST failures reach apps as their bridge codes, never MINIAPP_INTERNAL', () => {
    const cases: Array<[string | null, number | null, string]> = [
        ['MINIAPP_SITE_NOT_APPROVED', 403, 'MINIAPP_SITE_NOT_APPROVED'],
        ['MINIAPP_RULE_LIMIT', 409, 'MINIAPP_RULE_LIMIT'],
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

describe('topics and private answers: the same failures, plus their own names', () => {
    const cases: Array<[string, number | null, string]> = [
        ['MINIAPPS_NOT_AVAILABLE', 404, 'MINIAPP_NOT_FOUND'], // what the API says for an answer that was taken back
        ['NOT_FOUND', 404, 'MINIAPP_NOT_FOUND'],
        ['MINIAPP_DISABLED', 410, 'MINIAPP_NOT_FOUND'],
        ['MISSING_PERMISSIONS', 403, 'MINIAPP_NOT_ALLOWED'],
        ['MINIAPP_TOPIC_FULL', 409, 'MINIAPP_TOPIC_FULL'],
        ['MINIAPP_INBOX_NOT_READY', 409, 'MINIAPP_INBOX_NOT_READY'],
        ['OFFLINE', null, 'MINIAPP_OFFLINE'],
        ['ERROR', 500, 'MINIAPP_INTERNAL'],
    ];
    for (const [code, status, want] of cases) it(`${code} / ${status} -> ${want}`, () => { expect(bridgeError(new MiniappsApiError(code, status))).toMatchObject({ code: want }); });
});
