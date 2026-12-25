import { describe, expect, it } from 'vitest';
import { parseStart, safeTokens } from './startPayload';

const good = {
    serverId: '00000000-0000-4000-8000-000000000001',
    userId: '00000000-0000-4000-8000-000000000002',
    app: { installId: '00000000-0000-4000-8000-000000000003', name: 'Sign-up Desk', ref: { on: 'approved', box: 'join' } },
};

describe('clStart', () => {
    it('takes an object or its JSON text, with safe defaults', () => {
        const parsed = parseStart(good);
        expect(parsed).toMatchObject({ locale: 'en', theme: 'dark', mayCreateRoles: false, tokens: {}, insets: { top: 0, right: 0, bottom: 0, left: 0 } });
        expect(parseStart(JSON.stringify(good))).toEqual(parsed);
    });

    it('refuses what it cannot trust', () => {
        for (const bad of [
            null, 'no', {}, { ...good, serverId: '../x' }, { ...good, userId: 5 }, { ...good, app: null },
            { ...good, app: { ...good.app, installId: 'x' } }, { ...good, app: { ...good.app, name: '  ' } },
            { ...good, app: { ...good.app, ref: { on: 'deleted' } } },
        ]) expect(parseStart(bad)).toBeNull();
    });

    it('keeps only true flags, sane insets and a short name', () => {
        const parsed = parseStart({ ...good, mayCreateRoles: 'yes', theme: 'light', insets: { top: 47, bottom: -3, left: 1e9, right: '4' }, app: { ...good.app, name: 'n'.repeat(200) } })!;
        expect(parsed.mayCreateRoles).toBe(false);
        expect(parsed.theme).toBe('light');
        expect(parsed.insets).toEqual({ top: 47, right: 0, bottom: 0, left: 200 });
        expect(parsed.app.name).toHaveLength(80);
    });

    it('drops theme values that could load something or break out', () => {
        expect(safeTokens({
            '--cl-deep': '#101828',
            '--bad-url': 'url(https://example.com/x.png)',
            '--bad-break': 'red;} body{display:none',
            '--bad-long': 'x'.repeat(201),
            'color': 'red',
            '--Bad': 'red',
            '--num': 4,
        })).toEqual({ '--cl-deep': '#101828' });
    });
});
