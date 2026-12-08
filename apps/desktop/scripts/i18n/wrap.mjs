#!/usr/bin/env node
// Route user-visible strings through t()/tx().  Usage (from apps/desktop):
//   node scripts/i18n/wrap.mjs [--dry] [--report] [files or dirs…]   (default: src)
// Re-runnable and idempotent. After it runs: `npx tsc -p tsconfig.app.json --noEmit`,
// then `node scripts/i18n/extract.mjs` to refresh the English catalog.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { collectEdits, applyEdits } from './wrap-lib.mjs';
import { listSourceFiles, I18N_DIR } from './files.mjs';

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const report = args.includes('--report');
const targets = args.filter(a => !a.startsWith('--'));

const files = listSourceFiles(targets.length ? targets : ['src']);
let changed = 0;
let total = 0;
const byWhy = new Map();

for (const file of files) {
    let src = fs.readFileSync(file, 'utf8');
    const original = src;
    const allUses = new Set();
    for (let pass = 0; pass < 8; pass++) {
        const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const { edits, uses } = collectEdits(sf);
        if (!edits.length) break;
        for (const u of uses) allUses.add(u);
        total += edits.length;
        for (const e of edits) {
            const k = e.why.replace(/:.*/, '');
            byWhy.set(k, (byWhy.get(k) ?? 0) + 1);
            if (report) console.log(`${path.relative(process.cwd(), file)}:${e.line} [${e.why}] ${e.text.slice(0, 160)}`);
        }
        src = applyEdits(src, edits);
    }
    if (src !== original) {
        src = ensureImport(file, src, allUses);
        changed++;
        if (!dry) fs.writeFileSync(file, src);
    }
}
console.error(`${dry ? '[dry] ' : ''}${total} strings wrapped in ${changed} files`, Object.fromEntries(byWhy));

function ensureImport(file, src, uses) {
    // What the file uses now (a later pass may have added tx without t, etc.).
    const need = new Set();
    for (const u of uses) need.add(u);
    if (!need.size) return src;
    let rel = path.relative(path.dirname(file), I18N_DIR).replace(/\\/g, '/');
    if (!rel.startsWith('.')) rel = `./${rel}`;
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    if (need.has('i18n')) {
        if (sf.statements.some(st => ts.isImportDeclaration(st) && st.importClause?.namedBindings && ts.isNamespaceImport(st.importClause.namedBindings) && st.importClause.namedBindings.name.text === 'i18n')) return src;
        need.clear();
        return insertImport(sf, src, `import * as i18n from '${rel}';`);
    }
    let lastImportEnd = 0;
    for (const st of sf.statements) {
        if (ts.isImportDeclaration(st)) {
            const spec = st.moduleSpecifier.text;
            if (spec === rel || spec === `${rel}/index` ) {
                const have = new Set((st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings)) ? st.importClause.namedBindings.elements.map(e => e.name.text) : []);
                const missing = [...need].filter(n => !have.has(n));
                if (!missing.length) return src;
                const all = [...have, ...missing].sort();
                return src.slice(0, st.getStart(sf)) + `import { ${all.join(', ')} } from '${spec}';` + src.slice(st.end);
            }
            lastImportEnd = st.end;
        }
    }
    return insertImport(sf, src, `import { ${[...need].sort().join(', ')} } from '${rel}';`);
}

function insertImport(sf, src, line) {
    let lastImportEnd = 0;
    for (const st of sf.statements) if (ts.isImportDeclaration(st)) lastImportEnd = st.end;
    if (lastImportEnd === 0) {
        // After a leading comment block / directives.
        const first = sf.statements[0];
        const at = first ? first.getStart(sf) : 0;
        return src.slice(0, at) + line + '\n' + src.slice(at);
    }
    return src.slice(0, lastImportEnd) + '\n' + line + src.slice(lastImportEnd);
}
