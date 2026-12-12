/**
 * Formatted text pasted from a web page, Word, Google Docs, Excel or Sheets:
 * the clipboard's text/html turned into the message text the composer sends
 * (docs/plans/formatted-paste-and-tables.md, section 2.1).
 *
 * Only used to build the "Format" side of the paste offer: the paste itself
 * still goes in as literal text/plain, and nothing from the HTML reaches the
 * box unless the person presses Format.
 *
 * ## Safety
 * The HTML is parsed with DOMParser into an INERT document (no browsing
 * context): scripts never run, and images, stylesheets and fonts are never
 * fetched. Nothing is attached to the page and nothing is ever written as
 * HTML. The walk reads tag names, text, and only `href`, `style`, `class`,
 * `colspan` / `rowspan`, `hidden` and `aria-hidden`. Its output is plain message text that
 * goes through the same untrusted-text parser as every message (markdown.ts).
 * Bounded: HTML over MAX_HTML is ignored, the walk gives up after MAX_NODES
 * nodes, and nesting past MAX_DEPTH is read as plain text.
 *
 * Built as composer documents (richDoc.ts) and serialised by wireFromDoc, so
 * every literal `*`, `#`, `1.` … in the pasted text is escaped exactly where
 * it would otherwise turn into formatting (the same verified path as typing).
 */
import { MARK, MAX_LIST_INDENT, mkBlock, normalizeDoc, type Block, type BlockType, type Run } from './richDoc';
import { wireFromDoc } from './richWire';
import { TABLE_LANG, guessAligns, gridFits, tableBody } from './table';

export const MAX_HTML = 1_000_000;
const MAX_NODES = 30_000;
const MAX_DEPTH = 64;

export interface HtmlPasteResult {
    /** Message text (our syntax) for the composer's Format. */
    wire: string;
    /** 'table': the paste is one table and nothing else; 'rich': anything else formatted. */
    kind: 'table' | 'rich';
    /** For 'table': body rows (header excluded) and columns. */
    rows?: number;
    cols?: number;
}

