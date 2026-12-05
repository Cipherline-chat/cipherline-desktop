import { describe, expect, it, vi } from 'vitest';
import { MAX_WORDINGS, addWording, persistWordings, previewWording, removeWording, setWordingText, withLoaded, wordingProblems, wordingsFrom, type WordingDraft } from './welcomeWordingModel';
import type { SaveTemplateResult } from '../../../utils/serverTemplates';

const ok = (id: string): SaveTemplateResult => ({ ok: true, id });
const saver = () => { let n = 0; return vi.fn(async (_t: string): Promise<SaveTemplateResult> => ok(`new${++n}`)); };
const loaded = (id: string, text: string): WordingDraft => withLoaded({ key: id, id, loaded: null, text: '' }, text);

describe('wordingsFrom / editing', () => {
    it('lists the stored ids once, main first, capped', () => {
        expect(wordingsFrom('a', ['b', 'a', 'c']).map(w => w.id)).toEqual(['a', 'b', 'c']);
        expect(wordingsFrom(null, [])).toEqual([]);
        expect(wordingsFrom('a', ['b', 'c', 'd', 'e', 'f'])).toHaveLength(MAX_WORDINGS);
    });
    it('adds up to the cap, removes by key, edits only its own text', () => {
        let ws = wordingsFrom('a', []);
        for (let i = 0; i < 6; i++) ws = addWording(ws);
        expect(ws).toHaveLength(MAX_WORDINGS);
        expect(new Set(ws.map(w => w.key)).size).toBe(MAX_WORDINGS);
        expect(removeWording(ws, ws[0].key)).toHaveLength(MAX_WORDINGS - 1);
        expect(setWordingText(ws, ws[1].key, 'x').map(w => w.text)).toEqual(['', 'x', '', '']);
    });
    it('shows the default wording in the preview when empty, with sample names', () => {
        expect(previewWording('')).toContain('Wren');
        expect(previewWording('Hi {user} in {server}')).toBe('Hi Wren in Game night');
        // The real server name replaces the made-up one; the member stays a sample.
        expect(previewWording('Hi {user} in {server}', 'Chess Club')).toBe('Hi Wren in Chess Club');
        expect(previewWording('Hi {server}', '  ')).toBe('Hi Game night');
    });
});

describe('wordingProblems', () => {
    it('ignores blanks and untouched unreadable ones, flags a too-long text with its number', () => {
        expect(wordingProblems([{ key: 'a', id: 'x', loaded: null, text: '' }, { key: 'b', id: null, loaded: null, text: '' }])).toEqual([]);
        const long = 'x'.repeat(1001);
        expect(wordingProblems([{ key: 'a', id: null, loaded: null, text: long }])[0]).toMatch(/1000/);
        expect(wordingProblems([{ key: 'a', id: null, loaded: null, text: 'ok' }, { key: 'b', id: null, loaded: null, text: long }])[0]).toMatch(/^Wording 2: /);
    });
});

describe('persistWordings', () => {
    it('saves nothing for an unchanged wording and keeps its id', async () => {
        const save = saver();
        const r = await persistWordings([loaded('a', 'Hello')], save);
        expect(save).not.toHaveBeenCalled();
        expect(r).toEqual({ ok: true, template_id: 'a', variant_template_ids: [] });
    });
    it('saves an edited wording as a NEW template and a new one too, in order', async () => {
        const save = saver();
        const ws = [{ ...loaded('a', 'Hello'), text: 'Hello there' }, { key: 'n', id: null, loaded: null, text: ' Another ' }, loaded('b', 'Keep')];
        const r = await persistWordings(ws, save);
        expect(save.mock.calls.map(c => c[0])).toEqual(['Hello there', 'Another']);
        expect(r).toEqual({ ok: true, template_id: 'new1', variant_template_ids: ['new2', 'b'] });
    });
    it('keeps the id of a stored wording that could not be read and was not touched', async () => {
        const save = saver();
        const r = await persistWordings([{ key: 'a', id: 'old', loaded: null, text: '' }], save);
        expect(save).not.toHaveBeenCalled();
        expect(r).toEqual({ ok: true, template_id: 'old', variant_template_ids: [] });
    });
    it('replaces an unreadable one when the person types over it', async () => {
        const save = saver();
        expect(await persistWordings([{ key: 'a', id: 'old', loaded: null, text: 'Fresh' }], save)).toEqual({ ok: true, template_id: 'new1', variant_template_ids: [] });
    });
    it('clearing every wording removes the template (members get the plain default)', async () => {
        const save = saver();
        expect(await persistWordings([{ ...loaded('a', 'Hello'), text: '  ' }], save)).toEqual({ ok: true, template_id: null, variant_template_ids: [] });
        expect(save).not.toHaveBeenCalled();
    });
    it('stops at the first failure and reports its words', async () => {
        const save = vi.fn(async (): Promise<SaveTemplateResult> => ({ ok: false, code: 'keys', message: 'keys syncing' }));
        const r = await persistWordings([{ key: 'a', id: null, loaded: null, text: 'x' }, { key: 'b', id: null, loaded: null, text: 'y' }], save);
        expect(r).toEqual({ ok: false, message: 'keys syncing' });
        expect(save).toHaveBeenCalledTimes(1);
    });
    it('drops a duplicate id and de-duplicates variants', async () => {
        const save = saver();
        const r = await persistWordings([loaded('a', 'x'), loaded('a', 'x')], save);
        expect(r).toEqual({ ok: true, template_id: 'a', variant_template_ids: [] });
    });
});
