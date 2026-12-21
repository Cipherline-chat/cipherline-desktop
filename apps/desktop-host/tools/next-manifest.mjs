// Writes and signs Cipherline Next's update manifest (src/update.rs reads it).
//   node tools/next-manifest.mjs <installer.exe> <version> <out-dir>
// Env UPDATE_MANIFEST_SIGNING_KEY: the manifest key of that feed (same forms as
// apps/desktop/scripts/sign-update-manifest.mjs). Env CL_NEXT_CHANNEL: `latest`
// for a production build (src/update.rs PROD_FEED, stable key, latest.yml);
// anything else is staging (STAGING_FEED, staging key, staging.yml). Writes
// <out-dir>/<file>.exe (copied under a URL-safe name), the manifest and its .sig.
// Refuses to sign with a key whose public half is not in that feed's keys, and
// verifies its own signature before exiting.
import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePrivateKey } from '../../desktop/scripts/sign-update-manifest.mjs';

const host = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(host, 'src/update.rs'), 'utf8');
const FEED_NAME = process.env.CL_NEXT_CHANNEL === 'latest' ? 'PROD_FEED' : 'STAGING_FEED';
const at = src.indexOf(`pub const ${FEED_NAME}: Feed = Feed {`);
const feed = at < 0 ? '' : src.slice(at, src.indexOf('};', at));
const field = (k) => (new RegExp(`\\b${k}: "([^"]+)"`).exec(feed) ?? [])[1];
const DOMAIN = field('domain');
const CHANNEL = field('channel');
const MANIFEST = field('manifest');
const KEYS = [...(/keys: &\[([^\]]*)\]/.exec(feed)?.[1] ?? '').matchAll(/"([A-Za-z0-9+/]{43}=)"/g)].map((m) => m[1]);

const [installer, version, outDir] = process.argv.slice(2);
const fail = (m) => { console.error(`next-manifest: ${m}`); process.exit(1); };
if (!installer || !version || !outDir) fail('usage: <installer.exe> <version> <out-dir>');
if (!/^\d+\.\d+\.\d+(-\d+)?$/.test(version)) fail(`version must be MAJOR.MINOR.PATCH[-BUILD] (tools/next-version.mjs), got ${version}`);
if (!DOMAIN || !CHANNEL || !MANIFEST || !KEYS.length) fail(`could not read ${FEED_NAME} from src/update.rs`);

const key = parsePrivateKey(process.env.UPDATE_MANIFEST_SIGNING_KEY);
if (!key) fail('UPDATE_MANIFEST_SIGNING_KEY is not set');
const pub = createPublicKey(key);
const rawPub = Buffer.from(pub.export({ format: 'jwk' }).x, 'base64url').toString('base64');
if (!KEYS.includes(rawPub)) fail(`the signing key is not one of ${FEED_NAME}.keys in src/update.rs`);

mkdirSync(outDir, { recursive: true });
// Plain "Cipherline" in the name people see (website download, Windows prompts). The move feed
// for Electron keeps its own legacy name (tools/next-move-manifest.mjs).
const file = `Cipherline-Setup-${version}.exe`;
copyFileSync(installer, join(outDir, file));
const bytes = readFileSync(join(outDir, file));
const sha512 = createHash('sha512').update(bytes).digest('base64');
const size = statSync(join(outDir, file)).size;
const manifest = `version: ${version}\nfiles:\n  - url: ${file}\n    sha512: ${sha512}\n    size: ${size}\npath: ${file}\nsha512: ${sha512}\nreleaseDate: '${new Date().toISOString()}'\n`;
const manifestBytes = Buffer.from(manifest, 'utf8');
const message = Buffer.from(`${DOMAIN}:${CHANNEL}:${MANIFEST}:${createHash('sha256').update(manifestBytes).digest('hex')}`, 'utf8');
const sig = sign(null, message, key).toString('base64');
if (!verify(null, message, pub, Buffer.from(sig, 'base64'))) fail('self-check of the signature failed');
writeFileSync(join(outDir, MANIFEST), manifestBytes);
writeFileSync(join(outDir, `${MANIFEST}.sig`), `${sig}\n`);
console.log(`next-manifest: ${MANIFEST} for ${version} (${file}, ${size} bytes), signed for ${CHANNEL}`);
