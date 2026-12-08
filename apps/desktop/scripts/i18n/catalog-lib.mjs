// Message collection and translation validation, shared by extract.mjs,
// merge.mjs and the vitest checks in src/i18n/.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { parseIcu, shapeOf } from '../../src/i18n/icu.ts';

const T_FNS = new Set(['t', 'tx', 'msg']);

function tFnName(call, aliasOnly) {
    const c = call.expression;
    if (!aliasOnly && ts.isIdentifier(c) && (T_FNS.has(c.text) || c.text === 'tDynamic')) return c.text;
    if (ts.isPropertyAccessExpression(c) && ts.isIdentifier(c.expression) && c.expression.text === 'i18n' && (T_FNS.has(c.name.text) || c.name.text === 'tDynamic')) return c.name.text;
    return null;
}

/** Is this `t` the i18n one (imported from …/i18n), not some local `t`? */
function importsI18n(sf) {
    return sf.statements.some(st => ts.isImportDeclaration(st) && /(^|\/)i18n(\/index|\/core)?$/.test(st.moduleSpecifier.text));
}

/**
 * @returns {{ messages: Map<string, {files: string[]}>, problems: string[] }}
 */
export function collectMessages(files, root) {
    const messages = new Map();
    const problems = [];
    for (const file of files) {
        const src = fs.readFileSync(file, 'utf8');
        if (!/\b(t|tx|msg)\(/.test(src)) continue;
        const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        if (!importsI18n(sf)) continue;
        // `import * as i18n` files have their own `t`: only i18n.t(…) is ours there.
        const aliasOnly = sf.statements.some(st => ts.isImportDeclaration(st) && st.importClause?.namedBindings && ts.isNamespaceImport(st.importClause.namedBindings) && /(^|\/)i18n(\/index)?$/.test(st.moduleSpecifier.text))
            && !sf.statements.some(st => ts.isImportDeclaration(st) && st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings) && /(^|\/)i18n(\/index)?$/.test(st.moduleSpecifier.text));
        const rel = path.relative(root, file).replace(/\\/g, '/');
        const visit = (n) => {
            if (ts.isCallExpression(n)) {
                const fn = tFnName(n, aliasOnly);
                if (fn && fn !== 'tDynamic') {
                    const a = n.arguments[0];
                    const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
                    if (a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a))) {
                        const id = a.text;
                        try { parseIcu(id); } catch (e) { problems.push(`${rel}:${line}: bad ICU message: ${e.message}`); }
                        const entry = messages.get(id) ?? { files: [] };
                        if (!entry.files.includes(rel) && entry.files.length < 4) entry.files.push(rel);
                        messages.set(id, entry);
                    } else if (fn === 't' || fn === 'tx') {
                        // A computed id can't be extracted (or translated).
                        problems.push(`${rel}:${line}: ${fn}() needs a string literal message (use tDynamic for an id extracted elsewhere)`);
                    }
                }
            }
            ts.forEachChild(n, visit);
        };
        visit(sf);
    }
    return { messages, problems };
}

// ── Translation checks ───────────────────────────────────────────────────────

/** Words that must appear unchanged in a translation if the source has them. */
// (Not "Stripe": the payment brand never reaches the UI copy alone, and the card designer's
// "Stripe colour" is a decorative stripe that must be translatable.)
const KEEP = ['Cipherline', 'Discord', 'Steam', 'Google Drive', 'LiveKit', 'KLIPY', 'GIPHY', 'Spotify', 'Twitch', 'YouTube', 'GitHub', 'Xbox', 'PlayStation', 'macOS', 'Windows', 'Linux', 'iOS', 'Android'];

/** Categories a translation must give. CLDR's `many` for es/pt/fr/it/ca is only for
 *  exact millions ("1 millón de…"), which the UI never counts: optional there. */
const OPTIONAL_MANY = new Set(['es', 'pt', 'fr', 'it', 'ca']);
function pluralCategories(code) {
    let cats;
    try { cats = new Intl.PluralRules(code).resolvedOptions().pluralCategories; } catch { cats = ['one', 'other']; }
    return OPTIONAL_MANY.has(code.split('-')[0]) ? cats.filter(c => c !== 'many') : cats;
}
function allowedCategories(code) {
    try { return new Intl.PluralRules(code).resolvedOptions().pluralCategories; } catch { return ['one', 'other']; }
}

function pluralNodes(nodes, out = []) {
    for (const n of nodes) {
        if (typeof n === 'string') continue;
        if (n.k === 'plural') { out.push(n); for (const b of Object.values(n.opts)) pluralNodes(b, out); }
        else if (n.k === 'select') for (const b of Object.values(n.opts)) pluralNodes(b, out);
        else if (n.k === 'tag' && n.children) pluralNodes(n.children, out);
    }
    return out;
}

/** @returns {string[]} problems (empty = fine) */
export function validateTranslation(id, tr, code) {
    const errs = [];
    if (typeof tr !== 'string' || !tr.trim()) return ['empty'];
    let src;
    let dst;
    try { src = parseIcu(id); } catch (e) { return [`source does not parse: ${e.message}`]; }
    try { dst = parseIcu(tr); } catch (e) { return [`does not parse: ${e.message}`]; }
    const a = shapeOf(src);
    const b = shapeOf(dst);
    const missing = [...a.args].filter(x => !b.args.has(x));
    const extra = [...b.args].filter(x => !a.args.has(x));
    if (missing.length) errs.push(`missing {${missing.join('}, {')}}`);
    if (extra.length) errs.push(`unknown {${extra.join('}, {')}}`);
    const tagsMissing = [...a.tags].filter(x => !b.tags.has(x));
    const tagsExtra = [...b.tags].filter(x => !a.tags.has(x));
    if (tagsMissing.length) errs.push(`missing <${tagsMissing.join('>, <')}>`);
    if (tagsExtra.length) errs.push(`unknown <${tagsExtra.join('>, <')}>`);
    for (const w of KEEP) {
        if (id.includes(w) && !tr.includes(w)) errs.push(`must keep "${w}"`);
    }
    if (/\bPro\b/.test(id) && !/\bPro\b/.test(tr)) errs.push('must keep "Pro"');
    // ICU: an ASCII apostrophe right before { or < starts a quoted literal (French l'{x} breaks).
    if (/'[{<]/.test(tr) && !/'[{<]/.test(id)) errs.push("ASCII apostrophe before { or < quotes it: use ’ (U+2019)");
    // Leading/trailing spaces are layout (" (optional)" is appended to a label): keep them.
    if (/^\s/.test(id) !== /^\s/.test(tr) || /\s$/.test(id) !== /\s$/.test(tr)) errs.push('keep the leading/trailing space exactly as in the English');
    const cats = pluralCategories(code);
    for (const p of pluralNodes(dst)) {
        for (const c of cats) if (!(c in p.opts) && c !== 'other' && !(c === 'one' && p.opts['=1'])) errs.push(`plural {${p.name}} needs "${c}" for ${code}`);
        for (const k of Object.keys(p.opts)) if (!k.startsWith('=') && !allowedCategories(code).includes(k) && !p.ordinal) errs.push(`plural {${p.name}} has "${k}", not a ${code} category (${cats.join('/')})`);
    }
    return errs;
}

export function loadLocale(dir, code) {
    const p = path.join(dir, `${code}.json`);
    return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
}

export function writeLocale(dir, code, cat) {
    const sorted = {};
    for (const k of Object.keys(cat).sort()) sorted[k] = cat[k];
    fs.writeFileSync(path.join(dir, `${code}.json`), JSON.stringify(sorted, null, 1) + '\n');
}
