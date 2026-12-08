#!/usr/bin/env node
// Module-level copy constants (`export const SIGNED_OUT_MESSAGE = 'You were signed out…'`)
// are evaluated once, before any language is loaded, so wrapping them in t()
// would freeze them in English. This pass marks the definition with msg() (so the
// extractor sees it) and translates at each USE: X → tDynamic(X), in the
// defining file and every file that imports it. Re-runnable.
//   node scripts/i18n/consts.mjs [--dry] [--report]
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { listSourceFiles, I18N_DIR } from './files.mjs';
import { isProse } from './text.mjs';
import { shadowsT } from './wrap-lib.mjs';

const dry = process.argv.includes('--dry');
const report = process.argv.includes('--report');
const NAME_EXCLUDE = /SEED|SELECTOR|CLASS|CSS|STYLE|TRANSITION|FONT|_KEY$|^KEY|KEYS$|URL|PATH|_ID$|EVENT|PATTERN|REGEX|_RE$|MIME|EXT$|QUERY|ENDPOINT|ROUTE|HEADER|ORIGIN|HOST|DOMAIN|STORAGE|PREFIX$|SUFFIX$|ATTR|SAMPLE|FIXTURE|DEMO|LOREM|PLACEHOLDER_ID|^(sectionLabel|CARD)$|WORDS$|PROFANITY|SLUR|BLOCKLIST|ALLOWLIST|WORDS|STARTER|CLOSE_REASON|_CODE$|CODES$|FOLDER|FILE_?NAME|GRID|TEMPLATE_COLUMNS/i;

const files = listSourceFiles(['src']);
const parse = (f, src) => ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, f.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

const stringy = (e) => ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e);
/** Already marked by an earlier run: msg('…') / i18n.msg('…') → its string. */
const marked = (e) => (e && ts.isCallExpression(e) && /^(i18n\.)?msg$/.test(e.expression.getText()) && e.arguments[0] && stringy(e.arguments[0])) ? e.arguments[0] : null;
const textOf = (e) => stringy(e) ? e : marked(e);
const unparen = (e) => { while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(e)))) e = e.expression; return e; };

// 1. Definitions: file → Map<name, {kind:'str'|'arr', node}>
const defs = new Map();
const sources = new Map();
for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    sources.set(f, src);
    if (/i18n-ignore-file/.test(src.slice(0, 2000))) continue;
    const sf = parse(f, src);
    for (const st of sf.statements) {
        if (!ts.isVariableStatement(st) || !(st.declarationList.flags & ts.NodeFlags.Const)) continue;
        for (const d of st.declarationList.declarations) {
            if (!ts.isIdentifier(d.name) || !d.initializer || NAME_EXCLUDE.test(d.name.text)) continue;
            if (/i18n-ignore/.test(src.slice(st.getFullStart(), st.getStart(sf)))) continue;
            const init = unparen(d.initializer);
            if (textOf(init) && (marked(init) || isProse(init.text))) defs.set(`${f}#${d.name.text}`, { file: f, name: d.name.text, kind: 'str', init });
            else if (ts.isArrayLiteralExpression(init) && init.elements.length && init.elements.every(e => textOf(unparen(e))) && init.elements.filter(e => marked(unparen(e)) || isProse(textOf(unparen(e)).text)).length >= Math.ceil(init.elements.length / 2)) {
                defs.set(`${f}#${d.name.text}`, { file: f, name: d.name.text, kind: 'arr', init });
            }
        }
    }
}

const resolveImport = (from, spec) => {
    if (!spec.startsWith('.')) return null;
    const base = path.resolve(path.dirname(from), spec);
    for (const c of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
        if (sources.has(c)) return c;
    }
    return null;
};

// 2. For each file: which local names refer to a def?
const edits = new Map(); // file → [{start,end,text}]
const needs = new Map(); // file → Set('msg'|'tDynamic')
const pushEdit = (f, e, need) => {
    if (!edits.has(f)) edits.set(f, []);
    edits.get(f).push(e);
    if (!needs.has(f)) needs.set(f, new Set());
    needs.get(f).add(need);
};
let refCount = 0;
const unhandled = [];

