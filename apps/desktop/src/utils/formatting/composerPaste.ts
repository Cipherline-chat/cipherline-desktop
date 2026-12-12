/**
 * Which paste prompt (components/composer/MarkdownPastePrompt) a text paste
 * into the WYSIWYG composer gets (docs/plans/formatted-paste-and-tables.md 2.3).
 *
 * A paste always goes in as plain, literal text first. The clipboard's HTML
 * (a web page, Word, Google Docs, Excel…) is read only to build the Format
 * side of the offer (htmlPaste.ts); nothing from it reaches the box unless
 * the person presses Format. One offer, first match wins:
 *  1. the HTML is one table and nothing else          -> "Keep the formatting?";
 *  2. the plain text is source code (codePaste)       -> "Paste as a code block?";
 *  3. the HTML converts to anything formatted         -> "Keep the formatting?";
 *  4. the plain text is tab-separated rows / columns  -> "Keep the formatting?";
 * Tables have no prompt of their own (owner, 2026-12-10): a table is part of
 * the one "Keep the formatting?" offer, on desktop and phones alike.
 *  5. Markdown from elsewhere (markdownPaste), converted to our syntax, or
 *     text already in OUR syntax (Copy Text out of a message) -> "Paste as formatted text?".
 * Each is offered only when it would show differently from the literal paste.
 */
import { pastePromptFor } from './codePaste';
import { convertMarkdown, looksLikeMarkdown } from './markdownPaste';
import { htmlToWire } from './htmlPaste';
import { docFromWire, literalDoc, wireFromDoc } from './richWire';
import { guessAligns, parseTsv, tableWire } from './table';
import { docsEqual, mkBlock } from './richDoc';

export type ComposerPastePrompt =
    | { kind: 'markdown'; wire: string }
    | { kind: 'rich'; wire: string }
    | { kind: 'code'; lang: string | null };

/** Literal text as one table cell (escaped where it would format, pipes escaped). */
function cellWire(text: string): string {
    if (text === '') return '';
    const w = wireFromDoc([mkBlock('p', [{ t: text, m: 0 }])]);
    let out = '';
    for (let i = 0; i < w.length; i++) {
        const c = w[i];
        if (c === '\\' && i + 1 < w.length) { out += c + w[i + 1]; i++; continue; }
        out += c === '|' ? '\\|' : c;
    }
    return out;
}

/** Tab-separated rows as a ```table block, or null. */
export function tsvTableWire(text: string): { wire: string; rows: number; cols: number } | null {
    const grid = parseTsv(text);
    if (!grid) return null;
    const aligns = guessAligns(grid.slice(1), grid[0].length);
    const w = grid.map(r => r.map(cellWire));
    return { wire: tableWire(w[0], w.slice(1), aligns), rows: grid.length - 1, cols: grid[0].length };
}

export function composerPastePrompt(text: string, html?: string | null): ComposerPastePrompt | null {
    if (typeof text !== 'string' || text.length === 0) return null;
    const t = text.replace(/\r\n?/g, '\n');
    const fromHtml = html ? htmlToWire(html) : null;
    // A table copied on its own still wins over code detection (a spreadsheet's text/plain can look like data).
    if (fromHtml?.kind === 'table') return { kind: 'rich', wire: fromHtml.wire };
    const base = pastePromptFor(t);
    if (base?.kind === 'code') return base;
    const literal = literalDoc(t);
    if (fromHtml && !docsEqual(docFromWire(fromHtml.wire), literal)) return { kind: 'rich', wire: fromHtml.wire };
    const tsv = tsvTableWire(t);
    if (tsv) return { kind: 'rich', wire: tsv.wire };
    if (base || looksLikeMarkdown(t)) {
        const wire = convertMarkdown(t);
        if (!docsEqual(docFromWire(wire), literal)) return { kind: 'markdown', wire };
    }
    if (!docsEqual(docFromWire(t), literal)) return { kind: 'markdown', wire: t };
    return null;
}
