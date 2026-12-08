/**
 * Source-text tests assert exact code snippets ("label: 'Retry'") against component
 * source. Since the renderer was internationalised, every user-visible string sits in
 * a translation wrapper: t('Retry'), i18n.t('Retry', { n }), msg('Retry'),
 * tDynamic(X). `enSource()` strips those wrappers back to the English literal so a
 * test keeps asserting WHAT the source says (the English message and the code around
 * it) regardless of HOW it is wrapped:
 *
 *   label: t('Retry')              -> label: 'Retry'
 *   label={t('Retry')}             -> label="Retry"
 *   <b>{t('Camera encoder')}</b>   -> <b>Camera encoder</b>
 *   const X = msg('Retry')         -> const X = 'Retry'
 *   tDynamic(X) / i18n.tDynamic(X) -> X
 *
 * ICU placeholder arguments are dropped (t('{n} files', { n }) -> '{n} files').
 */

function skipString(s: string, i: number): number {
    const q = s[i];
    let j = i + 1;
    while (j < s.length) {
        if (s[j] === '\\') { j += 2; continue; }
        if (s[j] === q) return j + 1;
        if (q === '`' && s[j] === '$' && s[j + 1] === '{') { j = skipBalanced(s, j + 1, '{', '}'); continue; }
        j++;
    }
    return j;
}

/** s[i] === open; returns the index just after the matching close. */
function skipBalanced(s: string, i: number, open: string, close: string): number {
    let depth = 0;
    let j = i;
    while (j < s.length) {
        const c = s[j];
        if (c === "'" || c === '"' || c === '`') { j = skipString(s, j); continue; }
        if (c === open) depth++;
        else if (c === close) { depth--; if (depth === 0) return j + 1; }
        j++;
    }
    return j;
}

const CALL = /(?<![\w$])(?:i18n\.)?(t|tx|msg|tDynamic)\(\s*/g;

function unwrapCalls(src: string): string {
    let out = '';
    let last = 0;
    CALL.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CALL.exec(src))) {
        const name = m[1];
        const argStart = m.index + m[0].length;
        const open = argStart - m[0].length + m[0].indexOf('(');
        let first: string;
        let end: number;
        if (name === 'tDynamic') {
            // first arg is an arbitrary expression: take it up to the matching close paren
            const close = skipBalanced(src, open, '(', ')');
            first = src.slice(argStart, close - 1).replace(/,\s*$/, '');
            end = close;
        } else {
            const q = src[argStart];
            if (q !== "'" && q !== '"' && q !== '`') continue;
            const litEnd = skipString(src, argStart);
            first = src.slice(argStart, litEnd);
            // t('Couldn\'t') -> 'Couldn't': tests match the English text, not the escaping
            if (q === "'") first = first.replace(/\\'/g, "'");
            end = skipBalanced(src, open, '(', ')');
        }
        out += src.slice(last, m.index) + unwrapCalls(first);
        last = end;
        CALL.lastIndex = end;
    }
    return out + src.slice(last);
}

export function enSource(src: string): string {
    let s = unwrapCalls(src);
    // lazy getters (module-level constants that must follow the language): get label() { return 'X'; } -> label: 'X'
    s = s.replace(/get (\w+)\(\) \{ return ([^;{}]*?);? \}/g, '$1: $2');
    // attribute: ={'Text'} -> ="Text" (only when the text has no quote/backslash)
    s = s.replace(/=\{'([^'"\\\n]*)'\}/g, '="$1"');
    // JSX child: >{'Text'}< or after a tag/newline -> bare text
    s = s.replace(/(>|\n\s*)\{'([^'\\\n{}]*)'\}/g, '$1$2');
    return s;
}

import { readFileSync } from 'node:fs';
/** readFileSync(path, 'utf8') with the translation wrappers stripped (see enSource). */
export function readEn(path: string | URL): string {
    return enSource(readFileSync(path, 'utf8'));
}
