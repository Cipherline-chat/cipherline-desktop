// A form card for somebody the form is not for says so instead of offering to open it.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const docs = vi.hoisted(() => vi.fn(async () => ({ docs: [], hidden: ['f7'], authors: {} })));
vi.mock('../dataApi', () => ({ docsApi: { docs } }));
import { formOfPayload, hiddenBoxes } from '../cards/formAccess';

describe('form cards', () => {
    it('reads which form a card opens', () => {
        expect(formOfPayload('{"form":"f7"}')).toBe('f7');
        expect(formOfPayload('{}')).toBeNull();
        expect(formOfPayload('null')).toBeNull();
        expect(formOfPayload('nope')).toBeNull();
    });
    it('asks once per install for many cards', async () => {
        const [a, b] = await Promise.all([hiddenBoxes('t', 'i1', 1000), hiddenBoxes('t', 'i1', 2000)]);
        expect(a.has('f7') && b.has('f7')).toBe(true);
        expect(docs).toHaveBeenCalledTimes(1);
    });
    it('is wired into the card: no working Open button and one line', () => {
        const card = readFileSync(join(__dirname, '../cards/MiniappCardView.tsx'), 'utf8');
        expect(card).toContain('useNotForMe(');
        expect(card).toContain("t('This form is for other people')");
        expect(card).toContain('disabled={!target || busy || notForMe}');
    });
});
