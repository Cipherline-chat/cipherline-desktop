#!/usr/bin/env node
/**
 * Build the phones' automations page and put it in a folder.
 *
 *   node apps/desktop/phone-automations/build.mjs                        -> apps/desktop/phone-automations/dist
 *   node .../build.mjs --out <folder>                                    -> that folder
 *   node .../build.mjs --phone-repo <cipherline-native checkout>         -> both folders below
 *   node .../build.mjs --android <checkout>                              -> <checkout>/android/app/src/main/assets/automations
 *   node .../build.mjs --ios <checkout>                                  -> <checkout>/ios/Cipherline/Resources/automations
 *
 * A folder that already holds something this script did not write is left alone.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ANDROID_DIR = 'android/app/src/main/assets/automations';
export const IOS_DIR = 'ios/Cipherline/Resources/automations';
/** Lists what the last build wrote, so the next one replaces exactly that. */
const MANIFEST = 'automations-build.json';

export function targetsFor(args) {
    const targets = [];
    for (let i = 0; i < args.length; i += 2) {
        const [flag, value] = [args[i], args[i + 1]];
        if (!value) throw new Error(`${flag} needs a folder`);
        if (flag === '--out') targets.push(path.resolve(value));
        else if (flag === '--android') targets.push(path.resolve(value, ANDROID_DIR));
        else if (flag === '--ios') targets.push(path.resolve(value, IOS_DIR));
        else if (flag === '--phone-repo') targets.push(path.resolve(value, ANDROID_DIR), path.resolve(value, IOS_DIR));
        else throw new Error(`unknown option ${flag}`);
    }
    return targets.length ? targets : [path.join(here, 'dist')];
}

const filesIn = (dir, under = '') => fs.readdirSync(path.join(dir, under), { withFileTypes: true })
    .flatMap(e => (e.isDirectory() ? filesIn(dir, path.join(under, e.name)) : [path.join(under, e.name)]))
    .sort();

/** Replace what an earlier build left in `dir` with the files of `from`. */
export function publish(from, dir) {
    fs.mkdirSync(dir, { recursive: true });
    const manifest = path.join(dir, MANIFEST);
    let before = [];
    if (fs.existsSync(manifest)) before = JSON.parse(fs.readFileSync(manifest, 'utf8')).files;
    else if (fs.readdirSync(dir).length && !(fs.existsSync(path.join(dir, 'app.js')) && fs.existsSync(path.join(dir, 'index.html')))) {
        throw new Error(`${dir} holds other files; pick an empty folder`);
    }
    for (const file of before) {
        const target = path.resolve(dir, file);
        if (target.startsWith(path.resolve(dir) + path.sep)) fs.rmSync(target, { force: true });
    }
    const files = filesIn(from);
    for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.copyFileSync(path.join(from, file), path.join(dir, file));
    }
    fs.writeFileSync(manifest, `${JSON.stringify({ files }, null, 1)}\n`);
    return files;
}

export async function buildInto(outDir) {
    const { build } = await import('vite');
    await build({ configFile: path.join(here, 'vite.config.ts'), logLevel: 'warn', build: { outDir, emptyOutDir: true } });
}

export function sizes(dir) {
    const files = filesIn(dir).filter(f => f !== MANIFEST);
    const bytes = f => fs.readFileSync(path.join(dir, f));
    const gz = f => zlib.gzipSync(bytes(f), { level: 9 }).length;
    return {
        files: files.length,
        total: files.reduce((n, f) => n + bytes(f).length, 0),
        totalGzip: files.reduce((n, f) => n + gz(f), 0),
        js: [bytes('app.js').length, gz('app.js')],
        css: [bytes('app.css').length, gz('app.css')],
        fonts: files.filter(f => f.endsWith('.woff2')).reduce((n, f) => n + bytes(f).length, 0),
        catalogs: files.filter(f => f.startsWith('locales')).reduce((n, f) => n + gz(f), 0),
    };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const targets = targetsFor(process.argv.slice(2));
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-automations-'));
    try {
        await buildInto(temp);
        for (const dir of targets) console.log(`${publish(temp, dir).length} files -> ${dir}`);
        const s = sizes(temp);
        const kb = n => `${Math.round(n / 1024)} KB`;
        console.log(`app.js ${kb(s.js[0])} (${kb(s.js[1])} gzip), app.css ${kb(s.css[0])} (${kb(s.css[1])} gzip), fonts ${kb(s.fonts)}, `
            + `all languages ${kb(s.catalogs)} gzip; whole folder ${kb(s.total)} (${kb(s.totalGzip)} gzip)`);
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
}
