#!/usr/bin/env node
// Collect every message from t()/tx()/msg() calls into src/i18n/messages.json
// (the English source catalog, with where each message is used), and report
// what each language is missing.
//   node scripts/i18n/extract.mjs           write messages.json, print a summary (--prune: drop stale translations)
//   node scripts/i18n/extract.mjs --check   exit 1 if messages.json is stale or a language is incomplete
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { listSourceFiles, DESKTOP_DIR, I18N_DIR } from './files.mjs';
import { collectMessages, validateTranslation, writeLocale } from './catalog-lib.mjs';

const check = process.argv.includes('--check');
const files = listSourceFiles(['src']);
const { messages, problems } = collectMessages(files, DESKTOP_DIR);

const catalogPath = path.join(I18N_DIR, 'messages.json');
const out = {};
for (const id of [...messages.keys()].sort()) out[id] = messages.get(id);
const json = JSON.stringify(out, null, 1) + '\n';

let failed = false;
for (const p of problems) { console.error(p); failed = true; }

if (check) {
    const cur = fs.existsSync(catalogPath) ? fs.readFileSync(catalogPath, 'utf8') : '';
    if (cur !== json) { console.error('messages.json is stale: run node scripts/i18n/extract.mjs'); failed = true; }
} else {
    fs.writeFileSync(catalogPath, json);
}

const localesDir = path.join(I18N_DIR, 'locales');
const ids = new Set(messages.keys());
for (const f of fs.existsSync(localesDir) ? fs.readdirSync(localesDir).sort() : []) {
    if (!f.endsWith('.json')) continue;
    const code = f.replace(/\.json$/, '');
    const cat = JSON.parse(fs.readFileSync(path.join(localesDir, f), 'utf8'));
    const missing = [...ids].filter(id => !(id in cat));
    const stale = Object.keys(cat).filter(id => !ids.has(id));
    // --prune: drop translations of messages the source no longer has.
    if (process.argv.includes('--prune') && stale.length && !check) {
        for (const id of stale) delete cat[id];
        writeLocale(localesDir, code, cat);
    }
    let bad = 0;
    for (const [id, tr] of Object.entries(cat)) {
        if (!ids.has(id)) continue;
        const errs = validateTranslation(id, tr, code);
        if (errs.length) { bad++; if (bad <= 5) console.error(`${code}: ${JSON.stringify(id).slice(0, 80)} → ${errs.join('; ')}`); }
    }
    console.log(`${code.padEnd(6)} ${String(ids.size - missing.length).padStart(6)}/${ids.size}  missing ${missing.length}  stale ${stale.length}  invalid ${bad}`);
    if (check && (missing.length || bad)) failed = true;
}
console.log(`${ids.size} messages from ${files.length} files`);
process.exit(failed ? 1 : 0);
