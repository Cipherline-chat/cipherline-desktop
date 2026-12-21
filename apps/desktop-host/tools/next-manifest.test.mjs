// node --test tools/next-manifest.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL = join(dirname(fileURLToPath(import.meta.url)), 'next-manifest.mjs');
const dir = mkdtempSync(join(tmpdir(), 'next-manifest-'));
const exe = join(dir, 'setup.exe');
writeFileSync(exe, 'MZ');
const pem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const run = (channel) => spawnSync(process.execPath, [TOOL, exe, '0.2.5-90', join(dir, 'out')], {
    env: { ...process.env, UPDATE_MANIFEST_SIGNING_KEY: pem, CL_NEXT_CHANNEL: channel ?? '' }, encoding: 'utf8',
});

test('a production build signs for PROD_FEED, anything else for STAGING_FEED, and an unknown key is refused', () => {
    const prod = run('latest');
    assert.equal(prod.status, 1);
    assert.match(prod.stderr, /not one of PROD_FEED\.keys/);
    for (const ch of ['staging', '', 'LATEST', 'latest-next']) {
        const r = run(ch);
        assert.equal(r.status, 1);
        assert.match(r.stderr, /not one of STAGING_FEED\.keys/);
    }
});
