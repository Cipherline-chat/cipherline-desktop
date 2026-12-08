import { describe, expect, it } from 'vitest';
import { formatIcu, IcuSyntaxError, parseIcu, shapeOf } from './icu';

const fmt = (src: string, values: Record<string, unknown> = {}, locale = 'en') =>
    formatIcu(parseIcu(src), { locale, values }).join('');

describe('parseIcu / formatIcu', () => {
    it('plain text and placeholders', () => {
        expect(fmt('Hello')).toBe('Hello');
        expect(fmt('Hi {name}!', { name: 'Ana' })).toBe('Hi Ana!');
        expect(fmt('{a}{b}', { a: 1, b: 'x' })).toBe('1x');
    });

    it('apostrophes follow ICU DOUBLE_OPTIONAL', () => {
        expect(fmt("Don't panic")).toBe("Don't panic");
        expect(fmt("It''s")).toBe("It's");
        expect(fmt("Use '{braces}' literally")).toBe('Use {braces} literally');
        expect(fmt("l'{name}", { name: 'x' })).toBe('l{name}'); // a quote before { quotes it (ICU)
        expect(fmt("l''{name}", { name: 'ami' })).toBe("l'ami");
    });

    it('English plurals incl. exact matches and #', () => {
        const m = '{n, plural, =0 {No files} one {# file} other {# files}}';
        expect(fmt(m, { n: 0 })).toBe('No files');
        expect(fmt(m, { n: 1 })).toBe('1 file');
        expect(fmt(m, { n: 1234 })).toBe('1,234 files');
    });

    it('locale plural categories (Polish few/many, Russian, Japanese other)', () => {
        const pl = '{n, plural, one {# plik} few {# pliki} many {# plików} other {# pliku}}';
        expect(fmt(pl, { n: 1 }, 'pl')).toBe('1 plik');
        expect(fmt(pl, { n: 3 }, 'pl')).toBe('3 pliki');
        expect(fmt(pl, { n: 5 }, 'pl')).toBe('5 plików');
        expect(fmt(pl, { n: 22 }, 'pl')).toBe('22 pliki');
        const ru = '{n, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}';
        expect(fmt(ru, { n: 21 }, 'ru')).toBe('21 файл');
        expect(fmt(ru, { n: 11 }, 'ru')).toBe('11 файлов');
        expect(fmt('{n, plural, other {# 件}}', { n: 1 }, 'ja')).toBe('1 件');
        expect(fmt('{n, number}', { n: 1234.5 }, 'de')).toBe('1.234,5');
    });

    it('offset and selectordinal', () => {
        const m = '{n, plural, offset:1 =0 {nobody} =1 {{who}} one {{who} and # other} other {{who} and # others}}';
        expect(fmt(m, { n: 1, who: 'A' })).toBe('A');
        expect(fmt(m, { n: 2, who: 'A' })).toBe('A and 1 other');
        expect(fmt(m, { n: 4, who: 'A' })).toBe('A and 3 others');
        const o = '{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}';
        expect([1, 2, 3, 4, 11, 22].map(n => fmt(o, { n }))).toEqual(['1st', '2nd', '3rd', '4th', '11th', '22nd']);
    });

    it('select, nested in plural, with # from the plural', () => {
        const m = '{n, plural, one {{g, select, f {she has # cat} other {they have # cat}}} other {{g, select, f {she has # cats} other {they have # cats}}}}';
        expect(fmt(m, { n: 2, g: 'f' })).toBe('she has 2 cats');
        expect(fmt(m, { n: 1, g: 'x' })).toBe('they have 1 cat');
    });

    it('tags', () => {
        const nodes = parseIcu('Read <b>{n} new</b> and <br/>more, a < b');
        expect(formatIcu(nodes, { locale: 'en', values: { n: 2 } }).join('')).toBe('Read 2 new and more, a < b');
        const rich = formatIcu<string>(nodes, { locale: 'en', values: { n: 2 }, tags: { b: c => `[${c.join('')}]`, br: () => '|' } });
        expect(rich.join('')).toBe('Read [2 new] and |more, a < b');
    });

    it('rejects malformed messages', () => {
        for (const bad of ['{', '}', '{n, plural, one {x}}', '<b>x', '<b>x</i>', '{n, wat}', '{n, plural, one {x} one {y} other {z}}']) {
            expect(() => parseIcu(bad), bad).toThrow(IcuSyntaxError);
        }
    });

    it('shapeOf collects args and tags', () => {
        const s = shapeOf(parseIcu('<b>{a}</b> {n, plural, one {# {c}} other {<i>#</i>}}'));
        expect([...s.args].sort()).toEqual(['a', 'c', 'n']);
        expect([...s.tags].sort()).toEqual(['b', 'i']);
    });
});
