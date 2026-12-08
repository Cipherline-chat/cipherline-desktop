/**
 * A small ICU MessageFormat parser and formatter: the subset the app's copy
 * uses, with the standard syntax, so any translation tool or translator who
 * knows ICU can work on the catalogs.
 *
 *   {name}                         a placeholder
 *   {n, number}                    a number in the active locale's format
 *   {d, date[, short|medium|long|full]}  a date (TIMES are formatted by utils/a11y/timeFormat
 *                                  before they reach a message: it owns the 12/24-hour choice)
 *   {n, plural, one {# file} other {# files}}     (also =0, =1 … exact matches, offset:N)
 *   {n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}
 *   {kind, select, dm {…} other {…}}
 *   <b>…</b>, <link>…</link>, <br/> rich-text tags (see `tx` in core.ts)
 *   '' is a literal apostrophe; '{…}' quotes syntax characters (ICU's
 *   DOUBLE_OPTIONAL apostrophe mode — so "don't" needs no escaping).
 *
 * Why not a dependency: the parts we need are ~300 lines, the shared
 * node_modules of this repo cannot take a new package without a careful
 * additive graft, and the plural/number logic itself is the platform's
 * (`Intl.PluralRules`, `Intl.NumberFormat`), not ours.
 */

export type IcuNode =
    | string
    | { k: 'arg'; name: string; fmt?: 'number' | 'date'; style?: string }
    | { k: 'plural'; name: string; ordinal: boolean; offset: number; opts: Record<string, IcuNode[]> }
    | { k: 'select'; name: string; opts: Record<string, IcuNode[]> }
    | { k: 'pound' }
    | { k: 'tag'; name: string; children: IcuNode[] | null };

export class IcuSyntaxError extends Error {
    readonly source: string;
    readonly at: number;
    constructor(message: string, source: string, at: number) {
        super(`${message} at ${at} in ${JSON.stringify(source)}`);
        this.name = 'IcuSyntaxError';
        this.source = source;
        this.at = at;
    }
}

const NAME_RE = /[A-Za-z0-9_]/;
const TAG_NAME_RE = /[A-Za-z0-9_-]/;

/** Parse an ICU message. Throws IcuSyntaxError on malformed input. */
export function parseIcu(src: string): IcuNode[] {
    let i = 0;

    const err = (m: string): never => { throw new IcuSyntaxError(m, src, i); };

    const skipWs = () => { while (i < src.length && /\s/.test(src[i])) i++; };

    const readName = (re: RegExp): string => {
        const start = i;
        while (i < src.length && re.test(src[i])) i++;
        if (i === start) err('expected a name');
        return src.slice(start, i);
    };

    /**
     * Parse a run of message content until `}` (when `inArg`), a closing tag
     * `</…>` (when `inTag`), or the end.
     */
    function parseMessage(depth: number, inPlural: boolean, inTag: string | null): IcuNode[] {
        const out: IcuNode[] = [];
        let text = '';
        const flush = () => { if (text) { out.push(text); text = ''; } };

        while (i < src.length) {
            const c = src[i];
            if (c === "'") {
                const next = src[i + 1];
                if (next === "'") { text += "'"; i += 2; continue; }
                if (next === '{' || next === '}' || next === '<' || (inPlural && next === '#')) {
                    // Quoted literal until the next single apostrophe ('' inside stays literal ').
                    i++;
                    while (i < src.length) {
                        if (src[i] === "'") {
                            if (src[i + 1] === "'") { text += "'"; i += 2; continue; }
                            i++;
                            break;
                        }
                        text += src[i++];
                    }
                    continue;
                }
                text += "'"; i++; continue;
            }
            if (c === '{') {
                flush();
                out.push(parseArg(depth + 1, inPlural));
                continue;
            }
            if (c === '}') {
                if (depth > 0) break;
                err('unmatched }');
            }
            if (c === '#' && inPlural) {
                flush();
                out.push({ k: 'pound' });
                i++;
                continue;
            }
            if (c === '<') {
                if (src[i + 1] === '/') {
                    if (inTag === null) err('unexpected closing tag');
                    break;
                }
                if (TAG_NAME_RE.test(src[i + 1] ?? '')) {
                    flush();
                    out.push(parseTag(depth, inPlural));
                    continue;
                }
            }
            text += c;
            i++;
        }
        flush();
        return out;
    }

    function parseTag(depth: number, inPlural: boolean): IcuNode {
        i++; // <
        const name = readName(TAG_NAME_RE);
        skipWs();
        if (src.startsWith('/>', i)) { i += 2; return { k: 'tag', name, children: null }; }
        if (src[i] !== '>') err(`expected > after <${name}`);
        i++;
        const children = parseMessage(depth, inPlural, name);
        if (!src.startsWith('</', i)) err(`unclosed <${name}>`);
        i += 2;
        const close = readName(TAG_NAME_RE);
        if (close !== name) err(`</${close}> closes <${name}>`);
        skipWs();
        if (src[i] !== '>') err('expected >');
        i++;
        return { k: 'tag', name, children };
    }

    function parseOptions(depth: number, inPlural: boolean): Record<string, IcuNode[]> {
        const opts: Record<string, IcuNode[]> = {};
        skipWs();
        while (i < src.length && src[i] !== '}') {
            const start = i;
            while (i < src.length && !/[\s{}]/.test(src[i])) i++;
            const key = src.slice(start, i);
            if (!key) err('expected an option key');
            skipWs();
            if (src[i] !== '{') err(`expected { after option ${key}`);
            i++;
            const body = parseMessage(depth + 1, inPlural, null);
            if (src[i] !== '}') err(`unclosed option ${key}`);
            i++;
            if (key in opts) err(`duplicate option ${key}`);
            opts[key] = body;
            skipWs();
        }
        if (!('other' in opts)) err('plural/select needs an "other" option');
        return opts;
    }

    function parseArg(depth: number, inPlural: boolean): IcuNode {
        i++; // {
        skipWs();
        const name = readName(NAME_RE);
        skipWs();
        if (src[i] === '}') { i++; return { k: 'arg', name }; }
        if (src[i] !== ',') err('expected , or }');
        i++;
        skipWs();
        const type = readName(/[a-z]/);
        skipWs();
        if (type === 'number' || type === 'date') {
            let style: string | undefined;
            if (src[i] === ',') {
                i++;
                skipWs();
                style = readName(/[A-Za-z0-9_]/);
                skipWs();
            }
            if (src[i] !== '}') err('expected }');
            i++;
            return { k: 'arg', name, fmt: type, style };
        }
        if (type === 'plural' || type === 'selectordinal' || type === 'select') {
            if (src[i] !== ',') err('expected ,');
            i++;
            skipWs();
            let offset = 0;
            if (type !== 'select' && src.startsWith('offset:', i)) {
                i += 7;
                const s = i;
                while (i < src.length && /[0-9]/.test(src[i])) i++;
                offset = Number(src.slice(s, i));
            }
            const opts = parseOptions(depth, type !== 'select' || inPlural);
            if (src[i] !== '}') err('expected }');
            i++;
            return type === 'select'
                ? { k: 'select', name, opts }
                : { k: 'plural', name, ordinal: type === 'selectordinal', offset, opts };
        }
        return err(`unknown argument type ${type}`);
    }

    const nodes = parseMessage(0, false, null);
    if (i < src.length) err('unexpected content');
    return nodes;
}

