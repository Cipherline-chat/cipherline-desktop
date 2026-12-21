// Builds the Electron feed file that moves Windows users onto Cipherline Next.
//   node tools/next-move-manifest.mjs <channel> <version> <next-manifest> <next-sig> <installer> <out-dir>
//
// <channel> is latest or staging. Checks that Next's own <channel>.yml (from
// updates.cipherline.chat/next/) is signed by that channel's key in src/update.rs and
// names <version>, that <installer> is that file (sha512 + size), then writes into
// <out-dir>:
//   cipherline-next-<version>-setup.exe  the installer, served from the feed ROOT:
//       Electron resolves the manifest's url against the root, and its hand-over check
//       (electron/next-handover.ts NEXT_INSTALLER_RE) accepts a bare file name only;
//   <channel>-move.yml  an electron-builder manifest naming it. Only Windows builds
//       that can hand over read this file (next-handover.ts feedChannelFor).
// Signing <channel>-move.yml with Electron's key is left to
// apps/desktop/scripts/sign-update-manifest.mjs (the workflow runs it next).
import { createHash, verify, createPublicKey } from 'node:crypto';
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = join(dirname(fileURLToPath(import.meta.url)), '..');
/** Names Next's own feed has used for the installer: the current one, then the older "cipherline-next-" one. */
export const NEXT_FEED_NAMES = [(v) => `Cipherline-Setup-${v}.exe`, (v) => `cipherline-next-${v}-setup.exe`];
/** The name the MOVE feed serves it under: shipped Electron builds accept only this shape (next-handover.ts). */
export const moveFileName = (v) => `cipherline-next-${v}-setup.exe`;
const INSTALLER_RE = /^cipherline-next-\d+\.\d+\.\d+(?:-\d+)?-setup\.exe$/;

/** One feed block of src/update.rs (`STAGING_FEED` / `PROD_FEED`). */
export function readFeed(channel, src = readFileSync(join(HOST, 'src/update.rs'), 'utf8')) {
    const name = channel === 'latest' ? 'PROD_FEED' : channel === 'staging' ? 'STAGING_FEED' : null;
    if (!name) throw new Error(`channel must be latest or staging, got "${channel}"`);
    const at = src.indexOf(`pub const ${name}: Feed = Feed {`);
    if (at < 0) throw new Error(`${name} not found in src/update.rs`);
    const block = src.slice(at, src.indexOf('};', at));
    const field = (k) => (new RegExp(`\\b${k}: "([^"]+)"`).exec(block) ?? [])[1];
    const keys = [...(/keys: &\[([^\]]*)\]/.exec(block)?.[1] ?? '').matchAll(/"([A-Za-z0-9+/]{43}=)"/g)].map((m) => m[1]);
    const feed = { name, channel: field('channel'), manifest: field('manifest'), domain: field('domain'), keys };
    if (feed.channel !== channel || !feed.manifest || !feed.domain || !keys.length) throw new Error(`${name} is incomplete`);
    return feed;
}

const rawKey = (b64) => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(b64, 'base64')]), format: 'der', type: 'spki' });

/** Whether `sigText` signs `bytes` for `feed` (the message src/update.rs signed_message builds). */
export function verifyNextManifest(feed, bytes, sigText) {
    const t = String(sigText).replace(/\r?\n$/, '');
    if (!/^[A-Za-z0-9+/]{86}==$/.test(t)) return false;
    const msg = Buffer.from(`${feed.domain}:${feed.channel}:${feed.manifest}:${createHash('sha256').update(bytes).digest('hex')}`, 'utf8');
    return feed.keys.some((k) => { try { return verify(null, msg, rawKey(k), Buffer.from(t, 'base64')); } catch { return false; } });
}

/** `version`, the one file and its sha512/size, from a Next manifest (the shape tools/next-manifest.mjs writes). */
export function parseNextManifest(text) {
    const v = /^version: (\S+)$/m.exec(text)?.[1];
    const url = /^ {2}- url: (\S+)$/m.exec(text)?.[1];
    const sha512 = /^ {4}sha512: (\S+)$/m.exec(text)?.[1];
    const size = Number(/^ {4}size: (\d+)$/m.exec(text)?.[1]);
    if (!v || !url || !sha512 || !Number.isSafeInteger(size) || size <= 0) throw new Error('not a Next manifest');
    return { version: v, url, sha512, size };
}

/**
 * The `version:` Electron's updater compares. Electron and Next share one release number
 * (owner 2026-12-20), and Next's installer version is `X.Y.Z-<build>`, which semver ranks BELOW an
 * Electron `X.Y.Z` (and below `X.Y.Z-staging.N`), so electron-updater (allowDowngrade off) would never
 * offer the move. The move manifest therefore advertises a comparison version above every 0.x Electron:
 * `0.999.0-<build>`. Only electron-updater reads it; the installer file name and Next's own feed keep
 * the real number.
 */
export function moveVersion(version) {
    const m = /^\d+\.\d+\.\d+-(\d+)$/.exec(version) ?? /^\d+\.\d+\.\d+$/.exec(version);
    if (!m) throw new Error(`not a Next version: ${version}`);
    return `0.999.0-${m[1] ?? '0'}`;
}

/** The electron-builder manifest for `<channel>-move.yml`. */
export function moveManifest({ version, file, sha512, size, releaseDate }) {
    if (!INSTALLER_RE.test(file)) throw new Error(`${file} is not a Cipherline Next installer name`);
    return `version: ${moveVersion(version)}\nfiles:\n  - url: ${file}\n    sha512: ${sha512}\n    size: ${size}\npath: ${file}\nsha512: ${sha512}\nreleaseDate: '${releaseDate}'\n`;
}

function main() {
    const [channel, version, manifestPath, sigPath, installer, outDir] = process.argv.slice(2);
    const fail = (m) => { console.error(`next-move-manifest: ${m}`); process.exit(1); };
    if (!outDir) fail('usage: <channel> <version> <next-manifest> <next-sig> <installer> <out-dir>');
    let feed;
    try { feed = readFeed(channel); } catch (e) { fail(e.message); }
    const bytes = readFileSync(manifestPath);
    if (!verifyNextManifest(feed, bytes, readFileSync(sigPath, 'utf8'))) fail(`next/${feed.manifest} is not signed by a ${feed.name} key`);
    const m = parseNextManifest(bytes.toString('utf8'));
    if (m.version !== version) fail(`next/${feed.manifest} offers ${m.version}, not ${version}`);
    if (!NEXT_FEED_NAMES.some((f) => m.url === f(version))) fail(`unexpected installer name ${m.url}`);
    const inst = readFileSync(installer);
    if (createHash('sha512').update(inst).digest('base64') !== m.sha512 || statSync(installer).size !== m.size) fail('the installer does not match the signed manifest');
    mkdirSync(outDir, { recursive: true });
    const moveFile = moveFileName(version);
    copyFileSync(installer, join(outDir, moveFile));
    const out = `${channel}-move.yml`;
    writeFileSync(join(outDir, out), moveManifest({ version, file: moveFile, sha512: m.sha512, size: m.size, releaseDate: new Date().toISOString() }));
    console.log(`next-move-manifest: ${out} -> ${moveFile} (${m.size} bytes), from next/${feed.manifest} signed by ${feed.name}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
