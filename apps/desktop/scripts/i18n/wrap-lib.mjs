// The codemod core: finds user-visible strings in a TS/TSX file and returns
// the edits that route them through t()/tx(). Re-runnable: already-wrapped
// strings produce no edits, so after a merge you can run it again
// (`node scripts/i18n/wrap.mjs`) instead of resolving string conflicts by hand.
//
// The same collector drives the hardcoded-string test: a file with any
// pending edit fails it.
import ts from 'typescript';
import {
    TEXT_ATTRS, WEAK_TEXT_ATTRS, TEXT_PROPS, WEAK_TEXT_PROPS, TEXT_CALL_RE, TEXT_VAR_RE, TEXT_FN_RE,
    isNonText, isProse, looksLikeCode, jsxTextValue, decodeEntities, icuEscape, jsString,
} from './text.mjs';

const SKIP_ELEMENTS = new Set(['style', 'script', 'code', 'pre', 'svg', 'path', 'math', 'textarea']);
const INLINE_TAGS = new Set(['b', 'strong', 'i', 'em', 'a', 'span', 'code', 'kbd', 'u', 's', 'mark', 'sup', 'sub', 'br', 'abbr', 'q', 'cite', 'time', 'bdi', 'wbr']);
const INLINE_COMPONENT_RE = /^(\w*Link|Mono|Kbd|Key|Keycap|Code|Strong|Em|B|Mention|Highlight|Hl|Accent|Name|Brand|Bold|Emph|Inline\w*|Kw|Q|Tok|Token)$/;
const NO_TRANSLATE_CALLEE_RE = /^(console\.\w+|JSON\.\w+|require|import|t|tx|tDynamic|msg|describe|it|test|expect|log\w*|\w*Log|\w*Logger|debug\w*|\w*Debug|trace\w*|warnOnce|invariant|assert\w*|fetch|axios(\.\w+)?|api\.\w+|\w+\.(get|post|put|patch|delete|request)|new URL|URL|encodeURIComponent|decodeURIComponent|querySelector\w*|\w+\.querySelector\w*|getElementById|\w+\.getElementById|addEventListener|\w+\.addEventListener|removeEventListener|\w+\.removeEventListener|dispatchEvent|\w+\.dispatchEvent|CustomEvent|new CustomEvent|setItem|getItem|removeItem|\w+\.(setItem|getItem|removeItem)|matchMedia|\w+\.matchMedia|setAttribute|\w+\.setAttribute|getAttribute|\w+\.getAttribute|\w+\.classList\.\w+|\w+\.startsWith|\w+\.endsWith|\w+\.includes|\w+\.split|\w+\.replace|\w+\.replaceAll|\w+\.match|\w+\.test|\w+\.indexOf|\w+\.emit|emit|send|\w+\.send|postMessage|\w+\.postMessage|track\w*|\w+\.track\w*|invoke|\w+\.invoke|Symbol|Error|new Error|TypeError|new TypeError|RangeError|new RangeError|[A-Z]\w*Error|new [A-Z]\w*Error|playSound|\w+\.playSound|structuredClone|Intl\.\w+|new Intl\.\w+|toLocale\w*|\w+\.toLocale\w*|createElement|\w+\.createElement|navigate|\w+\.navigate|setPane|setTab|setView|setMode|setStep|setPhase|setStage|setKind|setScreen|setActive\w*|setSelected\w*|setSort\w*|setFilter\w*|open\w*Pane|electronAPI\.\w+|window\.electronAPI\.\w+|\w+\.electronAPI\.\w+)$/;

/** Is `node` inside a position whose strings must never be touched? */
function inNoTranslateContext(node) {
    for (let p = node.parent; p; p = p.parent) {
        if (ts.isCallExpression(p) || ts.isNewExpression(p)) {
            const callee = calleeName(p);
            if (callee && NO_TRANSLATE_CALLEE_RE.test(callee)) return true;
        }
        if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isTypeNode(p) || ts.isEnumMember(p) || ts.isCaseClause(p)) return true;
        if (ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.InKeyword, ts.SyntaxKind.InstanceOfKeyword].includes(p.operatorToken.kind)) return true;
        if (ts.isElementAccessExpression(p) && p.argumentExpression && containsNode(p.argumentExpression, node)) return true;
        if (ts.isJsxAttribute(p)) {
            const n = attrName(p);
            if (n === 'style' || n === 'className' || n === 'class' || n === 'key' || n === 'id' || n.startsWith('data-')) return true;
        }
        if (ts.isFunctionLike(p) || ts.isSourceFile(p)) break;
    }
    return false;
}

function containsNode(outer, inner) {
    return inner.pos >= outer.pos && inner.end <= outer.end;
}

