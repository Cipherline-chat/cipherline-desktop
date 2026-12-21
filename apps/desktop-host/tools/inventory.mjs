// Parity inventory: every window.electronAPI / nativeShare member in
// apps/desktop/electron/preload.ts, the IPC channels it uses, how many
// renderer files touch it, and whether the Rust host implements it yet
// (= the key exists in shim/electron-api.js). Writes PARITY.md.
//   node tools/inventory.mjs [--typescript <path to typescript module>]
//   node tools/inventory.mjs --check   CI gate: writes nothing; exits 1 when PARITY.md is stale, or when an
//                                      Electron member is unhandled in Next and is not listed in tools/parity-known-gaps.txt
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.resolve(here, '..');
const desktop = path.resolve(host, '../desktop');
const tsArg = process.argv.indexOf('--typescript');
const req = createRequire(import.meta.url);
const ts = req(tsArg > 0 ? process.argv[tsArg + 1] : req.resolve('typescript', { paths: [desktop, path.resolve(host, '../..')] }));

const preloadPath = path.join(desktop, 'electron/preload.ts');
const sf = ts.createSourceFile(preloadPath, fs.readFileSync(preloadPath, 'utf8'), ts.ScriptTarget.Latest, true);

// Resolve `exposeInMainWorld('name', expr)` → object literal (follows one identifier hop).
const decls = new Map();
const exposed = [];
(function walk(n) {
  if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) decls.set(n.name.text, n.initializer);
  if (ts.isCallExpression(n) && n.expression.getText().endsWith('exposeInMainWorld')) exposed.push(n);
  ts.forEachChild(n, walk);
})(sf);
const unwrap = (e) => { while (e && (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression?.(e))) e = e.expression; return e; };
const toObj = (e) => { e = unwrap(e); if (e && ts.isIdentifier(e)) e = unwrap(decls.get(e.text)); return e && ts.isObjectLiteralExpression(e) ? e : null; };

const channelsIn = (node) => {
  const out = new Set();
  (function w(n) {
    if (ts.isCallExpression(n) && /ipcRenderer\.(invoke|send|sendSync|on|once|removeListener)$/.test(n.expression.getText()) && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])) out.add(n.arguments[0].text);
    if (ts.isCallExpression(n) && /^(subscribe\w*|on\w*Event)$/.test(n.expression.getText()) && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])) out.add(n.arguments[0].text);
    ts.forEachChild(n, w);
  })(node);
  return [...out];
};

const members = [];
for (const call of exposed) {
  const root = call.arguments[0].text;
  const obj = toObj(call.arguments[1]);
  if (!obj) continue;
  const visit = (o, prefix) => {
    for (const p of o.properties) {
      const name = p.name?.getText?.() ?? (ts.isShorthandPropertyAssignment(p) ? p.name.text : null);
      if (!name) continue;
      const nested = ts.isPropertyAssignment(p) ? toObj(p.initializer) : null;
      const full = prefix ? `${prefix}.${name}` : name;
      if (nested) { visit(nested, full); continue; }
      members.push({ root, name: full, channels: channelsIn(p) });
    }
  };
  visit(obj, '');
}

// Renderer usage: files mentioning `.name` for the top-level segment.
const srcFiles = [];
(function list(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) list(p); else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) srcFiles.push(fs.readFileSync(p, 'utf8')); } })(path.join(desktop, 'src'));
// Any `.name` / `?.name` member access or a destructured `name` counts: the renderer
// often reaches the bridge through an alias (`const api = window.electronAPI; api.x()`,
// `bridge()?.x`), which the old `electronAPI.x`-only pattern reported as 0 files.
// Over-counting a common word is harmless here (it only orders rows); under-counting
// once hid 21 real, used members as "unused".
const usage = (m) => { const top = m.name.split('.')[0]; const re = new RegExp(`\\??\\.${top}\\b|\\b${top}\\s*[,}:][^\\n]*=\\s*(window\\.)?(electronAPI|${m.root}|api|bridge)`); return srcFiles.filter((s) => re.test(s)).length; };

// Ported = key present in the shim source.
const shim = fs.readFileSync(path.join(host, 'shim/electron-api.js'), 'utf8');
// A root the shim does not define (nativeShare) is unported by construction — a
// bare-name match there once counted nativeShare.start as done because
// electronAPI.hdrShare has a `start:` key.
// A nested member (hdrShare.probe) must be a key INSIDE its namespace's block.
const blockOf = (src, key) => {
  const m = new RegExp(`(^|[\\s{,])${key}\\s*:\\s*\\{`, 'm').exec(src);
  if (!m) return null;
  let i = m.index + m[0].length, depth = 1;
  for (; i < src.length && depth; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; }
  return src.slice(m.index + m[0].length, i - 1);
};
// Another root (audioEngine) is ported only when the shim defines that global itself; its members are keys between
// `const <root> =` and `Object.defineProperty(window, '<root>'`.
const rootScope = (root) => {
  if (root === 'electronAPI') return shim;
  const end = shim.indexOf(`Object.defineProperty(window, '${root}'`);
  const start = shim.lastIndexOf(`const ${root} =`, end);
  return end < 0 || start < 0 ? null : shim.slice(start, end);
};
const ported = (m) => {
  const parts = m.name.split('.');
  let scope = rootScope(m.root);
  if (scope === null) return false;
  for (const p of parts.slice(0, -1)) { scope = blockOf(scope, p); if (scope === null) return false; }
  const leaf = parts[parts.length - 1];
  return new RegExp(`(^|[\\s{,])${leaf}\\s*:`, 'm').test(scope) || (parts.length === 1 && shim.includes(`'${leaf}'`));
};

