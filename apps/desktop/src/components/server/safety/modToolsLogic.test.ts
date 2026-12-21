import { describe, expect, it } from 'vitest';
import { cleanReasons, protectedRolesOf, reasonsOf, sameReasons } from './modToolsLogic';

const view = (config: unknown) => ({ mod: { config } }) as never;

describe('moderator reasons and protected roles', () => {
    it('reads reasons and ignores malformed rows', () => {
        expect(reasonsOf(view({ mod_settings: { reasons: [{ name: 'Spam', text: 'No spam' }, { name: 1 }, 'x'] } }))).toEqual([{ name: 'Spam', text: 'No spam' }]);
        expect(reasonsOf(view(null))).toEqual([]);
    });
    it('cleans what is sent: trims, drops half-filled rows, keeps the limits', () => {
        const long = 'x'.repeat(400);
        const out = cleanReasons([{ name: ' Spam ', text: ' No spam ' }, { name: 'Empty', text: '  ' }, { name: long, text: long }]);
        expect(out[0]).toEqual({ name: 'Spam', text: 'No spam' });
        expect(out).toHaveLength(2);
        expect(out[1].name).toHaveLength(32);
        expect(out[1].text).toHaveLength(300);
        expect(cleanReasons(Array.from({ length: 30 }, (_, i) => ({ name: `r${i}`, text: 't' })))).toHaveLength(20);
    });
    it('compares lists', () => {
        expect(sameReasons([{ name: 'a', text: 'b' }], [{ name: 'a', text: 'b' }])).toBe(true);
        expect(sameReasons([{ name: 'a', text: 'b' }], [])).toBe(false);
    });
    it('defaults every protected-roles key', () => {
        expect(protectedRolesOf(view({ protected_roles: { ban: ['r1', 2] } }))).toEqual({ all: [], warn: [], timeout: [], kick: [], ban: ['r1'] });
    });
});