function calleeName(call) {
    const e = call.expression;
    const prefix = ts.isNewExpression(call) ? 'new ' : '';
    if (ts.isIdentifier(e)) return prefix + e.text;
    if (ts.isPropertyAccessExpression(e)) {
        const parts = [];
        let cur = e;
        while (ts.isPropertyAccessExpression(cur)) { parts.unshift(cur.name.text); cur = cur.expression; }
        if (ts.isIdentifier(cur)) parts.unshift(cur.text);
        else if (cur.kind === ts.SyntaxKind.ThisKeyword) parts.unshift('this');
        else parts.unshift('_');
        // keep the last two segments: "window.electronAPI.foo" → also matches "electronAPI.foo"
        const full = parts.join('.');
        return prefix + (NO_TRANSLATE_CALLEE_RE.test(prefix + full) ? full : parts.slice(-2).join('.'));
    }
    return null;
}

function attrName(attr) {
    const n = attr.name;
    return ts.isIdentifier(n) ? n.text : n.getText();
}

function tagName(el) {
    const t = ts.isJsxElement(el) ? el.openingElement.tagName : el.tagName;
    return t.getText();
}

function hasIgnoreComment(sf, node) {
    const text = sf.text;
    const lineStart = text.lastIndexOf('\n', node.getStart(sf)) + 1;
    const prevLineStart = text.lastIndexOf('\n', lineStart - 2) + 1;
    const window = text.slice(prevLineStart, text.indexOf('\n', node.getStart(sf)) === -1 ? text.length : text.indexOf('\n', node.getStart(sf)));
    return /i18n-ignore(?!-file)/.test(window);
}

function isStringish(e) {
    return ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e);
}

function unparen(e) {
    while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression?.(e) || ts.isNonNullExpression(e))) e = e.expression;
    return e;
}

/** Already a translation call? (`t(…)`, or `i18n.t(…)` in files where `t` is a local name) */
function isTCall(e) {
    e = unparen(e);
    if (!e || !ts.isCallExpression(e)) return false;
    const c = e.expression;
    if (ts.isIdentifier(c)) return ['t', 'tx', 'tDynamic', 'msg'].includes(c.text);
    return ts.isPropertyAccessExpression(c) && ts.isIdentifier(c.expression) && c.expression.text === 'i18n' && ['t', 'tx', 'tDynamic', 'msg'].includes(c.name.text);
}

/** Does the file declare its own `t` / `tx` (a parameter, variable, …)? Then calls go through `i18n.t`. */
export function shadowsT(sf) {
    let found = false;
    const isOurImport = (n) => {
        for (let p = n.parent; p; p = p.parent) if (ts.isImportDeclaration(p)) return /\/i18n(\/index)?$/.test(p.moduleSpecifier.text);
        return false;
    };
    (function v(n) {
        if (found) return;
        const name = (ts.isParameter(n) || ts.isVariableDeclaration(n) || ts.isBindingElement(n) || ts.isFunctionDeclaration(n) || ts.isImportSpecifier(n) || ts.isNamespaceImport(n) || ts.isImportClause(n) || ts.isClassDeclaration(n)) ? n.name : null;
        if (name && ts.isIdentifier(name) && (name.text === 't' || name.text === 'tx') && !isOurImport(n)) { found = true; return; }
        ts.forEachChild(n, v);
    })(sf);
    return found;
}

function insideTCall(node) {
    for (let p = node.parent; p; p = p.parent) {
        if (isTCall(p)) return true;
        if (ts.isFunctionLike(p) || ts.isSourceFile(p)) return false;
    }
    return false;
}

function isModuleLevel(node) {
    for (let p = node.parent; p; p = p.parent) {
        if (ts.isFunctionLike(p) || ts.isClassLike(p)) return false;
        if (ts.isSourceFile(p)) return true;
    }
    return true;
}

// ── Placeholder names ────────────────────────────────────────────────────────

class Names {
    constructor() { this.byExpr = new Map(); this.used = new Set(); this.entries = []; }
    add(expr, hint) {
        const key = expr.getText();
        if (this.byExpr.has(key)) return this.byExpr.get(key);
        let base = hint ?? nameFor(expr);
        base = base.replace(/[^A-Za-z0-9_]/g, '') || 'value';
        if (/^\d/.test(base)) base = `v${base}`;
        let name = base;
        for (let i = 2; this.used.has(name); i++) name = `${base}${i}`;
        this.used.add(name);
        this.byExpr.set(key, name);
        this.entries.push([name, key, expr]);
        return name;
    }
}

