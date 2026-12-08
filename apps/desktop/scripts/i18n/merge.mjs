#!/usr/bin/env node
// Validate i18n-work/<code>/out-NN.json against in-NN.json and merge the good
// entries into src/i18n/locales/<code>.json. Prints every rejected entry.
//   node scripts/i18n/merge.mjs <code>
import fs from 'node:fs';
import path from 'node:path';
import { DESKTOP_DIR, I18N_DIR } from './files.mjs';
import { loadLocale, writeLocale, validateTranslation } from './catalog-lib.mjs';

const code = process.argv[2];
if (!code) { console.error('usage: merge.mjs <code> [--only 01,02] [--dry]'); process.exit(2); }
// --dry: validate only, never write the catalog (translators working in parallel use this).
const dry = process.argv.includes('--dry');
const onlyArg = process.argv.indexOf('--only');
const only = onlyArg > 0 ? new Set(process.argv[onlyArg + 1].split(',').map(x => x.padStart(2, '0'))) : null;
const dir = path.join(DESKTOP_DIR, 'i18n-work', code);
const localesDir = path.join(I18N_DIR, 'locales');
fs.mkdirSync(localesDir, { recursive: true });
const cat = loadLocale(localesDir, code);

let added = 0;
let rejected = 0;
let missing = 0;
for (const f of fs.readdirSync(dir).filter(f => /^in-\d+\.json$/.test(f)).sort()) {
    const nn = f.match(/^in-(\d+)\.json$/)[1];
    if (only && !only.has(nn)) continue;
    const input = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    // out-NN.json, or several parts out-NN-a.json, out-NN-b.json … (merged).
    const parts = fs.readdirSync(dir).filter(o => new RegExp(`^out-${nn}(-[\\w]+)?\\.json$`).test(o)).sort();
    const outFile = path.join(dir, `out-${nn}.json`);
    if (!parts.length) { missing += Object.keys(input).length; console.log(`${f}: no out-${nn}.json yet`); continue; }
    let out = {};
    let broken = false;
    for (const part of parts) {
        try { Object.assign(out, JSON.parse(fs.readFileSync(path.join(dir, part), 'utf8'))); }
        catch (e) { console.log(`${part}: not valid JSON (${e.message})`); broken = true; }
    }
    if (broken) { missing += Object.keys(input).length; continue; }
    for (const [n, entry] of Object.entries(input)) {
        const en = Array.isArray(entry) ? entry[0] : entry.en;
        const tr = out[n];
        if (typeof tr !== 'string') { missing++; console.log(`${path.basename(outFile)} #${n}: missing`); continue; }
        const errs = validateTranslation(en, tr, code);
        if (errs.length) { rejected++; console.log(`${path.basename(outFile)} #${n}: ${errs.join('; ')}\n   en: ${JSON.stringify(en)}\n   ${code}: ${JSON.stringify(tr)}`); continue; }
        if (cat[en] !== tr) { cat[en] = tr; added++; }
    }
}
if (!dry) writeLocale(localesDir, code, cat);
console.log(`${code}: ${dry ? 'valid (not written)' : 'merged'} ${added}, rejected ${rejected}, missing ${missing}${dry ? '' : `; catalog now ${Object.keys(cat).length} entries`}`);
process.exit(rejected || missing ? 1 : 0);
