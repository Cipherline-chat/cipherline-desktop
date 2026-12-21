// node --test tools/next-version.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildVersion, isNewer, manifestVersion } from './next-version.mjs';

test('the installer version is the release version plus the build number', () => {
    assert.deepEqual(buildVersion('0.2.5\n', '86'), { app: '0.2.5', version: '0.2.5-86' });
    assert.throws(() => buildVersion('0.2', '86'));
    assert.throws(() => buildVersion('0.2.5-1', '86'));
    assert.throws(() => buildVersion('v0.2.5', '86'));
    assert.throws(() => buildVersion('0.2.5', ''));
    assert.throws(() => buildVersion('0.2.5', '0'));
    assert.throws(() => buildVersion('0.2.5', '8a'));
});

test('copies on the old 0.1.<run> line update to the new line', () => {
    for (const old of ['0.1.85', '0.1.99', '0.1.999', '0.1.0']) assert.ok(isNewer('0.2.5-86', old), old);
});

test('builds of one release version, and the next release version, keep rising', () => {
    assert.ok(isNewer('0.2.5-87', '0.2.5-86'));
    assert.ok(isNewer('0.2.5-100', '0.2.5-99')); // numeric, not text
    assert.ok(isNewer('0.2.6-90', '0.2.5-120'));
    assert.ok(!isNewer('0.2.5-86', '0.2.5-86'));
    assert.ok(!isNewer('0.2.5-86', '0.2.5-87'));
    assert.ok(!isNewer('0.2.4-200', '0.2.5-86')); // lowering VERSION is caught
    assert.ok(!isNewer('0.1.86', '0.2.5-86'));     // and so is going back to the old line
});

test('matches src/update.rs version_order', () => {
    assert.ok(isNewer('0.1.42', '0.1.0'));
    assert.ok(isNewer('0.2.0', '0.1.99'));
    assert.ok(isNewer('1.0.0', '1.0.0-staging.5'));
    assert.ok(isNewer('1.0.0-staging.10', '1.0.0-staging.9'));
    assert.ok(!isNewer('0.1.0', '0.1.0'));
    assert.ok(!isNewer('0.1.41', '0.1.42'));
    assert.ok(!isNewer('x', '0.1.0'));
    assert.ok(!isNewer('0.1', '0.0.1'));
});

test('reads the version line of a manifest', () => {
    assert.equal(manifestVersion('version: 0.1.85\nfiles:\n  - url: cipherline-next-0.1.85-setup.exe\n'), '0.1.85');
    assert.equal(manifestVersion("version: '0.2.5-86'\n"), '0.2.5-86');
    assert.equal(manifestVersion('files: []\n'), null);
});

test('the committed VERSION is a release version and the committed host version is on its line', () => {
    const base = readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim();
    assert.match(base, /^\d+\.\d+\.\d+$/);
    const cargo = /^version = "([^"]+)"/m.exec(readFileSync(new URL('../Cargo.toml', import.meta.url), 'utf8'))[1];
    const tauri = JSON.parse(readFileSync(new URL('../tauri.conf.json', import.meta.url), 'utf8')).version;
    // Local builds are <VERSION>-0: the lowest build of the line, so any CI build replaces them.
    assert.equal(cargo, `${base}-0`);
    assert.equal(tauri, `${base}-0`);
});