function nameFor(expr) {
    expr = unparen(expr);
    if (ts.isIdentifier(expr)) return expr.text;
    if (ts.isPropertyAccessExpression(expr)) {
        const n = expr.name.text;
        if (n === 'length' || n === 'size') return 'count';
        if (/^(name|title|label|text|value)$/.test(n) && ts.isPropertyAccessExpression(expr.expression)) return expr.expression.name.text + n[0].toUpperCase() + n.slice(1);
        if (/^(name|title|label|text|value)$/.test(n) && ts.isIdentifier(expr.expression)) return expr.expression.text + n[0].toUpperCase() + n.slice(1);
        return n;
    }
    if (ts.isCallExpression(expr)) {
        if (ts.isPropertyAccessExpression(expr.expression) && /^(toLowerCase|toUpperCase|toLocaleLowerCase|toLocaleUpperCase|trim|trimStart|trimEnd|toString|toFixed|toLocaleString|join|slice|padStart|padEnd)$/.test(expr.expression.name.text)) {
            return nameFor(expr.expression.expression);
        }
        const callee = ts.isIdentifier(expr.expression) ? expr.expression.text : ts.isPropertyAccessExpression(expr.expression) ? expr.expression.name.text : '';
        if (/(label|name|text|title|string|desc|word|phrase)s?$/i.test(callee)) {
            return callee.replace(/^(format|fmt|get|to|render|describe|human)(?=[A-Z])/, '').replace(/^./, m => m.toLowerCase());
        }
        const a = expr.arguments[0];
        if (a && (ts.isIdentifier(a) || ts.isPropertyAccessExpression(a))) {
            const inner = nameFor(a);
            if (inner !== 'value') return inner;
        }
        const c = expr.expression;
        const cn = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : 'value';
        return cn.replace(/^(format|fmt|get|to|render|describe|human)(?=[A-Z])/, '').replace(/^./, m => m.toLowerCase()) || 'value';
    }
    if (ts.isElementAccessExpression(expr)) {
        const base = unparen(expr.expression);
        const idx = unparen(expr.argumentExpression);
        const bn = ts.isIdentifier(base) ? base.text : ts.isPropertyAccessExpression(base) ? base.name.text : 'value';
        return ts.isNumericLiteral(idx) ? `${bn.replace(/s$/, '')}${Number(idx.text) + 1}` : bn.replace(/s$/, '');
    }
    if (ts.isNumericLiteral(expr)) return 'n';
    if (ts.isBinaryExpression(expr)) return 'count';
    if (ts.isTemplateExpression(expr)) return 'text';
    return 'value';
}

// ── String expressions → messages ────────────────────────────────────────────

/** Plural condition `X === 1` etc. → { subject, oneIsTrue } */
function pluralCondition(cond) {
    cond = unparen(cond);
    if (!ts.isBinaryExpression(cond)) return null;
    const op = cond.operatorToken.kind;
    const K = ts.SyntaxKind;
    let subject = cond.left;
    let lit = cond.right;
    let flipped = false;
    if (ts.isNumericLiteral(unparen(cond.left))) { subject = cond.right; lit = cond.left; flipped = true; }
    lit = unparen(lit);
    if (!ts.isNumericLiteral(lit)) return null;
    const v = Number(lit.text);
    if (!flipped) {
        if ((op === K.EqualsEqualsEqualsToken || op === K.EqualsEqualsToken) && v === 1) return { subject, oneIsTrue: true };
        if ((op === K.ExclamationEqualsEqualsToken || op === K.ExclamationEqualsToken) && v === 1) return { subject, oneIsTrue: false };
        if (op === K.GreaterThanToken && v === 1) return { subject, oneIsTrue: false };
        if (op === K.GreaterThanEqualsToken && v === 2) return { subject, oneIsTrue: false };
        if (op === K.LessThanToken && v === 2) return { subject, oneIsTrue: true };
        if (op === K.LessThanEqualsToken && v === 1) return { subject, oneIsTrue: true };
    } else {
        if ((op === K.EqualsEqualsEqualsToken || op === K.EqualsEqualsToken) && v === 1) return { subject, oneIsTrue: true };
        if ((op === K.ExclamationEqualsEqualsToken || op === K.ExclamationEqualsToken) && v === 1) return { subject, oneIsTrue: false };
    }
    return null;
}

/**
 * A "piece" list is the flattened content of one message: literal text,
 * placeholders, plural/choice points and rich tags.
 *   { k:'text', s } | { k:'val', expr } | { k:'cond', cond, a:[pieces], b:[pieces] } | { k:'tag', name, open, close, children:[pieces] } | { k:'void', name, src }
 */
function stringPieces(expr) {
    expr = unparen(expr);
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return [{ k: 'text', s: expr.text }];
    if (ts.isTemplateExpression(expr)) {
        const out = [{ k: 'text', s: expr.head.text }];
        for (const span of expr.templateSpans) {
            out.push(...exprPieces(span.expression));
            out.push({ k: 'text', s: span.literal.text });
        }
        return out;
    }
    return null;
}

/** A value inside a message: a nested string, a choice, or a placeholder. */
function exprPieces(e) {
    const u = unparen(e);
    const s = stringPieces(u);
    if (s) return s;
    if (ts.isConditionalExpression(u)) {
        const a = stringPieces(u.whenTrue) ?? (isEmptyish(u.whenTrue) ? [] : null);
        const b = stringPieces(u.whenFalse) ?? (isEmptyish(u.whenFalse) ? [] : null);
        if (a && b) return [{ k: 'cond', cond: u.condition, a, b }];
    }
    return [{ k: 'val', expr: u }];
}

function isEmptyish(e) {
    e = unparen(e);
    return e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === 'undefined') || e.kind === ts.SyntaxKind.FalseKeyword;
}

