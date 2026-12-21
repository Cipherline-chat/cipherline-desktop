// node --test tools/next-move-manifest.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFeed, verifyNextManifest, parseNextManifest, moveManifest, NEXT_FEED_NAMES, moveFileName } from './next-move-manifest.mjs';

const SRC = `pub const STAGING_FEED: Feed = Feed {
    base_url: "x", channel: "staging", manifest: "staging.yml", domain: "cipherline-next-update-manifest:v1",
    keys: &["nvUzPHbJcJ7rT/s8i1IMddeg0oGafVPhyMS0WvMt8+c="],
};
pub const PROD_FEED: Feed = Feed {
    base_url: "x", channel: "latest", manifest: "latest.yml", domain: "cipherline-next-update-manifest:v1",
    keys: &["DLZ322UBLPSX6QMNv2kfuyAvcoazz1fqNtB3Hoa6sYw="],
};`;

test('reads the real feeds from src/update.rs: stable key for latest, staging key for staging', () => {
    assert.deepEqual(readFeed('latest').keys, ['DLZ322UBLPSX6QMNv2kfuyAvcoazz1fqNtB3Hoa6sYw=']);
    assert.equal(readFeed('latest').manifest, 'latest.yml');
    assert.deepEqual(readFeed('staging').keys, ['nvUzPHbJcJ7rT/s8i1IMddeg0oGafVPhyMS0WvMt8+c=']);
    assert.throws(() => readFeed('latest-next'));
    assert.deepEqual(readFeed('latest', SRC).keys, ['DLZ322UBLPSX6QMNv2kfuyAvcoazz1fqNtB3Hoa6sYw=']);
});

test('a Next manifest verifies only for the feed and key it was signed for', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
    const prod = { ...readFeed('latest', SRC), keys: [pub] };
    const staging = { ...readFeed('staging', SRC), keys: [pub] };
    const bytes = Buffer.from('version: 0.2.5-90\n');
    const msg = (f) => Buffer.from(`${f.domain}:${f.channel}:${f.manifest}:${createHash('sha256').update(bytes).digest('hex')}`);
    const sig = sign(null, msg(prod), privateKey).toString('base64') + '\n';
    assert.equal(verifyNextManifest(prod, bytes, sig), true);
    assert.equal(verifyNextManifest(staging, bytes, sig), false); // a prod signature is not a staging one
    assert.equal(verifyNextManifest(prod, Buffer.from('version: 0.2.5-91\n'), sig), false);
    assert.equal(verifyNextManifest(readFeed('latest', SRC), bytes, sig), false); // not the pinned key
    assert.equal(verifyNextManifest(prod, bytes, 'nope'), false);
});

test('the move manifest names a bare Next installer file that Electron will hand over to', () => {
    const next = 'version: 0.2.5-90\nfiles:\n  - url: cipherline-next-0.2.5-90-setup.exe\n    sha512: abc==\n    size: 1234\npath: cipherline-next-0.2.5-90-setup.exe\nsha512: abc==\nreleaseDate: \'x\'\n';
    const m = parseNextManifest(next);
    assert.deepEqual(m, { version: '0.2.5-90', url: 'cipherline-next-0.2.5-90-setup.exe', sha512: 'abc==', size: 1234 });
    const out = moveManifest({ version: m.version, file: m.url, sha512: m.sha512, size: m.size, releaseDate: '2026-12-11T00:00:00.000Z' });
    assert.match(out, /^version: 0\.999\.0-90\nfiles:\n {2}- url: cipherline-next-0\.2\.5-90-setup\.exe\n/);
    assert.match(out, /\npath: cipherline-next-0\.2\.5-90-setup\.exe\n/);
    for (const bad of ['next/cipherline-next-0.2.5-90-setup.exe', 'Cipherline Setup 0.1.11.exe', 'cipherline-next-0.2.5-setup.exe.blockmap']) {
        assert.throws(() => moveManifest({ version: '1', file: bad, sha512: 'a', size: 1, releaseDate: 'x' }));
    }
    assert.throws(() => parseNextManifest('version: 1\n'));
});

test('Next feed installer is plain Cipherline; the Electron move feed keeps its legacy name', () => {
    assert.equal(NEXT_FEED_NAMES[0]('0.2.5-90'), 'Cipherline-Setup-0.2.5-90.exe');
    assert.equal(NEXT_FEED_NAMES[1]('0.2.5-90'), 'cipherline-next-0.2.5-90-setup.exe');
    assert.equal(moveFileName('0.2.5-90'), 'cipherline-next-0.2.5-90-setup.exe');
    assert.doesNotThrow(() => moveManifest({ version: '0.2.5-90', file: moveFileName('0.2.5-90'), sha512: 'a', size: 1, releaseDate: 'x' }));
});

test('the move manifest version outranks every 0.x Electron build, so the hand-over is offered', async () => {
    const { moveVersion } = await import('./next-move-manifest.mjs');
    const { isNewer } = await import('./next-version.mjs');
    const v = moveVersion('0.2.5-90');
    assert.equal(v, '0.999.0-90');
    for (const electron of ['0.1.12', '0.2.5', '0.2.5-staging.31', '0.2.9', '0.9.0']) assert.ok(isNewer(v, electron), electron);
    // Without the translation the real Next number would rank below Electron's, and nobody would move.
    assert.equal(isNewer('0.2.5-90', '0.2.5'), false);
    assert.throws(() => moveVersion('0.2.5-beta'));
});
