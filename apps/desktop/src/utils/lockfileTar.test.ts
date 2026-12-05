import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// The root lockfile is also the source of the PUBLIC repo's lockfile (scripts/release/prune-lockfile.mjs), so a stale
// node-tar there raises Dependabot / OpenSSF Scorecard alerts on the public repo. 7.5.24 is the newest 7.x; the
// remaining advisories are fixed only in tar 8, which node-gyp's header download cannot use (see the worklog entry
// health-tar8-2026-12-03). Dev-only tooling, but keep it from sliding back.
const MIN = [7, 5, 24];
const cmp = (a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

describe('lockfile node-tar floor', () => {
  it('every tar entry in the root package-lock.json is >= 7.5.24', () => {
    const lock = JSON.parse(readFileSync(resolve(__dirname, '../../../../package-lock.json'), 'utf8'));
    const tars = Object.entries<{ version: string }>(lock.packages).filter(([k]) => /(^|\/)node_modules\/tar$/.test(k));
    expect(tars.length).toBeGreaterThan(0);
    for (const [key, pkg] of tars) {
      const v = pkg.version.split('.').map(Number);
      expect(cmp(v, MIN), `${key} resolves tar ${pkg.version}`).toBeGreaterThanOrEqual(0);
    }
  });
});