function piecesHaveProse(pieces) {
    // Placeholders read as "0" so "{n} members" is prose but "UTC{sign}{h}:{m}" is not.
    const withVals = flatText(pieces, '0');
    const literal = flatText(pieces, '');
    if (!/\p{L}{2,}/u.test(literal)) return false;
    return isProse(withVals) || (!isNonText(withVals) && !looksLikeCode(literal) && /\s/.test(withVals.trim()) && /\p{L}{2,}/u.test(withVals));
}

function flatText(pieces, val = ' ') {
    let s = '';
    for (const p of pieces) {
        if (p.k === 'text') s += p.s;
        else if (p.k === 'val' || p.k === 'void') s += val;
        else if (p.k === 'cond') s += flatText(p.a, val) + ' ' + flatText(p.b, val);
        else if (p.k === 'tag') s += flatText(p.children, val);
    }
    return s;
}

/**
 * Build the message(s) for a piece list. Returns an expression source string
 * (`t('…', {…})`, `tx(…)`, or a ternary of those).
 */
function buildMessage(pieces, opts = {}) {
    const names = new Names();
    const tags = [];
    const usedTagNames = new Set();

    // 1. Choose the plural subject (first plural-like cond) and expand other conds.
    //    Conds nest (a choice inside a template inside a choice); the same condition
    //    text is ONE choice wherever it appears (never "code" true here, false there).
    const conds = [];
    (function findConds(ps) {
        for (const p of ps) {
            if (p.k === 'cond') { conds.push(p); findConds(p.a); findConds(p.b); }
            if (p.k === 'tag') findConds(p.children);
        }
    })(pieces);
    let pluralSubject = null;
    for (const c of conds) {
        const pc = pluralCondition(c.cond);
        if (pc) { pluralSubject = pc.subject; break; }
    }
    const isPluralCond = (c) => pluralSubject && pluralCondition(c.cond) && pluralCondition(c.cond).subject.getText() === pluralSubject.getText();
    const condKeys = [...new Set(conds.filter(c => !isPluralCond(c)).map(c => c.cond.getText()))];

    if (condKeys.length > 2) {
        // Too many independent choices for whole-sentence expansion: each choice becomes its own value.
        for (const c of conds) if (!isPluralCond(c)) { c.k = 'val'; c.expr = c.cond.parent; }
    }
    const expandable = condKeys.length > 2 ? [] : condKeys;

    // 2. Render one variant (all expandable conds fixed) to ICU text.
    const render = (ps, choices, pluralBranch) => {
        let out = '';
        for (const p of ps) {
            if (p.k === 'text') out += icuEscape(p.s, pluralBranch != null);
            else if (p.k === 'val') {
                if (pluralBranch != null && p.expr.getText() === pluralSubject.getText()) { out += '#'; continue; }
                out += `{${names.add(p.expr)}}`;
            } else if (p.k === 'cond') {
                const pc = pluralSubject && pluralCondition(p.cond);
                if (pc && pc.subject.getText() === pluralSubject.getText()) {
                    // (pluralBranch null: both branches render alike here, so either will do.)
                    const takeA = pluralBranch == null ? !pc.oneIsTrue : pluralBranch === 'one' ? pc.oneIsTrue : !pc.oneIsTrue;
                    out += render(takeA ? p.a : p.b, choices, pluralBranch);
                } else {
                    const choice = choices.get(p.cond.getText());
                    out += render(choice ? p.a : p.b, choices, pluralBranch);
                }
            } else if (p.k === 'tag') {
                out += `<${p.name}>${render(p.children, choices, pluralBranch)}</${p.name}>`;
            } else if (p.k === 'void') {
                out += `<${p.name}/>`;
            }
        }
        return out;
    };

    // Tag names (stable per build).
    (function nameTags(ps) {
        for (const p of ps) {
            if (p.k === 'tag' || p.k === 'void') {
                let n = p.base;
                for (let i = 2; usedTagNames.has(n); i++) n = `${p.base}${i}`;
                usedTagNames.add(n);
                p.name = n;
                tags.push(p);
                if (p.k === 'tag') nameTags(p.children);
            }
        }
    })(pieces);

    const variant = (choices) => {
        if (pluralSubject) {
            const one = render(pieces, choices, 'one');
            const other = render(pieces, choices, 'other');
            // The count only matters inside a branch this variant did not take: no plural
            // (and no count value, which may not even exist on this branch).
            if (one === other) return render(pieces, choices, null);
            const subj = names.add(pluralSubject, nameFor(pluralSubject) === 'value' ? 'count' : undefined);
            return `{${subj}, plural, one {${one}} other {${other}}}`;
        }
        return render(pieces, choices, null);
    };

    const fn = tags.length || opts.rich ? 'tx' : 't';
    const call = (choices) => {
        const message = variant(choices);
        // Only the values THIS variant uses: a value from the other branch of a
        // choice may not even be valid here (narrowing), let alone needed.
        const used = new Set([...message.matchAll(/\{\s*([A-Za-z0-9_]+)\s*[,}]/g)].map(m => m[1]));
        const usedTags = new Set([...message.matchAll(/<([A-Za-z0-9_-]+)\/?>/g)].map(m => m[1]));
        const vals = [];
        for (const [name, src, expr] of names.entries) {
            if (!used.has(name)) continue;
            const plain = ts.isIdentifier(unparen(expr)) && unparen(expr).text === name;
            vals.push(plain ? name : `${name}: ${src}`);
        }
        const tagVals = [];
        for (const tg of tags) {
            if (!usedTags.has(tg.name)) continue;
            if (tg.k === 'tag') tagVals.push(`${tg.name}: (chunks) => ${tg.open}{chunks}${tg.close}`);
            else tagVals.push(`${tg.name}: () => ${tg.src}`);
        }
        if (message === '') return "''"; // a choice whose branch is empty: nothing to translate
        const f = opts.alias ? `${opts.alias}.${fn}` : fn;
        if (fn === 'tx') return `${f}(${jsString(message)}, ${vals.length ? `{ ${vals.join(', ')} }` : 'undefined'}${tagVals.length ? `, { ${tagVals.join(', ')} }` : ''})`;
        return `${f}(${jsString(message)}${vals.length ? `, { ${vals.join(', ')} }` : ''})`;
    };

    if (expandable.length === 0) return call(new Map());
    if (expandable.length === 1) {
        const [c] = expandable;
        const a = call(new Map([[c, true]]));
        const b = call(new Map([[c, false]]));
        return a === b ? a : `(${c} ? ${a} : ${b})`;
    }
    const [c1, c2] = expandable;
    const v = (x, y) => call(new Map([[c1, x], [c2, y]]));
    // A choice nested inside one branch of the other only matters there: collapse duplicates.
    const tt = v(true, true), tf = v(true, false), ft = v(false, true), ff = v(false, false);
    const left = tt === tf ? tt : `(${c2} ? ${tt} : ${tf})`;
    const right = ft === ff ? ft : `(${c2} ? ${ft} : ${ff})`;
    return left === right ? left : `(${c1} ? ${left} : ${right})`;
}