for (const f of files) {
    const src = sources.get(f);
    const sf = parse(f, src);
    const local = new Map(); // local name → def
    for (const [key, d] of defs) if (d.file === f) local.set(d.name, d);
    for (const st of sf.statements) {
        if (!ts.isImportDeclaration(st) || !st.importClause?.namedBindings || !ts.isNamedImports(st.importClause.namedBindings)) continue;
        const target = resolveImport(f, st.moduleSpecifier.text);
        if (!target) continue;
        for (const el of st.importClause.namedBindings.elements) {
            const exported = (el.propertyName ?? el.name).text;
            const d = defs.get(`${target}#${exported}`);
            if (d) local.set(el.name.text, d);
        }
    }
    if (!local.size) continue;
    const alias = shadowsT(sf) ? 'i18n.' : '';

    const visit = (n) => {
        // The definition itself: 'x' → msg('x'); ['a','b'] → [msg('a'), msg('b')]
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && local.get(n.name.text)?.file === f && n.parent?.parent && ts.isVariableStatement(n.parent.parent) && n.parent.parent.parent === sf) {
            const d = local.get(n.name.text);
            const els = d.kind === 'str' ? [d.init] : d.init.elements.map(unparen);
            for (const e of els) {
                if (!stringy(e) || !e.text.trim()) continue; // already msg(…), or an empty slot
                pushEdit(f, { start: e.getStart(sf), end: e.end, text: `${alias}msg(${e.getText(sf)})` }, 'msg');
            }
            return; // don't touch the initializer further
        }
        if (ts.isIdentifier(n) && local.has(n.text)) {
            const p = n.parent;
            const d = local.get(n.text);
            const isDecl = (ts.isVariableDeclaration(p) && p.name === n) || ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n) || ts.isTypeQueryNode(p) || ts.isQualifiedName(p) || ts.isBindingElement(p) || ts.isParameter(p);
            if (isDecl) return;
            const cmp = ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(p.operatorToken.kind);
            if (cmp) { unhandled.push(`${path.relative(process.cwd(), f)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} compares ${n.text}`); return; }
            const inTCall = (() => { for (let q = p; q && !ts.isSourceFile(q); q = q.parent) if (ts.isCallExpression(q) && /^(i18n\.)?(t|tx|tDynamic|msg)$/.test(q.expression.getText(sf))) return true; return false; })();
            if (inTCall) return;
            if (d.kind === 'str') {
                if (ts.isShorthandPropertyAssignment(p)) {
                    pushEdit(f, { start: p.getStart(sf), end: p.end, text: `${n.text}: ${alias}tDynamic(${n.text})` }, 'tDynamic');
                } else {
                    pushEdit(f, { start: n.getStart(sf), end: n.end, text: `${alias}tDynamic(${n.text})` }, 'tDynamic');
                }
                refCount++;
            } else {
                // Arrays: X[i] → tDynamic(X[i]); X.map(…)/other uses → X.map(tDynamic-applied) via a translated copy.
                if (ts.isElementAccessExpression(p) && p.expression === n) {
                    pushEdit(f, { start: p.getStart(sf), end: p.end, text: `${alias}tDynamic(${p.getText(sf)})` }, 'tDynamic');
                    refCount++;
                } else if (ts.isPropertyAccessExpression(p) && p.expression === n && p.name.text === 'length') {
                    // fine as is
                } else {
                    // Passed around whole (identity may matter): translate where its items are shown.
                    unhandled.push(`${path.relative(process.cwd(), f)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} array ${n.text} used whole`);
                }
            }
            return;
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
}

let changed = 0;
for (const [f, es] of edits) {
    let src = sources.get(f);
    const sorted = es.sort((a, b) => b.start - a.start);
    let lastStart = Infinity;
    for (const e of sorted) {
        if (e.end > lastStart) continue; // overlapping: keep the later (outer handled)
        src = src.slice(0, e.start) + e.text + src.slice(e.end);
        lastStart = e.start;
    }
    // imports
    const sf = parse(f, src);
    let rel = path.relative(path.dirname(f), I18N_DIR).replace(/\\/g, '/');
    if (!rel.startsWith('.')) rel = `./${rel}`;
    const aliasFile = shadowsT(parse(f, sources.get(f)));
    const need = [...needs.get(f)];
    if (aliasFile) {
        if (!sf.statements.some(st => ts.isImportDeclaration(st) && st.importClause?.namedBindings && ts.isNamespaceImport(st.importClause.namedBindings) && st.importClause.namedBindings.name.text === 'i18n')) {
            src = insertImport(sf, src, `import * as i18n from '${rel}';`);
        }
    } else {
        const existing = sf.statements.find(st => ts.isImportDeclaration(st) && st.moduleSpecifier.text === rel && st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings));
        if (existing) {
            const have = existing.importClause.namedBindings.elements.map(e => e.name.text);
            const all = [...new Set([...have, ...need])].sort();
            src = src.slice(0, existing.getStart(sf)) + `import { ${all.join(', ')} } from '${rel}';` + src.slice(existing.end);
        } else {
            src = insertImport(sf, src, `import { ${need.sort().join(', ')} } from '${rel}';`);
        }
    }
    if (report) console.log(`${path.relative(process.cwd(), f)}: ${es.length} edits`);
    if (!dry) fs.writeFileSync(f, src);
    changed++;
}
for (const u of unhandled) console.log('REVIEW', u);
console.error(`${defs.size} constants, ${refCount} uses wrapped, ${changed} files`);

function insertImport(sf, src, line) {
    let lastImportEnd = 0;
    for (const st of sf.statements) if (ts.isImportDeclaration(st)) lastImportEnd = st.end;
    if (lastImportEnd === 0) return line + '\n' + src;
    return src.slice(0, lastImportEnd) + '\n' + line + src.slice(lastImportEnd);
}