// ── Formatting ───────────────────────────────────────────────────────────────

export type IcuValue = string | number | Date | boolean | null | undefined;

const pluralRulesCache = new Map<string, Intl.PluralRules>();
const numberFmtCache = new Map<string, Intl.NumberFormat>();
const dateFmtCache = new Map<string, Intl.DateTimeFormat>();

function pluralRules(locale: string, ordinal: boolean): Intl.PluralRules {
    const key = `${locale}|${ordinal}`;
    let pr = pluralRulesCache.get(key);
    if (!pr) {
        try { pr = new Intl.PluralRules(locale, { type: ordinal ? 'ordinal' : 'cardinal' }); }
        catch { pr = new Intl.PluralRules('en', { type: ordinal ? 'ordinal' : 'cardinal' }); }
        pluralRulesCache.set(key, pr);
    }
    return pr;
}

export function numberFormat(locale: string, style?: string): Intl.NumberFormat {
    const key = `${locale}|${style ?? ''}`;
    let nf = numberFmtCache.get(key);
    if (!nf) {
        const opts: Intl.NumberFormatOptions =
            style === 'percent' ? { style: 'percent' }
            : style === 'integer' ? { maximumFractionDigits: 0 }
            : style === 'compact' ? { notation: 'compact' }
            : {};
        try { nf = new Intl.NumberFormat(locale, opts); } catch { nf = new Intl.NumberFormat('en', opts); }
        numberFmtCache.set(key, nf);
    }
    return nf;
}

function dateFormat(locale: string, style?: string): Intl.DateTimeFormat {
    const key = `${locale}|${style ?? ''}`;
    let df = dateFmtCache.get(key);
    if (!df) {
        const s = (style === 'short' || style === 'medium' || style === 'long' || style === 'full') ? style : 'medium';
        const opts: Intl.DateTimeFormatOptions = { dateStyle: s };
        try { df = new Intl.DateTimeFormat(locale, opts); } catch { df = new Intl.DateTimeFormat('en', opts); }
        dateFmtCache.set(key, df);
    }
    return df;
}

function toNumber(v: IcuValue): number {
    if (typeof v === 'number') return v;
    if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
    return NaN;
}

/** Rich output: plain strings plus whatever the tag handlers return. */
export type TagHandler<R> = (children: Array<string | R>) => R;

