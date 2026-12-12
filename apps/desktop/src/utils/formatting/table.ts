/**
 * Tables in messages (docs/plans/formatted-paste-and-tables.md).
 *
 * Wire syntax: a ``` fence whose language is exactly `table`, holding a
 * GitHub-style pipe table:
 *
 *     ```table
 *     | Item   | Qty |
 *     | ------ | --: |
 *     | Apples |   3 |
 *     ```
 *
 * Line 1 is the header, line 2 the separator (it also carries alignment),
 * every following non-empty line a body row. Cells hold inline formatting
 * only; `\|` is a literal pipe. An app that does not know tables shows the
 * fenced block as a monospace code block with the columns lined up, so old
 * apps degrade to readable text with no message-format version.
 *
 * parseTableBlock is a trust boundary (the block is sender-controlled): it is
 * linear, and anything over the limits returns null so the renderer falls
 * back to the plain code block.
 */

export const TABLE_LANG = 'table';
export const TABLE_MAX_COLS = 20;
export const TABLE_MAX_ROWS = 500;
export const TABLE_MAX_CELL = 1000;
/** Pad cells for monospace alignment only while the widest line stays within this. */
const PAD_MAX_WIDTH = 120;

export type Align = 'l' | 'c' | 'r';

export interface TableModel {
    head: string[];
    aligns: Align[];
    rows: string[][];
}

const SEP_CELL_RE = /^:?-+:?$/;

/**
 * Split one table line on unescaped pipes outside inline code. Escapes are
 * KEPT (`\|` stays `\|`) so the inline parser still reads the cell as typed.
 */
export function splitTableRow(line: string): string[] {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    const cells: string[] = [];
    let cur = '';
    let tick = 0; // length of the open code span's backtick run, 0 = none
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (c === '\\' && i + 1 < s.length && tick === 0) { cur += c + s[i + 1]; i++; continue; }
        if (c === '`') {
            let j = i;
            while (j < s.length && s[j] === '`') j++;
            const run = j - i;
            if (tick === 0) tick = run;
            else if (run === tick) tick = 0;
            cur += s.slice(i, j);
            i = j - 1;
            continue;
        }
        if (c === '|' && tick === 0) { cells.push(cur.trim()); cur = ''; continue; }
        cur += c;
    }
    cells.push(cur.trim());
    return cells;
}

function alignOf(sepCell: string): Align {
    const l = sepCell.startsWith(':');
    const r = sepCell.endsWith(':');
    return l && r ? 'c' : r ? 'r' : 'l';
}

/** The separator row's alignments, or null when the line is not a separator. */
export function parseSeparator(line: string): Align[] | null {
    if (line.length > 4000 || !line.includes('-')) return null;
    const cells = splitTableRow(line);
    const out: Align[] = [];
    for (const c of cells) {
        if (!SEP_CELL_RE.test(c)) return null;
        out.push(alignOf(c));
    }
    return out;
}

/** A ```table block's body as a table, or null (not a table / over the limits). */
export function parseTableBlock(body: string): TableModel | null {
    if (typeof body !== 'string' || body.length === 0) return null;
    const lines = body.split('\n');
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
    if (lines.length < 2) return null;
    const head = splitTableRow(lines[0]);
    const aligns = parseSeparator(lines[1]);
    if (!aligns || aligns.length !== head.length) return null;
    const cols = head.length;
    if (cols < 1 || cols > TABLE_MAX_COLS) return null;
    if (lines.length - 2 > TABLE_MAX_ROWS) return null;
    const rows: string[][] = [];
    for (let i = 2; i < lines.length; i++) {
        if (lines[i].trim() === '') continue;
        const cells = splitTableRow(lines[i]);
        const row = Array.from({ length: cols }, (_, c) => cells[c] ?? '');
        rows.push(row);
    }
    for (const r of [head, ...rows]) for (const c of r) if (c.length > TABLE_MAX_CELL) return null;
    return { head, aligns, rows };
}

/** Display width: wide (CJK / emoji) code points count as 2 so columns line up in a monospace font. */
export function displayWidth(s: string): number {
    let w = 0;
    for (const ch of s) {
        const cp = ch.codePointAt(0) ?? 0;
        w += (cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3)
            || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60)
            || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff))) ? 2 : 1;
    }
    return w;
}

function pad(s: string, w: number, align: Align): string {
    const gap = Math.max(0, w - displayWidth(s));
    if (align === 'r') return ' '.repeat(gap) + s;
    if (align === 'c') return ' '.repeat(Math.floor(gap / 2)) + s + ' '.repeat(Math.ceil(gap / 2));
    return s + ' '.repeat(gap);
}