/** Trim leading/trailing whitespace from a piece list; returns [lead, pieces, trail]. */
function trimPieces(pieces) {
    const ps = pieces.map(p => ({ ...p }));
    let lead = '';
    let trail = '';
    while (ps.length && ps[0].k === 'text') {
        const m = ps[0].s.match(/^\s+/);
        if (m) { lead += m[0]; ps[0].s = ps[0].s.slice(m[0].length); }
        if (!ps[0].s) { ps.shift(); continue; }
        break;
    }
    while (ps.length && ps[ps.length - 1].k === 'text') {
        const last = ps[ps.length - 1];
        const m = last.s.match(/\s+$/);
        if (m) { trail = m[0] + trail; last.s = last.s.slice(0, -m[0].length); }
        if (!last.s) { ps.pop(); continue; }
        break;
    }
    return [lead, ps, trail];
}

// ── The collector ────────────────────────────────────────────────────────────

/**
 * @returns {{ edits: Array<{start:number,end:number,text:string,why:string,line:number}>, uses: Set<string> }}
 */
export function collectEdits(sf, { checkOnly = false } = {}) {
    const edits = [];
    const uses = new Set();
    const text = sf.text;
    if (/i18n-ignore-file/.test(text.slice(0, 2000))) return { edits, uses };
    const alias = shadowsT(sf) ? 'i18n' : null;
    const bm = (pieces, o = {}) => buildMessage(pieces, { ...o, alias });

    const add = (start, end, repl, why, node) => {
        edits.push({ start, end, text: repl, why, line: sf.getLineAndCharacterOfPosition(start).line + 1, node });
    };

    const ignored = (node) => hasIgnoreComment(sf, node);

    /** Wrap a string-valued expression in place (attr / prop / arg / return position). */
    const wrapExpr = (expr, why, { weak = false, getterFor = null } = {}) => {
        const u = unparen(expr);
        if (!u || isTCall(u) || insideTCall(u)) return false;
        if (ts.isConditionalExpression(u)) {
            const pa = stringPieces(u.whenTrue);
            const pb = stringPieces(u.whenFalse);
            // Plural ternary as a whole value: n === 1 ? 'member' : 'members'
            if (pa && pb && pluralCondition(u.condition) && (piecesHaveProse(pa) || piecesHaveProse(pb))) {
                const pieces = [{ k: 'cond', cond: u.condition, a: pa, b: pb }];
                add(u.getStart(sf), u.end, bm(pieces), why, u);
                return true;
            }
            let any = false;
            any = wrapExpr(u.whenTrue, why, { weak }) || any;
            any = wrapExpr(u.whenFalse, why, { weak }) || any;
            return any;
        }
        if (ts.isBinaryExpression(u) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(u.operatorToken.kind)) {
            return wrapExpr(u.right, why, { weak });
        }
        const pieces = stringPieces(u);
        if (!pieces) return false;
        const flat = flatText(pieces);
        if (isNonText(flat)) return false;
        if (weak ? !piecesHaveProse(pieces) : (looksLikeCode(flat) && !piecesHaveProse(pieces))) return false;
        if (ignored(u) || inNoTranslateContext(u)) return false;
        const [lead, inner, trail] = trimPieces(pieces);
        let call = bm(inner);
        if (lead || trail) call = `${lead ? jsString(lead) + ' + ' : ''}${call}${trail ? ' + ' + jsString(trail) : ''}`;
        if (getterFor) {
            add(getterFor.getStart(sf), getterFor.end, `get ${getterFor.name.getText()}() { return ${call}; }`, why, u);
        } else {
            add(u.getStart(sf), u.end, call, why, u);
        }
        return true;
    };

    // ── JSX children ────────────────────────────────────────────────────────
    const classifyChild = (c) => {
        if (ts.isJsxText(c)) {
            const v = jsxTextValue(c.text);
            if (!v) return { k: 'ws', node: c };
            if (!/\S/.test(v)) return { k: 'text', node: c, s: v, blank: true };
            return { k: 'text', node: c, s: v };
        }
        if (ts.isJsxExpression(c)) {
            if (!c.expression) return { k: 'ws', node: c }; // {/* comment */}
            const e = unparen(c.expression);
            if (isTCall(e)) return { k: 'done', node: c };
            const sp = stringPieces(e);
            if (sp) return { k: 'str', node: c, pieces: sp };
            if (ts.isConditionalExpression(e)) {
                const a = stringPieces(e.whenTrue) ?? (isEmptyish(e.whenTrue) ? [] : null);
                const b = stringPieces(e.whenFalse) ?? (isEmptyish(e.whenFalse) ? [] : null);
                if (a && b) return { k: 'str', node: c, pieces: [{ k: 'cond', cond: e.condition, a, b }] };
                return { k: 'other', node: c };
            }
            const arith = ts.isBinaryExpression(e) && [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken].includes(e.operatorToken.kind) && !containsJsx(e) && !stringPieces(unparen(e.left)) && !stringPieces(unparen(e.right));
            if (arith || ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isNumericLiteral(e)
                || (ts.isCallExpression(e) && !/\.map$|\.filter$|\.flatMap$/.test(e.expression.getText()) && !containsJsx(e))) {
                return { k: 'val', node: c, expr: e };
            }
            return { k: 'other', node: c };
        }
        if (ts.isJsxSelfClosingElement(c)) {
            const name = c.tagName.getText();
            if (name === 'br' || name === 'wbr' || INLINE_COMPONENT_RE.test(name)) return { k: 'void', node: c, name };
            return { k: 'other', node: c };
        }
        if (ts.isJsxElement(c)) {
            const name = tagName(c);
            if ((INLINE_TAGS.has(name) || INLINE_COMPONENT_RE.test(name)) && !SKIP_ELEMENTS.has(name)) {
                const inner = c.children.map(classifyChild);
                if (inner.every(x => x.k === 'text' || x.k === 'ws' || x.k === 'str' || x.k === 'val')) return { k: 'inline', node: c, name, inner };
            }
            return { k: 'other', node: c };
        }
        return { k: 'other', node: c };
    };

    const childPieces = (items) => {
        const out = [];
        for (const it of items) {
            if (it.k === 'text') out.push({ k: 'text', s: it.s });
            else if (it.k === 'str') out.push(...it.pieces);
            else if (it.k === 'val') out.push({ k: 'val', expr: it.expr });
            else if (it.k === 'void') out.push({ k: 'void', base: it.name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'x', src: it.node.getText(sf) });
            else if (it.k === 'inline') {
                const el = it.node;
                out.push({
                    k: 'tag',
                    base: it.name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'x',
                    open: el.openingElement.getText(sf),
                    close: el.closingElement.getText(sf),
                    children: childPieces(it.inner.filter(x => x.k !== 'ws')),
                });
            }
        }
        return out;
    };

    const handleChildren = (parentEl) => {
        const name = ts.isJsxElement(parentEl) ? tagName(parentEl) : '';
        if (SKIP_ELEMENTS.has(name)) return;
        if (ts.isJsxElement(parentEl) && parentEl.openingElement.attributes.properties.some(a => ts.isJsxAttribute(a) && (attrName(a) === 'translate' || attrName(a) === 'data-i18n-skip'))) return;
        const items = parentEl.children.map(classifyChild);
        // Split into runs at `other`.
        const runs = [];
        let cur = [];
        for (const it of items) {
            if (it.k === 'other' || it.k === 'done') { if (cur.length) runs.push(cur); cur = []; }
            else cur.push(it);
        }
        if (cur.length) runs.push(cur);
        for (let run of runs) {
            // Drop whitespace/comment-only items and standalone elements (icons) at the ends.
            // A VALUE at an end stays in the sentence: "{name}'s moderators" is one message,
            // never "{name}" + "'s moderators" (a fragment no language can translate).
            const isTexty = (x) => x.k === 'text' && !x.blank || x.k === 'str' || x.k === 'inline';
            const keepAtEnd = (x) => isTexty(x) || x.k === 'val';
            while (run.length && !keepAtEnd(run[0])) run = run.slice(1);
            while (run.length && !keepAtEnd(run[run.length - 1])) run = run.slice(0, -1);
            if (!run.length) continue;
            // Only inline elements side by side (<b>Title</b><span>Body</span>) are separate
            // blocks, not one sentence: each element's own children are handled on their own.
            if (!run.some(x => (x.k === 'text' && !x.blank) || x.k === 'str')) continue;
            const pieces = childPieces(run.filter(x => x.k !== 'ws'));
            const flat = flatText(pieces);
            if (isNonText(flat)) continue;
            // A lone string expression that is code-like (e.g. {'·'}) stays.
            if (run.length === 1 && run[0].k === 'str' && !piecesHaveProse(pieces) && looksLikeCode(flat)) continue;
            if (run.some(x => ignored(x.node))) continue;
            // A single string child with a plural/choice that is only one word may still be text: fine.
            const [lead, inner, trail] = trimPieces(pieces);
            if (!inner.length) continue;
            const call = bm(inner);
            const start = run[0].node.getStart(sf);
            const end = run[run.length - 1].node.end;
            const sp = (s) => (s ? "{' '}" : '');
            add(start, end, `${sp(lead)}{${call}}${sp(trail)}`, 'jsx-text', run[0].node);
        }
    };

    function containsJsx(n) {
        let found = false;
        (function v(x) { if (found) return; if (ts.isJsxElement(x) || ts.isJsxSelfClosingElement(x) || ts.isJsxFragment(x)) { found = true; return; } ts.forEachChild(x, v); })(n);
        return found;
    }

    // ── Visitor ─────────────────────────────────────────────────────────────
    const visit = (node) => {
        if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
            handleChildren(node);
        }

        if (ts.isJsxAttribute(node) && node.initializer) {
            const name = attrName(node);
            if (TEXT_ATTRS.has(name) && !ignored(node)) {
                const weak = WEAK_TEXT_ATTRS.has(name);
                const init = node.initializer;
                if (ts.isStringLiteral(init)) {
                    const v = decodeEntities(init.text);
                    if (!isNonText(v) && (weak ? isProse(v) : !looksLikeCode(v) || isProse(v))) {
                        const [lead, inner, trail] = trimPieces([{ k: 'text', s: v }]);
                        let call = bm(inner);
                        if (lead || trail) call = `${lead ? jsString(lead) + ' + ' : ''}${call}${trail ? ' + ' + jsString(trail) : ''}`;
                        add(init.getStart(sf), init.end, `{${call}}`, `attr:${name}`, init);
                    }
                } else if (ts.isJsxExpression(init) && init.expression) {
                    wrapExpr(init.expression, `attr:${name}`, { weak });
                }
            }
        }

        if (ts.isPropertyAssignment(node) && !ignored(node)) {
            const key = ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : null;
            if (key && TEXT_PROPS.has(key) && !inNoTranslateContext(node.initializer)) {
                const weak = WEAK_TEXT_PROPS.has(key);
                const moduleLevel = isModuleLevel(node);
                const u = unparen(node.initializer);
                if (moduleLevel) {
                    if (stringPieces(u) && !isTCall(u)) wrapExpr(u, `prop:${key}`, { weak, getterFor: node });
                    else if (ts.isConditionalExpression(u) || ts.isBinaryExpression(u)) {
                        // rare at module level; leave for review
                    }
                } else {
                    wrapExpr(u, `prop:${key}`, { weak });
                }
            }
        }

        if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.arguments?.length) {
            const cn = calleeName(node);
            const last = cn ? cn.split('.').pop() : null;
            if (last && TEXT_CALL_RE.test(last) && !ignored(node)) {
                wrapExpr(node.arguments[0], `call:${last}`, { weak: !/^(alert|confirm|announce\w*|showToast|toast|notify|pushToast)$/.test(last) && !/(Error|Err|Message|Msg|Notice|Hint|Toast|Banner|Warning|Warn|Info|Problem)$/.test(last) });
            }
        }

        // Any other call: a SENTENCE argument (capitalised, several words) is copy, e.g.
        // radio('Delete category only', …). Single words and lower-case strings are left alone
        // (ids, keys, CSS) — those need a text-ish callee or prop name to be wrapped.
        if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.arguments?.length && !ignored(node)) {
            const cn = calleeName(node);
            const last = cn ? cn.split('.').pop() : null;
            if (!(last && TEXT_CALL_RE.test(last)) && !(cn && NO_TRANSLATE_CALLEE_RE.test(cn))) {
                for (const a of node.arguments) {
                    const u = unparen(a);
                    const pieces = stringPieces(u);
                    if (!pieces) continue;
                    const lit = flatText(pieces, '0').trim();
                    if (/^\p{Lu}/u.test(lit) && lit.split(/\s+/).length >= 3 && piecesHaveProse(pieces) && !looksLikeCode(flatText(pieces, ''))) {
                        wrapExpr(u, `arg:${last ?? '?'}`, { weak: true });
                    }
                }
            }
        }

        if (ts.isReturnStatement(node) && node.expression && !ignored(node)) {
            const fn = enclosingFunctionName(node);
            if (fn && (TEXT_FN_RE.test(fn) || /^[A-Z]/.test(fn))) wrapExpr(node.expression, `return:${fn}`, { weak: true });
        }

        if (ts.isArrowFunction(node) && !ts.isBlock(node.body) && !ignored(node)) {
            const fn = arrowName(node);
            if (fn && TEXT_FN_RE.test(fn)) wrapExpr(node.body, `arrow:${fn}`, { weak: true });
        }

        if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name) && !ignored(node)) {
            if (TEXT_VAR_RE.test(node.name.text) && !isModuleLevel(node)) {
                wrapExpr(node.initializer, `var:${node.name.text}`, { weak: true });
            }
            // const noun = isSub ? 'sub-category' : 'category' — single English words that end up
            // inside a sentence ({noun}); a lower-case word is copy when the variable says so.
            if (/(noun|word|thing)s?$/i.test(node.name.text) && !node.type && !isModuleLevel(node)) {
                const u = unparen(node.initializer);
                const branches = ts.isConditionalExpression(u) ? [u.whenTrue, u.whenFalse] : [u];
                for (const b of branches) {
                    const bu = unparen(b);
                    if ((ts.isStringLiteral(bu) || ts.isNoSubstitutionTemplateLiteral(bu)) && /^[\p{L} -]{3,}$/u.test(bu.text) && !isTCall(bu) && !insideTCall(bu)) {
                        add(bu.getStart(sf), bu.end, alias ? `i18n.t(${jsString(icuEscape(bu.text))})` : `t(${jsString(icuEscape(bu.text))})`, `word:${node.name.text}`, bu);
                    }
                }
            }
            // Module-level label maps: const STATUS_LABELS = { online: 'Online', … }
            const init = unparen(node.initializer);
            if (isModuleLevel(node) && ts.isObjectLiteralExpression(init) && /(LABELS?|TEXTS?|TITLES?|COPY|NAMES|DESCRIPTIONS?|HINTS?|MESSAGES?|WORDS?|PHRASES?|CAPTIONS?|TOOLTIPS?|BLURBS?|SUMMARIES|SUMMARY|VERBS?|NOUNS?|PLACEHOLDERS?|HEADINGS?)$/i.test(node.name.text)) {
                for (const p of init.properties) {
                    if (ts.isPropertyAssignment(p) && stringPieces(unparen(p.initializer)) && !TEXT_PROPS.has(p.name.getText().replace(/['"]/g, ''))) {
                        wrapExpr(p.initializer, `map:${node.name.text}`, { weak: false, getterFor: p });
                    }
                }
            }
        }

        // Strings directly inside JSX child expressions beyond the run logic: {x && 'Text'}
        if (ts.isJsxExpression(node) && node.expression && ts.isJsxElement(node.parent) || ts.isJsxExpression(node) && node.expression && ts.isJsxFragment(node.parent)) {
            const e = unparen(node.expression);
            if (ts.isBinaryExpression(e) || ts.isConditionalExpression(e)) {
                // Only the branch strings that the run logic did not take (it takes pure string ternaries).
                if (!(ts.isConditionalExpression(e) && stringPieces(e.whenTrue) && stringPieces(e.whenFalse))) wrapExpr(e, 'jsx-expr', { weak: true });
            }
        }

        ts.forEachChild(node, visit);
    };

    visit(sf);
    // Keep the outermost of overlapping edits; nested ones are picked up next pass.
    edits.sort((a, b) => a.start - b.start || b.end - a.end);
    const kept = [];
    let lastEnd = -1;
    for (const e of edits) {
        if (e.start < lastEnd) continue;
        kept.push(e);
        lastEnd = e.end;
    }
    for (const e of kept) {
        if (alias) { if (/\bi18n\.tx?\(/.test(e.text)) uses.add('i18n'); }
        else {
            if (/(^|[^.\w])tx\(/.test(e.text)) uses.add('tx');
            if (/(^|[^.\w])t\(/.test(e.text)) uses.add('t');
        }
    }
    return { edits: kept, uses };
}

function enclosingFunctionName(node) {
    for (let p = node.parent; p; p = p.parent) {
        if (ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isMethodDeclaration(p)) {
            if (p.name) return p.name.getText();
            return arrowName(p);
        }
        if (ts.isArrowFunction(p)) return arrowName(p);
        if (ts.isSourceFile(p)) return null;
    }
    return null;
}

function arrowName(fn) {
    let p = fn.parent;
    while (p && (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isCallExpression(p) && /^(memo|React\.memo|forwardRef|React\.forwardRef|useCallback|useMemo)$/.test(p.expression.getText()))) p = p.parent;
    if (!p) return null;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    if (ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) return p.name.getText();
    return null;
}

export function applyEdits(text, edits) {
    let out = text;
    for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
    return out;
}
