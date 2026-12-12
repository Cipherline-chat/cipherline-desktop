import { describe, expect, it } from 'vitest';
import { TABLE_MAX_COLS, TABLE_MAX_ROWS, guessAligns, parseTableBlock, parseTsv, splitTableRow, tableBody, tableToTsv } from './table';
import { composerPastePrompt, tsvTableWire } from './composerPaste';
import { parseMessage } from './markdown';
import { docFromWire, wireFromDoc } from './richWire';

describe('splitTableRow', () => {
    it('splits on unescaped pipes outside code, keeping escapes for the inline parser', () => {
        expect(splitTableRow('| a | b \\| c | `x|y` |')).toEqual(['a', 'b \\| c', '`x|y`']);
        expect(splitTableRow('a|b')).toEqual(['a', 'b']);
        expect(splitTableRow('| a | b \\|')).toEqual(['a', 'b \\|']);
    });
});

describe('parseTableBlock', () => {
    it('reads header, alignment and rows; pads short rows, drops extra cells', () => {
        const t = parseTableBlock('| A | B | C |\n| :-- | :-: | --: |\n| 1 |\n| 1 | 2 | 3 | 4 |\n\n')!;
        expect(t.head).toEqual(['A', 'B', 'C']);
        expect(t.aligns).toEqual(['l', 'c', 'r']);
        expect(t.rows).toEqual([['1', '', ''], ['1', '2', '3']]);
    });
    it('a header-only table is valid', () => {
        expect(parseTableBlock('| A | B |\n| - | - |')?.rows).toEqual([]);
    });
    it('rejects what is not a table, or is over the limits', () => {
        expect(parseTableBlock('')).toBeNull();
        expect(parseTableBlock('| a | b |')).toBeNull();
        expect(parseTableBlock('| a | b |\n| - |')).toBeNull();
        expect(parseTableBlock('| a | b |\n| x | y |')).toBeNull();
        const wide = Array.from({ length: TABLE_MAX_COLS + 1 }, () => 'c');
        expect(parseTableBlock(`| ${wide.join(' | ')} |\n| ${wide.map(() => '-').join(' | ')} |`)).toBeNull();
        const tall = Array.from({ length: TABLE_MAX_ROWS + 1 }, () => '| 1 | 2 |').join('\n');
        expect(parseTableBlock(`| a | b |\n| - | - |\n${tall}`)).toBeNull();
        expect(parseTableBlock(`| a | b |\n| - | - |\n| ${'x'.repeat(1001)} | y |`)).toBeNull();
    });
    it('is linear on hostile input', () => {
        const t0 = Date.now();
        parseTableBlock('|'.repeat(200_000));
        parseTableBlock(`| a |\n| ${'-'.repeat(3000)}:${'|'.repeat(1000)}`);
        parseTableBlock('`'.repeat(100_000) + '|\n|-|');
        expect(Date.now() - t0).toBeLessThan(500);
    });
});

describe('tableBody', () => {
    it('pads for monospace alignment while lines stay narrow', () => {
        expect(tableBody(['Name', 'Qty'], [['kiwi', '12'], ['fig', '3']], ['l', 'r'])).toBe(
            '| Name | Qty |\n| ---- | --: |\n| kiwi |  12 |\n| fig  |   3 |');
    });
    it('does not pad very wide tables (they would only grow the message)', () => {
        const long = 'x'.repeat(130);
        const body = tableBody(['a', 'b'], [[long, '1']], ['l', 'l']);
        expect(body.split('\n')[0]).toBe('| a | b |');
        expect(body.split('\n')[1]).toBe('| --- | --- |');
    });
    it('round-trips through the parser and the composer unchanged', () => {
        const wire = '```table\n' + tableBody(['A', 'B'], [['**x**', 'y \\| z']], ['l', 'c']) + '\n```';
        expect(parseMessage(wire).length).toBe(1);
        expect(wireFromDoc(docFromWire(wire))).toBe(wire);
    });
});

describe('tab-separated text', () => {
    it('parses rows and columns; needs 2x2 and the same count on every row', () => {
        expect(parseTsv('a\tb\n1\t2\n')).toEqual([['a', 'b'], ['1', '2']]);
        expect(parseTsv('a\tb')).toBeNull();
        expect(parseTsv('a\tb\n1\t2\t3')).toBeNull();
        expect(parseTsv('a\n1')).toBeNull();
        // Tab-indented code is not a table (one column once empty columns are trimmed).
        expect(parseTsv('func a() {\n\treturn 1\n}')).toBeNull();
        expect(parseTsv('\tx\n\ty')).toBeNull();
    });
    it('becomes a table offer with numbers right-aligned and literal characters escaped', () => {
        const r = tsvTableWire('Item\tPrice\nA*B\t$1.20\nC|D\t3%\n')!;
        expect(r.rows).toBe(2);
        // A lone `*` formats nothing, so it is not escaped; a pipe always is.
        expect(r.wire).toBe('```table\n| Item | Price |\n| ---- | ----: |\n| A*B  | $1.20 |\n| C\\|D |    3% |\n```');
        // No table prompt of its own: it is the one "Keep the formatting?" offer.
        expect(composerPastePrompt('Item\tPrice\nA*B\t$1.20\nC|D\t3%\n')).toEqual({ kind: 'rich', wire: r.wire });
    });
    it('guessAligns: numeric columns right, text left', () => {
        expect(guessAligns([['a', '1,200.50', '(3)'], ['b', '-4', '12 kg']], 3)).toEqual(['l', 'r', 'r']);
    });
    it('tableToTsv', () => {
        expect(tableToTsv(['a', 'b'], [['1\t2', '3\n4']])).toBe('a\tb\n1 2\t3 4');
    });
});