const SKIP = new Set([
    'script', 'style', 'template', 'noscript', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
    'svg', 'math', 'canvas', 'video', 'audio', 'picture', 'source', 'track', 'img', 'image', 'map', 'area',
    'input', 'select', 'option', 'optgroup', 'textarea', 'button', 'head', 'title', 'meta', 'link', 'base',
    'dialog', 'slot', 'datalist', 'output', 'progress', 'meter', 'colgroup', 'col',
]);
const BLOCK = new Set([
    'p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'figure', 'figcaption',
    'address', 'center', 'dl', 'dt', 'dd', 'details', 'summary', 'fieldset', 'legend', 'form', 'body', 'html',
    'caption', 'hgroup', 'search',
]);
const PRE = new Set(['pre', 'listing', 'xmp', 'plaintext']);
const LIST = new Set(['ul', 'ol', 'menu', 'dir']);
const HEADING: Record<string, BlockType> = { h1: 'h1', h2: 'h2', h3: 'h3', h4: 'h3', h5: 'h3', h6: 'h3' };
const MONO_RE = /monospace|courier|consolas|menlo|monaco|lucida console|source code|jetbrains mono|fira (?:code|mono)|sf mono|cascadia/;
const LANG_RE = /(?:^|\s)(?:language|lang)-([A-Za-z0-9_+\-.#]{1,32})(?:\s|$)/;
const WS_RE = /[\t\n\r\f ]+/g;

class TooBig extends Error {}

function styleOf(el: Element): Map<string, string> {
    const map = new Map<string, string>();
    const raw = el.getAttribute('style');
    if (!raw) return map;
    for (const decl of raw.slice(0, 4000).split(';')) {
        const i = decl.indexOf(':');
        if (i <= 0) continue;
        map.set(decl.slice(0, i).trim().toLowerCase(), decl.slice(i + 1).trim().toLowerCase());
    }
    return map;
}

function isHidden(el: Element, st: Map<string, string>): boolean {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('data-paste-skip')) return true;
    const d = st.get('display');
    const v = st.get('visibility');
    return d === 'none' || v === 'hidden' || st.get('mso-hide') === 'all';
}

/** The marks an element turns on / off on top of its parent's. */
function marksFor(tag: string, st: Map<string, string>, m: number): number {
    if (m & MARK.c) return MARK.c;
    switch (tag) {
        case 'b': case 'strong': m |= MARK.b; break;
        case 'i': case 'em': case 'cite': case 'dfn': case 'var': m |= MARK.i; break;
        case 'u': case 'ins': m |= MARK.u; break;
        case 's': case 'strike': case 'del': m |= MARK.s; break;
        case 'code': case 'kbd': case 'samp': case 'tt': return MARK.c;
    }
    const fw = st.get('font-weight');
    if (fw) {
        if (/^(bold|bolder|[6-9]00)/.test(fw)) m |= MARK.b;
        else if (/^(normal|lighter|[1-5]00)/.test(fw)) m &= ~MARK.b;
    }
    const fs = st.get('font-style');
    if (fs) {
        if (/^(italic|oblique)/.test(fs)) m |= MARK.i;
        else if (fs.startsWith('normal')) m &= ~MARK.i;
    }
    const td = st.get('text-decoration-line') ?? st.get('text-decoration');
    if (td) {
        if (td.includes('underline')) m |= MARK.u;
        if (td.includes('line-through')) m |= MARK.s;
        if (td.startsWith('none')) m &= ~(MARK.u | MARK.s);
    }
    const ff = st.get('font-family');
    if (ff && MONO_RE.test(ff)) return MARK.c;
    return m;
}

/** `[label](https://…)` source text for a link, or what a non-https link leaves behind. */
function linkText(href: string, label: string): { text: string; link: boolean } {
    const lbl = label.replace(WS_RE, ' ').trim();
    let url: URL | null = null;
    try { url = new URL(href.trim()); } catch { url = null; }
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return { text: lbl, link: false };
    // The message grammar's link target: no spaces, <>, and only balanced parentheses.
    const target = url.href.replace(/\(/g, '%28').replace(/\)/g, '%29');
    const same = lbl === '' || lbl === href.trim() || lbl === url.href || lbl.replace(/\/$/, '') === url.href.replace(/\/$/, '');
    if (url.protocol === 'http:') return { text: same ? url.href : `${lbl} (${url.href})`, link: true };
    if (same) return { text: url.href, link: true };
    const safeLabel = lbl.replace(/\[/g, '(').replace(/\]/g, ')');
    return { text: `[${safeLabel}](${target})`, link: true };
}

interface Line { type: BlockType; q: boolean; ind: number; runs: Run[] }

interface Ctx {
    marks: number;
    q: boolean;
    lists: boolean[]; // ordered? per open list
    depth: number;
}

/** Walks a DOM subtree into composer blocks. `inline`: one line only (a table cell). */
class Walker {
    blocks: Block[] = [];
    cur: Line | null = null;
    nodes = 0;
    sawLink = false;
    sawTable = false;
    tableRows = 0;
    tableCols = 0;
    private readonly inline: boolean;
    private readonly budget: { n: number };
    constructor(inline = false, budget: { n: number } = { n: 0 }) {
        this.inline = inline;
        this.budget = budget;
    }

    private tick(): void {
        if (++this.budget.n > MAX_NODES) throw new TooBig();
    }

    private lineHasText(l: Line | null): boolean {
        return !!l && l.runs.some(r => r.t.trim() !== '');
    }

    /** Start a block (keeps an empty line that is already open, e.g. `<li><p>`). */
    private begin(type: BlockType, ctx: Ctx, ind = 0): void {
        if (this.inline) { this.space(ctx); return; }
        if (this.cur && !this.lineHasText(this.cur)) {
            if (this.cur.type === 'p' && type !== 'p') { this.cur.type = type; this.cur.ind = ind; }
            return;
        }
        this.flush();
        this.cur = { type, q: ctx.q, ind, runs: [] };
    }

    private space(ctx: Ctx): void {
        if (this.cur && this.lineHasText(this.cur)) this.text(' ', ctx.marks, ctx);
    }

    flush(): void {
        const l = this.cur;
        this.cur = null;
        if (!l || !this.lineHasText(l)) return;
        const runs = l.runs.map(r => ({ ...r }));
        // A no-break space is kept as a space only where it is indentation inside code.
        const first = runs[0];
        first.t = first.t.replace(first.m === MARK.c ? /^ +/ : /^[ \u00a0]+/, '');
        const last = runs[runs.length - 1];
        last.t = last.t.replace(/[ \u00a0]+$/, '');
        for (const r of runs) r.t = r.t.replace(/\u00a0/g, ' ');
        this.blocks.push(mkBlock(l.type, runs.filter(r => r.t !== ''), { q: l.q, ind: l.ind }));
    }

    private blank(ctx: Ctx): void {
        if (this.inline) return;
        this.flush();
        const last = this.blocks[this.blocks.length - 1];
        if (!last || (last.type === 'p' && last.runs.length === 0)) return;
        this.blocks.push(mkBlock('p', [], { q: ctx.q }));
    }

    private text(raw: string, marks: number, ctx: Ctx): void {
        let t = raw.replace(WS_RE, ' ');
        if (t === '') return;
        if (!this.cur) {
            if (t.trim() === '') return;
            this.cur = { type: 'p', q: ctx.q, ind: 0, runs: [] };
        }
        const l = this.cur;
        const prev = l.runs[l.runs.length - 1];
        const atStart = !this.lineHasText(l);
        if (atStart) t = t.replace(/^ +/, '');
        if (prev && prev.t.endsWith(' ') && t.startsWith(' ')) t = t.replace(/^ +/, '');
        if (t === '') return;
        if (prev && prev.m === marks) prev.t += t;
        else l.runs.push({ t, m: marks });
    }

    walk(node: Node, ctx: Ctx): void {
        this.tick();
        if (node.nodeType === 3) { this.text(node.nodeValue ?? '', ctx.marks, ctx); return; }
        if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
        if (node.nodeType !== 1) { this.children(node, ctx); return; }
        const el = node as Element;
        const tag = el.localName.toLowerCase();
        if (SKIP.has(tag)) return;
        const st = styleOf(el);
        if (isHidden(el, st)) return;
        if (/mso-list\s*:\s*ignore/i.test(el.getAttribute('style') ?? '')) return;
        if (ctx.depth >= MAX_DEPTH) { this.text(el.textContent ?? '', ctx.marks, ctx); return; }
        const marks = marksFor(tag, st, ctx.marks);
        const c: Ctx = { ...ctx, marks, depth: ctx.depth + 1 };

        if (tag === 'br') {
            if (this.inline) { this.space(ctx); return; }
            if (this.lineHasText(this.cur)) { const q = this.cur!.q; this.flush(); this.cur = { type: 'p', q, ind: 0, runs: [] }; }
            else this.blank(ctx);
            return;
        }
        if (tag === 'hr') { this.blank(ctx); return; }
        if (tag === 'a') {
            const href = el.getAttribute('href');
            const label = el.textContent ?? '';
            if (!href) { this.children(el, c); return; }
            const r = linkText(href, label);
            if (r.text) {
                if (r.link) this.sawLink = true;
                this.text(r.text, marks & MARK.c ? MARK.c : marks, ctx);
            }
            return;
        }
        if (tag === 'table') { this.table(el, ctx); return; }
        if (PRE.has(tag)) {
            if (this.inline) { this.text(el.textContent ?? '', MARK.c, ctx); return; }
            this.flush();
            const body = (el.textContent ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '').replace(/^\n/, '');
            if (body.trim() === '') return;
            const lm = LANG_RE.exec(`${el.getAttribute('class') ?? ''} ${el.querySelector('code')?.getAttribute('class') ?? ''}`);
            this.blocks.push(mkBlock('code', [{ t: body, m: 0 }], { lang: lm ? lm[1].toLowerCase() : null }));
            return;
        }
        if (tag in HEADING) {
            this.begin(HEADING[tag], c);
            this.children(el, { ...c, marks: c.marks & ~MARK.b });
            if (!this.inline) this.flush();
            return;
        }
        if (LIST.has(tag)) {
            if (!this.inline) this.flush();
            this.children(el, { ...c, lists: [...c.lists, tag === 'ol'] });
            if (!this.inline) this.flush();
            return;
        }
        if (tag === 'li') {
            const ordered = c.lists.length > 0 ? c.lists[c.lists.length - 1] : false;
            const ind = Math.min(MAX_LIST_INDENT, Math.max(0, c.lists.length - 1));
            if (!this.inline) { this.flush(); this.cur = { type: ordered ? 'ol' : 'ul', q: c.q, ind, runs: [] }; }
            else this.space(ctx);
            this.children(el, c);
            if (!this.inline) this.flush();
            return;
        }
        if (tag === 'blockquote') {
            if (!this.inline) this.flush();
            this.children(el, { ...c, q: true });
            if (!this.inline) this.flush();
            return;
        }
        // Word's lists are paragraphs with an `mso-list` style and a hidden marker.
        const wordList = !this.inline && wordListItem(el);
        if (wordList) {
            this.flush();
            this.cur = { type: wordList.ordered ? 'ol' : 'ul', q: c.q, ind: wordList.ind, runs: [] };
            this.children(el, c);
            this.flush();
            return;
        }
        if (BLOCK.has(tag) || tag === 'li') {
            const nbspOnly = tag === 'p' && /^[\s\u00a0]*$/.test(el.textContent ?? '') && /\u00a0/.test(el.textContent ?? '');
            this.begin('p', c);
            this.children(el, c);
            if (this.inline) return;
            if (nbspOnly && !this.lineHasText(this.cur)) { this.cur = null; this.blank(c); return; }
            this.flush();
            return;
        }
        this.children(el, c);
    }

    private children(node: Node, ctx: Ctx): void {
        for (let ch = node.firstChild; ch; ch = ch.nextSibling) this.walk(ch, ctx);
    }

    /** One cell's content as message text (one line), plus its plain text. */
    private cell(td: Element): { wire: string; plain: string } {
        const w = new Walker(true, this.budget);
        w.walk(td, { marks: 0, q: false, lists: [], depth: 0 });
        w.flush();
        const b = w.blocks[0];
        if (!b) return { wire: '', plain: '' };
        if (w.sawLink) this.sawLink = true;
        const wire = wireFromDoc([mkBlock('p', b.runs)]);
        // Pipes split cells: escape them outside inline code (where the splitter ignores them).
        const escaped = wire.split(/(`+[^`]*`+)/).map((p, i) => (i % 2 ? p : escapePipes(p))).join('');
        return { wire: escaped, plain: b.runs.map(r => r.t).join('') };
    }

    private table(table: Element, ctx: Ctx): void {
        if (this.inline) { this.space(ctx); this.text(table.textContent ?? '', ctx.marks, ctx); return; }
        this.flush();
        const trs: Element[] = [];
        for (let ch = table.firstElementChild; ch; ch = ch.nextElementSibling) {
            const t = ch.localName.toLowerCase();
            if (t === 'tr') trs.push(ch);
            else if (t === 'thead' || t === 'tbody' || t === 'tfoot') {
                for (let r = ch.firstElementChild; r; r = r.nextElementSibling) {
                    if (r.localName.toLowerCase() === 'tr') trs.push(r);
                }
            }
            if (trs.length > 1000) break;
        }
        const wires: string[][] = [];
        const plains: string[][] = [];
        const taken: boolean[][] = [];
        trs.forEach((tr, ri) => {
            this.tick();
            wires[ri] ??= [];
            plains[ri] ??= [];
            taken[ri] ??= [];
            let ci = 0;
            for (let td = tr.firstElementChild; td; td = td.nextElementSibling) {
                const t = td.localName.toLowerCase();
                if (t !== 'td' && t !== 'th') continue;
                if (isHidden(td, styleOf(td))) continue;
                while (taken[ri][ci]) ci++;
                const { wire, plain } = this.cell(td);
                const cs = Math.min(20, Math.max(1, parseInt(td.getAttribute('colspan') ?? '1', 10) || 1));
                const rs = Math.min(50, Math.max(1, parseInt(td.getAttribute('rowspan') ?? '1', 10) || 1));
                for (let dr = 0; dr < rs && ri + dr < trs.length; dr++) {
                    for (let dc = 0; dc < cs; dc++) {
                        const r = ri + dr;
                        wires[r] ??= [];
                        plains[r] ??= [];
                        taken[r] ??= [];
                        taken[r][ci + dc] = true;
                        wires[r][ci + dc] = dr === 0 && dc === 0 ? wire : '';
                        plains[r][ci + dc] = dr === 0 && dc === 0 ? plain : '';
                    }
                }
                ci += cs;
            }
        });
        const width = Math.max(0, ...wires.map(r => r.length));
        const full = (g: string[][]) => g.map(r => Array.from({ length: width }, (_, i) => r[i] ?? ''));
        // Trim empty rows / columns on the plain grid, and apply the same cut to the wire grid.
        const pg = full(plains);
        const wg = full(wires);
        const keepRows = pg.map((r, i) => (r.some(c => c.trim() !== '') ? i : -1)).filter(i => i >= 0);
        const keepCols = Array.from({ length: width }, (_, c) => c).filter(c => keepRows.some(r => pg[r][c].trim() !== ''));
        const P = keepRows.map(r => keepCols.map(c => pg[r][c]));
        const W = keepRows.map(r => keepCols.map(c => wg[r][c]));
        if (P.length === 0) return;
        if (!gridFits(W) || (P.length === 1 && P[0].length === 1)) {
            // Not a table we can send (one cell, or over the limits): its rows as lines.
            for (const row of P) {
                const line = row.map(c => c.trim()).filter(Boolean).join('  ·  ');
                if (line) this.blocks.push(mkBlock('p', [{ t: line, m: 0 }], { q: false }));
            }
            return;
        }
        const aligns = guessAligns(P.slice(1), P[0].length);
        this.blocks.push(mkBlock('code', [{ t: tableBody(W[0], W.slice(1), aligns), m: 0 }], { lang: TABLE_LANG }));
        this.sawTable = true;
        this.tableRows = W.length - 1;
        this.tableCols = W[0].length;
    }
}

/** `|` -> `\|`, leaving existing escapes (`\|`, `\\`) as they are. */
function escapePipes(s: string): string {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (c === '\\' && i + 1 < s.length) { out += c + s[i + 1]; i++; continue; }
        out += c === '|' ? '\\|' : c;
    }
    return out;
}

/** A Word list paragraph: its depth and whether Word's own marker was a number / letter. */
function wordListItem(el: Element): { ordered: boolean; ind: number } | null {
    const style = el.getAttribute('style') ?? '';
    const cls = el.getAttribute('class') ?? '';
    const m = /mso-list\s*:\s*([^;]+)/i.exec(style);
    if (!(m && !/^\s*(ignore|none)/i.test(m[1])) && !/MsoListParagraph/i.test(cls)) return null;
    if (!m && !el.querySelector('[style*="mso-list"]')) return null;
    const lvl = m ? /level(\d+)/i.exec(m[1]) : null;
    const ind = Math.min(MAX_LIST_INDENT, Math.max(0, (lvl ? parseInt(lvl[1], 10) : 1) - 1));
    let marker = '';
    for (const s of Array.from(el.querySelectorAll('span'))) {
        if (/mso-list\s*:\s*ignore/i.test(s.getAttribute('style') ?? '')) { marker = (s.textContent ?? '').replace(/[\s\u00a0]+/g, ''); break; }
    }
    return { ordered: /^\(?[0-9A-Za-z]{1,5}[.)]$/.test(marker), ind };
}

function hasFormatting(blocks: readonly Block[], sawLink: boolean): boolean {
    if (sawLink) return true;
    for (const b of blocks) {
        if (b.type !== 'p' || b.q) return true;
        if (b.runs.some(r => r.m !== 0)) return true;
    }
    return false;
}

/** Parse HTML into an inert document (DOMParser: no scripts, no fetches). */
function defaultParse(html: string): Document | null {
    if (typeof DOMParser === 'undefined') return null;
    try { return new DOMParser().parseFromString(html, 'text/html'); } catch { return null; }
}

/**
 * Clipboard HTML as message text, or null when it carries no formatting worth
 * offering (or is too big / unparseable). `parse` is for tests.
 */
export function htmlToWire(html: string, parse: (html: string) => Document | null = defaultParse): HtmlPasteResult | null {
    if (typeof html !== 'string' || html.length === 0 || html.length > MAX_HTML) return null;
    // Word / Excel wrap the fragment in conditional comments and <!--StartFragment-->; the parser drops comments.
    const doc = parse(html);
    if (!doc || !doc.body) return null;
    const w = new Walker();
    try {
        w.walk(doc.body, { marks: 0, q: false, lists: [], depth: 0 });
        w.flush();
    } catch (e) {
        if (e instanceof TooBig) return null;
        throw e;
    }
    const blocks = w.blocks.slice();
    while (blocks.length > 0 && blocks[blocks.length - 1].type === 'p' && blocks[blocks.length - 1].runs.length === 0) blocks.pop();
    while (blocks.length > 0 && blocks[0].type === 'p' && blocks[0].runs.length === 0) blocks.shift();
    if (blocks.length === 0 || !hasFormatting(blocks, w.sawLink)) return null;
    // An editor / terminal copy (VS Code, a console) is lines of monospace text: one code block.
    if (blocks.length > 1 && blocks.every(b => b.type === 'p' && !b.q && b.runs.every(r => r.m === MARK.c))) {
        const body = blocks.map(b => b.runs.map(r => r.t).join('')).join('\n');
        return { wire: wireFromDoc([mkBlock('code', [{ t: body, m: 0 }])]), kind: 'rich' };
    }
    const wire = wireFromDoc(normalizeDoc(blocks));
    const only = blocks.length === 1 && blocks[0].type === 'code' && blocks[0].lang === TABLE_LANG;
    if (only) return { wire, kind: 'table', rows: w.tableRows, cols: w.tableCols };
    return { wire, kind: 'rich' };
}
