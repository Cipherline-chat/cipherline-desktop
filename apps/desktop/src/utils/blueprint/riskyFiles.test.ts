import { describe, expect, it } from 'vitest';
import { PROGRAM_EXTENSIONS, TEMPLATES } from '@cipherline/shared';
import { isExecutableFilename } from '../fileSafety';

describe('the one list of program files', () => {
    it('has the Windows sandbox and shell scrap files', () => {
        for (const ext of ['wsb', 'shb', 'shs']) expect(isExecutableFilename(`a.${ext}`)).toBe(true);
    });
    it('is what a server template’s "Block risky files" blocks', () => {
        const filters = TEMPLATES.flatMap((t) => JSON.stringify(t.blueprint).match(/"deny_ext":\[[^\]]*\]/g) ?? []);
        expect(filters.length).toBeGreaterThan(0);
        for (const f of filters) expect(JSON.parse(`{${f}}`).deny_ext).toEqual([...PROGRAM_EXTENSIONS]);
    });
});
