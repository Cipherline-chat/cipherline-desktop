// Extracts the game-detection DATA from apps/desktop/electron/game-detector.ts
// into data/games.json, so the Rust detector matches with exactly Electron's
// tables (re-run after the TS changes; the Rust test checks a few entries).
//   node tools/extract-games.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.resolve(here, '..');
const src = path.resolve(host, '../desktop/electron/game-detector.ts');
const req = createRequire(import.meta.url);
const ts = req(req.resolve('typescript', { paths: [path.resolve(host, '../desktop'), path.resolve(host, '../..')] }));
const sf = ts.createSourceFile(src, fs.readFileSync(src, 'utf8'), ts.ScriptTarget.Latest, true);
const WANT = ['GAME_DB', 'HELPER_PROCESSES', 'DEFAULT_EXCLUDED_PROCESSES', 'PROCESS_QUALIFIERS', 'PATTERN_GAMES',
  'HEURISTIC_HELPER_NAME', 'DEFAULT_EXCLUDED_STEAM_APPIDS', 'DEFAULT_EXCLUDED_STEAM_INSTALLDIRS', 'REQUIRES_VISIBLE_WINDOW'];
const out = {};
(function walk(n) {
  if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && WANT.includes(n.name.text) && n.initializer) {
    const js = ts.transpile(`(${n.initializer.getText()})`, { target: ts.ScriptTarget.ES2022 });
    const v = vm.runInNewContext(js, { Set, RegExp, Object, Array });
    const tag = (x) => Object.prototype.toString.call(x); // realm-safe (values come from a vm context)
    const norm = (x) => tag(x) === '[object Set]' ? [...x].sort()
      : tag(x) === '[object RegExp]' ? { source: x.source, flags: x.flags }
      : Array.isArray(x) ? x.map(norm)
      : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, norm(y)]))
      : x;
    out[n.name.text] = norm(v);
  }
  ts.forEachChild(n, walk);
})(sf);
const missing = WANT.filter((k) => !(k in out));
if (missing.length) { console.error('missing:', missing); process.exit(1); }
fs.writeFileSync(path.join(host, 'data/games.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`GAME_DB ${Object.keys(out.GAME_DB).length} entries, ${out.HELPER_PROCESSES.length} helpers, ${out.DEFAULT_EXCLUDED_PROCESSES.length} excluded, ${out.PATTERN_GAMES.length} patterns → data/games.json`);