export interface FormatOptions<R> {
    locale: string;
    values?: Record<string, unknown>;
    tags?: Record<string, TagHandler<R> | undefined>;
    /** Called once per missing placeholder value (dev warning). */
    onMissing?: (name: string) => void;
}

/**
 * Format parsed nodes. Returns an array of strings and tag-handler results;
 * adjacent strings are merged. With no tag handlers a tag renders its
 * children (so a rich message still reads correctly through plain `t`).
 */
export function formatIcu<R = never>(nodes: IcuNode[], opts: FormatOptions<R>, pound?: string): Array<string | R> {
    const out: Array<string | R> = [];
    const push = (v: string | R) => {
        if (typeof v === 'string') {
            if (!v) return;
            const last = out[out.length - 1];
            if (typeof last === 'string') { out[out.length - 1] = last + v; return; }
        }
        out.push(v);
    };
    const values = opts.values ?? {};

    for (const n of nodes) {
        if (typeof n === 'string') { push(n); continue; }
        switch (n.k) {
            case 'pound':
                push(pound ?? '#');
                break;
            case 'arg': {
                const v = values[n.name];
                // A missing value keeps its {placeholder}: visible in testing, and lets a
                // caller fill it afterwards (eggPools.fillLine).
                if (v === undefined && !(n.name in values)) { opts.onMissing?.(n.name); push(`{${n.name}}`); break; }
                if (n.fmt === 'number') {
                    const num = toNumber(v as IcuValue);
                    push(Number.isNaN(num) ? String(v ?? '') : numberFormat(opts.locale, n.style).format(num));
                } else if (n.fmt === 'date') {
                    const d = v instanceof Date ? v : new Date(v as string | number);
                    push(Number.isNaN(d.getTime()) ? '' : dateFormat(opts.locale, n.style).format(d));
                } else if (typeof v === 'number') {
                    // A plain {n} prints the number as the code had it (ids, years, sizes like
                    // "1920×1080"); `{n, number}` and plural `#` are the locale-formatted forms.
                    push(String(v));
                } else if (v === null || v === undefined || typeof v === 'boolean') {
                    push(v == null ? '' : String(v));
                } else if (typeof v === 'string') {
                    push(v);
                } else {
                    // A rich value (a React node) passed straight through.
                    out.push(v as R);
                }
                break;
            }
            case 'plural': {
                const raw = toNumber(values[n.name] as IcuValue);
                if (!(n.name in values)) opts.onMissing?.(n.name);
                const num = Number.isNaN(raw) ? 0 : raw;
                const exact = n.opts[`=${num}`];
                const rel = num - n.offset;
                const branch = exact ?? n.opts[pluralRules(opts.locale, n.ordinal).select(rel)] ?? n.opts.other;
                const p = numberFormat(opts.locale).format(rel);
                for (const part of formatIcu(branch, opts, p)) push(part);
                break;
            }
            case 'select': {
                const v = values[n.name];
                if (!(n.name in values)) opts.onMissing?.(n.name);
                const key = v == null ? 'other' : String(v);
                const branch = Object.prototype.hasOwnProperty.call(n.opts, key) ? n.opts[key] : n.opts.other;
                for (const part of formatIcu(branch, opts, pound)) push(part);
                break;
            }
            case 'tag': {
                const handler = opts.tags?.[n.name];
                const children = n.children ? formatIcu(n.children, opts, pound) : [];
                if (handler) push(handler(children));
                else for (const part of children) push(part);
                break;
            }
        }
    }
    return out;
}

// ── Introspection (used by the catalog checks and the extractor) ────────────

export interface IcuShape {
    /** Placeholder names (plain args, plural/select subjects). */
    args: Set<string>;
    /** Tag names. */
    tags: Set<string>;
}

export function shapeOf(nodes: IcuNode[], shape: IcuShape = { args: new Set(), tags: new Set() }): IcuShape {
    for (const n of nodes) {
        if (typeof n === 'string') continue;
        if (n.k === 'arg') shape.args.add(n.name);
        else if (n.k === 'plural' || n.k === 'select') {
            shape.args.add(n.name);
            for (const b of Object.values(n.opts)) shapeOf(b, shape);
        } else if (n.k === 'tag') {
            shape.tags.add(n.name);
            if (n.children) shapeOf(n.children, shape);
        }
    }
    return shape;
}

/** Every literal text run in a message (for pseudo-localization and checks). */
export function mapText(nodes: IcuNode[], fn: (s: string) => string): IcuNode[] {
    return nodes.map(n => {
        if (typeof n === 'string') return fn(n);
        if (n.k === 'plural' || n.k === 'select') {
            const opts: Record<string, IcuNode[]> = {};
            for (const [k, v] of Object.entries(n.opts)) opts[k] = mapText(v, fn);
            return { ...n, opts };
        }
        if (n.k === 'tag') return { ...n, children: n.children ? mapText(n.children, fn) : null };
        return n;
    });
}
