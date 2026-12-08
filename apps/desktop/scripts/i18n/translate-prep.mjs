#!/usr/bin/env node
// Write a language's untranslated messages as numbered chunks for translation.
//   node scripts/i18n/translate-prep.mjs <code> [--size 700]
// → i18n-work/<code>/in-NN.json: { "<n>": ["<English message>", "<file it is used in>"] }
// Messages are grouped by file so a chunk reads as one part of the app.
import fs from 'node:fs';
import path from 'node:path';
import { DESKTOP_DIR, I18N_DIR } from './files.mjs';
import { loadLocale } from './catalog-lib.mjs';

const code = process.argv[2];
const sizeArg = process.argv.indexOf('--size');
const size = sizeArg > 0 ? Number(process.argv[sizeArg + 1]) : 700;
if (!code) { console.error('usage: translate-prep.mjs <code>'); process.exit(2); }

const messages = JSON.parse(fs.readFileSync(path.join(I18N_DIR, 'messages.json'), 'utf8'));
const have = loadLocale(path.join(I18N_DIR, 'locales'), code);
const todo = Object.entries(messages)
    .filter(([id]) => !(id in have))
    .map(([id, meta]) => ({ id, where: (meta.files?.[0] ?? '').replace(/^src\//, '').replace(/^components\//, '') }))
    .sort((a, b) => a.where.localeCompare(b.where) || a.id.localeCompare(b.id));

const dir = path.join(DESKTOP_DIR, 'i18n-work', code);
fs.mkdirSync(dir, { recursive: true });
for (const f of fs.readdirSync(dir)) if (/^in-\d+\.json$/.test(f)) fs.unlinkSync(path.join(dir, f));
let n = 0;
let chunk = 0;
for (let i = 0; i < todo.length; i += size) {
    // One entry per line, compact: "<n>": ["<English>", "<where it is used>"]
    const lines = todo.slice(i, i + size).map(m => `${JSON.stringify(String(++n))}: ${JSON.stringify([m.id, m.where])}`);
    fs.writeFileSync(path.join(dir, `in-${String(++chunk).padStart(2, '0')}.json`), `{\n${lines.join(',\n')}\n}\n`);
}
console.log(`${code}: ${todo.length} untranslated → ${chunk} chunks in ${path.relative(process.cwd(), dir)}`);
