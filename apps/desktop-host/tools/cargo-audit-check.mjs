// Runs `cargo audit` over every Rust lockfile in the repo and fails on any vulnerability that is NOT listed in
// tools/cargo-audit-known.txt. Known ones are printed every run so they stay visible. Unmaintained / yanked
// warnings are printed by cargo-audit but never fail this check.
//   node apps/desktop-host/tools/cargo-audit-check.mjs
// Needs `cargo audit` (cargo install cargo-audit --locked). Reads lockfiles only; builds nothing from the repo.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const LOCKS = [
  'apps/desktop-host/Cargo.lock', 'apps/desktop-host/win-helper/Cargo.lock', 'apps/desktop-host/near-helper/Cargo.lock',
  'apps/desktop-host/near-engine/Cargo.lock', 'apps/desktop-host/vendor/cl-near/Cargo.lock', 'crates/Cargo.lock', 'crates/cl-rules/Cargo.lock',
];
const known = new Set(fs.readFileSync(path.join(here, 'cargo-audit-known.txt'), 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean));

// The lockfile runs below use -n (no fetch, so seven runs never race on the database), which means the advisory
// database must already be on disk. A fresh runner home has none ("failed to read directory .../advisory-db/crates"),
// and that failed this check on every run 2026-12-18..20. Fetch once up front; a failed fetch only matters when no
// database exists at all, because the next run then reports the real error.
const fetched = spawnSync('cargo', ['audit', 'update-db'], { encoding: 'utf8' });
if (fetched.status !== 0) console.error(`cargo audit update-db failed (using the database already on disk, if any):\n${fetched.stderr || fetched.stdout}`);

const fresh = [];
const stillOpen = new Set();
for (const lock of LOCKS) {
  const r = spawnSync('cargo', ['audit', '--json', '-n', '-f', path.join(root, lock)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let j;
  try { j = JSON.parse(r.stdout); } catch { console.error(`cargo audit failed on ${lock}:\n${r.stderr || r.stdout}`); process.exit(2); }
  for (const v of j.vulnerabilities?.list ?? []) {
    const line = `${v.advisory.id} ${v.package.name} ${v.package.version} (${lock}): ${v.advisory.title}`;
    if (known.has(v.advisory.id)) stillOpen.add(line); else fresh.push(line);
  }
}
for (const l of stillOpen) console.log(`known, still open: ${l}`);
if (fresh.length) { console.error(`\nNEW Rust dependency vulnerabilities:\n  ${fresh.join('\n  ')}\nBump the crate, or (with the owner's OK) list the advisory id in tools/cargo-audit-known.txt.`); process.exit(1); }
console.log(`cargo audit ok: no new vulnerabilities in ${LOCKS.length} lockfiles (${stillOpen.size} known)`);
