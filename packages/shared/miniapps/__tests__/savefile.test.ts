import { describe, expect, it } from 'vitest';
import { ACTIVATION_METHODS, MiniappLimits, SAVE_FILE_KINDS, saveFileName, validateParams, validateResult } from '../index';

const ok = { name: 'Answers', mime: 'text/csv', bytes: new ArrayBuffer(4) };
describe('ui.saveFile (contract §9.8)', () => {
    it('takes plain data only, with a click, up to the limit', () => {
        for (const mime of Object.keys(SAVE_FILE_KINDS)) expect(validateParams('ui.saveFile', { ...ok, mime })).toEqual([]);
        for (const mime of ['text/html', 'application/x-msdownload', 'image/svg+xml', '', 'TEXT/CSV', 'toString']) expect(validateParams('ui.saveFile', { ...ok, mime })).not.toEqual([]);
        expect(validateParams('ui.saveFile', { ...ok, bytes: 'a,b' })).not.toEqual([]);
        expect(validateParams('ui.saveFile', { ...ok, name: '' })).not.toEqual([]);
        expect(validateParams('ui.saveFile', { ...ok, path: '/etc' })).not.toEqual([]);
        expect(validateParams('ui.saveFile', { ...ok, bytes: new ArrayBuffer(MiniappLimits.SAVE_FILE_BYTES + 1) })).not.toEqual([]);
        expect(validateResult('ui.saveFile', { saved: true })).toEqual([]);
        expect(validateResult('ui.saveFile', { saved: true, path: 'C:\\Users' })).not.toEqual([]);
        expect(ACTIVATION_METHODS['ui.saveFile']).toBe(5_000);
    });
    it.each([
        ['Answers', 'Answers.csv'], ['Answers.csv', 'Answers.csv'], ['Answers.CSV', 'Answers.csv'], ['setup.exe', 'setup.exe.csv'],
        ['../../etc/passwd', 'etc passwd.csv'], ['C:\\Windows\\x', 'C Windows x.csv'], ['a\u202Evsc.exe', 'avsc.exe.csv'], ['x\n\u0000y', 'xy.csv'],
        ['', 'file.csv'], ['...', 'file.csv'], ['.csv', 'file.csv'], ['con', 'file con.csv'], ['COM1.csv', 'file COM1.csv'], ['nul.txt', 'file nul.txt.csv'],
        ['Bewerbung Ärztin 👩\u200D⚕️', 'Bewerbung Ärztin 👩\u200D⚕️.csv'], ['trailing. ', 'trailing.csv'],
    ])('%j is saved as %j', (wish, name) => expect(saveFileName(wish, 'text/csv')).toBe(name));
    it('is never too long and never cuts a character in half', () => {
        const n = saveFileName('😀'.repeat(300), 'application/json');
        expect([...n]).toHaveLength(MiniappLimits.SAVE_FILE_NAME + 5);
        expect(n.isWellFormed?.() ?? true).toBe(true);
    });
});