// A member whose shim body is a fixed "not available" answer (null/false/[]/noop) is
// ANSWERED, not implemented — counted separately so the totals never overstate the port.
const STUB_RE = /^(noSub|async \(\) => (null|false|\[\]|\{\}|'[a-z]+'|\(\{[^}]*\}\))|\(\) => (\{\}|''|\(\) => \{\})|async \([^)]*\) => \{\s*(throw [^}]*)?\}|async \([^)]*\) => \(?Array\.isArray[^,]*)\s*,?(\s*\/\/.*)?$/;
const stubbed = (m) => {
  const leaf = m.name.split('.').pop();
  const line = shim.split('\n').find((l) => new RegExp(`^\\s+${leaf}:\\s`).test(l) && (!m.name.includes('.') || blockOf(shim, m.name.split('.')[0])?.includes(l)));
  return !!line && STUB_RE.test(line.replace(/^\s+[A-Za-z]+:\s*/, '').trim());
};
const groupOf = (m) => (m.channels[0] ?? m.name).split(/[:.-]/)[0];
// A root that preload.ts exposes only behind a non-Windows guard (nativeShare:
// `if (process.platform === 'linux' || …)`) is undefined on Windows Electron too,
// so Next leaving it undefined IS parity. Read from the guard, not a hand list.
const preloadSrc = fs.readFileSync(preloadPath, 'utf8');
const offWindows = (root) => {
  const at = preloadSrc.indexOf(`exposeInMainWorld('${root}'`);
  if (at < 0 || root === 'electronAPI') return false;
  const from = preloadSrc.lastIndexOf('\nif (', at);
  if (from < 0) return false;
  const guard = preloadSrc.slice(from, at);
  // the guard must still be OPEN at the expose call (an earlier, closed `if` block, e.g. nativeShare's above audioEngine, is not it)
  let depth = 0;
  for (const ch of guard) { if (ch === '{') depth++; else if (ch === '}') depth--; }
  return depth > 0 && /process\.platform === 'linux'/.test(guard) && !/win32/.test(guard);
};
const rows = members.map((m) => ({ ...m, used: usage(m), done: ported(m), stub: ported(m) && stubbed(m), na: !ported(m) && offWindows(m.root), group: groupOf(m) }));
const done = rows.filter((r) => r.done).length;
const stubs = rows.filter((r) => r.stub).length;
const nas = rows.filter((r) => r.na).length;
const byGroup = new Map();
for (const r of rows) (byGroup.get(r.group) ?? byGroup.set(r.group, []).get(r.group)).push(r);

let md = `# Rust host parity: electronAPI\n\nGenerated by \`node tools/inventory.mjs\` from \`apps/desktop/electron/preload.ts\`. **Do not edit by hand.**\n\n`;
md += `**${done - stubs} implemented + ${stubs} answered "not available" = ${done} handled + ${nas} absent on Windows in Electron too = ${done + nas} / ${rows.length}.** ✅ implemented, ➖ answered with the renderer's documented "not available" value (feature absent in this host), ⚪ not exposed on Windows by Electron either (left undefined = parity), ⬜ unhandled (reads as \`undefined\`). "Files" counts renderer files (non-test) that reference the member.\n\n`;
md += `| Group | Ported | Total |\n|---|---|---|\n`;
for (const [g, rs] of [...byGroup].sort((a, b) => b[1].length - a[1].length)) md += `| ${g} | ${rs.filter((r) => r.done).length} | ${rs.length} |\n`;
for (const [g, rs] of [...byGroup].sort((a, b) => a[0].localeCompare(b[0]))) {
  md += `\n## ${g}\n\n| | Member | Channels | Files |\n|---|---|---|---|\n`;
  for (const r of rs.sort((a, b) => b.used - a.used)) md += `| ${r.stub ? '➖' : r.done ? '✅' : r.na ? '⚪' : '⬜'} | \`${r.root === 'electronAPI' ? '' : r.root + '.'}${r.name}\` | ${r.channels.map((c) => `\`${c}\``).join(' ') || '—'} | ${r.used} |\n`;
}
if (process.argv.includes('--check')) {
  const known = new Set(fs.readFileSync(path.join(here, 'parity-known-gaps.txt'), 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean));
  const gaps = rows.filter((r) => !r.done && !r.na).map((r) => `${r.root === 'electronAPI' ? '' : r.root + '.'}${r.name}`);
  const fresh = gaps.filter((g) => !known.has(g));
  const healed = [...known].filter((g) => !gaps.includes(g));
  const stale = fs.readFileSync(path.join(host, 'PARITY.md'), 'utf8') !== md;
  if (fresh.length) console.error(`Electron/Next bridge parity: ${fresh.length} Electron member(s) have no Next implementation or documented "not available" answer:\n  ${fresh.join('\n  ')}\nImplement them in shim/electron-api.js (and the host), or, if deliberate, add them to tools/parity-known-gaps.txt with a reason.`);
  if (healed.length) console.error(`tools/parity-known-gaps.txt lists member(s) that are now handled (remove them): ${healed.join(', ')}`);
  if (stale) console.error('apps/desktop-host/PARITY.md is out of date: run `node apps/desktop-host/tools/inventory.mjs` and commit it.');
  if (fresh.length || healed.length || stale) process.exit(1);
  console.log(`bridge parity ok: ${done + nas}/${rows.length} handled, ${gaps.length} known gap(s)`);
  process.exit(0);
}
fs.writeFileSync(path.join(host, 'PARITY.md'), md);
console.log(`${done - stubs} implemented + ${stubs} answered "not available" = ${done} handled + ${nas} absent on Windows in Electron too = ${done + nas}/${rows.length}; ${byGroup.size} groups → PARITY.md`);
