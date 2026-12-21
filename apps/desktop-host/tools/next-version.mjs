// Cipherline Next's version for one CI build.
//   node tools/next-version.mjs <build-number> [feed-manifest-url]
//
// Next carries the same release version as the phone apps (owner 2026-12-11:
// "raise the version to match the current phone version"). That number lives in
// apps/desktop-host/VERSION (MAJOR.MINOR.PATCH, e.g. 0.2.5) and is what people see
// and what the API gets in X-Cipherline-Version.
//
// The updater needs every build to be newer than the last, and many Next builds
// share one release version, so the installer's version adds the CI run number as
// a numeric pre-release: 0.2.5-86, 0.2.5-87, ... (like the phones' build numbers).
// In semver order 0.1.<anything> < 0.2.5-86 < 0.2.5-87 < 0.2.6-90, and src/update.rs
// (including the copy already installed as 0.1.85) orders them the same way.
//
// With a feed URL it also refuses a version that is not newer than the one the feed
// already offers: such a build would never reach anyone. An unreadable feed only
// warns (the first build, or a network blip, must not block the build).
//
// Prints `app=<release version>` and `version=<installer version>` for $GITHUB_OUTPUT.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CORE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** The release version and the installer version for one build, or throws. */
export function buildVersion(base, build) {
    const app = String(base).trim();
    if (!CORE.test(app)) throw new Error(`VERSION must be MAJOR.MINOR.PATCH, got "${app}"`);
    const n = String(build).trim();
    if (!/^[1-9]\d*$/.test(n)) throw new Error(`build number must be a positive integer, got "${n}"`);
    return { app, version: `${app}-${n}` };
}

/** `MAJOR.MINOR.PATCH[-pre]` → parts; the same rules as parse_version in src/update.rs. */
export function parseVersion(v) {
    const i = v.indexOf('-');
    const core = i < 0 ? v : v.slice(0, i);
    const pre = i < 0 ? null : v.slice(i + 1);
    if (pre === '') return null;
    const parts = core.split('.');
    if (parts.length !== 3 || !parts.every((p) => /^\d+$/.test(p))) return null;
    return { core: parts.map(Number), pre };
}

/** Whether `candidate` is newer than `current`: the same order as is_newer in src/update.rs. */
export function isNewer(candidate, current) {
    const a = parseVersion(candidate);
    const b = parseVersion(current);
    if (!a || !b) return false;
    for (let k = 0; k < 3; k++) if (a.core[k] !== b.core[k]) return a.core[k] > b.core[k];
    if (a.pre === null) return b.pre !== null;
    if (b.pre === null) return false;
    const key = (s) => s.split('.').map((p) => (/^\d+$/.test(p) ? [0, Number(p), ''] : [1, 0, p]));
    const x = key(a.pre);
    const y = key(b.pre);
    for (let k = 0; k < Math.min(x.length, y.length); k++) {
        for (let j = 0; j < 3; j++) if (x[k][j] !== y[k][j]) return x[k][j] > y[k][j];
    }
    return x.length > y.length;
}

/** The `version:` line of an update manifest, or null. */
export function manifestVersion(text) {
    const m = /^version:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(text);
    return m ? m[1] : null;
}

async function main() {
    const [build, feedUrl] = process.argv.slice(2);
    const host = join(dirname(fileURLToPath(import.meta.url)), '..');
    const { app, version } = buildVersion(readFileSync(join(host, 'VERSION'), 'utf8'), build ?? '');
    if (feedUrl) {
        let live = null;
        try {
            const r = await fetch(feedUrl, { cache: 'no-store' });
            if (r.ok) live = manifestVersion(await r.text());
            else console.error(`next-version: warning: ${feedUrl} answered ${r.status}; not compared`);
        } catch (e) {
            console.error(`next-version: warning: could not read ${feedUrl} (${e.message}); not compared`);
        }
        if (live && !isNewer(version, live)) {
            throw new Error(`${version} is not newer than ${live}, which the feed already offers: installed copies would never update to it. Raise VERSION.`);
        }
        if (live) console.error(`next-version: ${version} is newer than the feed's ${live}`);
    }
    console.log(`app=${app}`);
    console.log(`version=${version}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    main().catch((e) => { console.error(`next-version: ${e.message}`); process.exit(1); });
}
