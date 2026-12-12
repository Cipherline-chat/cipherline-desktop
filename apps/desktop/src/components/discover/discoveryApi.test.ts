// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { cleanTagInput, errorText, errorCode, fieldProblems, REPORT_REASON_LABEL } from './discoveryApi';

const err = (status: number, data: unknown) => ({ response: { status, data } });

describe('discoveryApi helpers', () => {
    it('errorText: rate limit and not-switched-on get their own words; otherwise the API sentence, else the fallback', () => {
        expect(errorText(err(429, {}), 'fb')).toMatch(/wait a moment/i);
        expect(errorText(err(503, { code: 'MIGRATION_PENDING', message: 'x' }), 'fb')).toMatch(/isn’t switched on/i);
        expect(errorText(err(409, { code: 'SLUG_TAKEN', message: 'Another server already uses that name.' }), 'fb')).toBe('Another server already uses that name.');
        expect(errorText(err(400, { message: ['first problem', 'second'] }), 'fb')).toBe('first problem');
        expect(errorText(err(500, { message: '  ' }), 'fb')).toBe('fb');
        expect(errorText(new Error('network'), 'fb')).toBe('fb');
    });

    it('errorCode and fieldProblems read the API error shape and ignore anything else', () => {
        expect(errorCode(err(400, { code: 'NOT_READY' }))).toBe('NOT_READY');
        expect(errorCode(err(400, { code: 7 }))).toBeNull();
        expect(fieldProblems(err(400, { problems: { slug: 'Pick a page name.', tags: 3 } }))).toEqual({ slug: 'Pick a page name.' });
        expect(fieldProblems(err(400, { problems: 'nope' }))).toEqual({});
        expect(fieldProblems(undefined)).toEqual({});
    });

    it('has a label for every report reason the API accepts (discovery.constants.ts SERVER_REPORT_TYPES)', () => {
        for (const r of ['csam', 'grooming', 'trafficking', 'ncii', 'hate', 'terrorism', 'violence', 'harassment', 'spam', 'impersonation', 'other']) {
            expect(REPORT_REASON_LABEL[r], r).toBeTruthy();
        }
    });

    it('cleanTagInput matches the API tag rule: lower case, letters/digits/dashes, no accents, 24 max', () => {
        expect(cleanTagInput('  Speed Running! ')).toBe('speed-running');
        expect(cleanTagInput('Café')).toBe('cafe');
        expect(cleanTagInput('--a--b--')).toBe('a-b');
        expect(cleanTagInput('x'.repeat(40))).toHaveLength(24);
        expect(cleanTagInput('!!!')).toBe('');
    });
});