function sepCell(w: number, a: Align): string {
    const n = Math.max(3, w);
    if (a === 'c') return ':' + '-'.repeat(n - 2) + ':';
    if (a === 'r') return '-'.repeat(n - 1) + ':';
    return '-'.repeat(n);
}

/**
 * The body of a ```table block (no fences) for already-wire-escaped cells.
 * Rows are padded to the header's column count; cell newlines become spaces.
 */
export function tableBody(head: readonly string[], rows: readonly (readonly string[])[], aligns: readonly Align[]): string {
    const cols = head.length;
    const clean = (c: string | undefined) => (c ?? '').replace(/\s*\n\s*/g, ' ').trim();
    const all = [head, ...rows].map(r => Array.from({ length: cols }, (_, i) => clean(r[i])));
    const al = Array.from({ length: cols }, (_, i) => aligns[i] ?? 'l');
    const widths = Array.from({ length: cols }, (_, i) => Math.max(3, ...all.map(r => displayWidth(r[i]))));
    const lineWidth = widths.reduce((a, b) => a + b, 0) + cols * 3 + 1;
    const padded = lineWidth <= PAD_MAX_WIDTH;
    const fmt = (r: string[]) => '| ' + r.map((c, i) => (padded ? pad(c, widths[i], al[i]) : c)).join(' | ') + ' |';
    const sep = '| ' + al.map((a, i) => sepCell(padded ? widths[i] : 3, a)).join(' | ') + ' |';
    return [fmt(all[0]), sep, ...all.slice(1).map(fmt)].join('\n');
}

/** A whole ```table block. */
export function tableWire(head: readonly string[], rows: readonly (readonly string[])[], aligns: readonly Align[]): string {
    return '```' + TABLE_LANG + '\n' + tableBody(head, rows, aligns) + '\n```';
}

const NUMERIC_RE = /^[-+−]?[$€£¥₹]?\(?[-+]?\d[\d.,\u00a0' ]*\)?\s?(?:%|[a-zA-Z$€£¥₹]{0,3})$/;

/** Right-align a column whose every non-empty body cell is a number (Excel's own default). */
export function guessAligns(rows: readonly (readonly string[])[], cols: number): Align[] {
    return Array.from({ length: cols }, (_, c) => {
        let seen = 0;
        for (const r of rows) {
            const v = (r[c] ?? '').trim();
            if (v === '') continue;
            if (!NUMERIC_RE.test(v)) return 'l';
            seen++;
        }
        return seen > 0 ? 'r' : 'l';
    });
}

/** Drop rows and columns that are entirely empty (spreadsheet selections often carry some). */
export function trimGrid(grid: string[][]): string[][] {
    let rows = grid.filter(r => r.some(c => c.trim() !== ''));
    if (rows.length === 0) return [];
    const cols = Math.max(...rows.map(r => r.length));
    const keep: number[] = [];
    for (let c = 0; c < cols; c++) if (rows.some(r => (r[c] ?? '').trim() !== '')) keep.push(c);
    rows = rows.map(r => keep.map(c => r[c] ?? ''));
    return rows;
}

/** True when a grid fits the table limits (and is more than a single cell). */
export function gridFits(grid: readonly (readonly string[])[]): boolean {
    if (grid.length === 0) return false;
    const cols = grid[0].length;
    if (cols < 1 || cols > TABLE_MAX_COLS) return false;
    if (grid.length - 1 > TABLE_MAX_ROWS) return false;
    if (grid.length === 1 && cols === 1) return false;
    if (grid.length < 2 && cols < 2) return false;
    for (const r of grid) for (const c of r) if (c.length > TABLE_MAX_CELL) return false;
    return true;
}

/**
 * Tab-separated rows (a spreadsheet copy with no HTML on the clipboard), or
 * null. Needs 2+ rows and 2+ columns with the same count on every row.
 */
export function parseTsv(text: string): string[][] | null {
    if (typeof text !== 'string' || !text.includes('\t') || text.length > 200_000) return null;
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    if (lines.length < 2) return null;
    const grid = lines.map(l => l.split('\t'));
    const cols = grid[0].length;
    if (cols < 2) return null;
    if (!grid.every(r => r.length === cols)) return null;
    const trimmed = trimGrid(grid.map(r => r.map(c => c.trim())));
    if (trimmed.length < 2 || trimmed[0].length < 2 || !gridFits(trimmed)) return null;
    return trimmed;
}

/** A table as tab-separated text (the Copy button: pastes straight into a spreadsheet). */
export function tableToTsv(head: readonly string[], rows: readonly (readonly string[])[]): string {
    const clean = (c: string) => c.replace(/[\t\n]+/g, ' ');
    return [head, ...rows].map(r => r.map(clean).join('\t')).join('\n');
}
