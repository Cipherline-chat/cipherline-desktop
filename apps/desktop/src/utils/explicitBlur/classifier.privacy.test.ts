/**
 * THE PRIVACY RULE, as a test. The explicit-image comfort filter is local only:
 * no result, score, hash or flag ever leaves the device. This suite fails if any
 * file of the feature imports a network / API / realtime / telemetry layer, or
 * uses a network primitive other than the single guarded blob: read in client.ts,
 * and if anything about a verdict is written to disk or the console.
 *
 * If you are here because this test failed: do not loosen it. A purely local
 * blur/warn is allowed under CLAUDE.md; reporting any output of this feature is not.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const SRC = path.resolve(__dirname, '..', '..');

function walk(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
        const p = path.join(dir, e.name);
        return e.isDirectory() ? walk(p) : [p];
    });
}

const isTest = (f: string) => /\.test\.tsx?$/.test(f);
const FEATURE_FILES = [
    ...walk(path.join(SRC, 'utils', 'explicitBlur')),
    ...walk(path.join(SRC, 'components', 'explicit')),
    path.join(SRC, 'workers', 'explicitImage.worker.ts'),
    path.join(SRC, 'styles', 'explicit-blur.css'),
].filter(f => !isTest(f));

const code = (f: string) => fs.readFileSync(f, 'utf8')
    // strip comments so the docs that DESCRIBE the rule do not trip the scan
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const importsOf = (src: string) => [...src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1]);

/** Bare-module or relative imports that would carry data off the device. */
const FORBIDDEN_IMPORT = /(^|\/)(axios|socket\.io|ws|api|apiPath|apiUrl|http|https|net|request|telemetry|analytics|logger|log|sentry|useRealtime|realtime|gateway|reportClient|reports?)(\/|$|\.)|constants$|electron-log|electronAPI/i;

describe('comfort filter privacy: nothing leaves the device', () => {
    it('covers the files it claims to cover', () => {
        const names = FEATURE_FILES.map(f => path.relative(SRC, f));
        expect(names).toEqual(expect.arrayContaining([
            'utils/explicitBlur/classifier.ts', 'utils/explicitBlur/client.ts', 'utils/explicitBlur/settings.ts',
            'workers/explicitImage.worker.ts', 'components/explicit/ExplicitMedia.tsx', 'components/explicit/useExplicitVerdict.ts',
        ]));
    });

    it('imports no API client, HTTP layer, realtime/WebSocket layer, reporting or telemetry module', () => {
        const offenders: string[] = [];
        for (const f of FEATURE_FILES) {
            for (const spec of importsOf(code(f))) {
                if (FORBIDDEN_IMPORT.test(spec)) offenders.push(`${path.relative(SRC, f)} -> ${spec}`);
            }
        }
        expect(offenders).toEqual([]);
    });

    it('uses no network primitive except the one guarded blob: read', () => {
        const offenders: string[] = [];
        for (const f of FEATURE_FILES) {
            const src = code(f);
            for (const re of [/XMLHttpRequest/, /sendBeacon/, /WebSocket/, /EventSource/, /axios/, /window\.electronAPI/, /ipcRenderer/, /navigator\.connection/]) {
                if (re.test(src)) offenders.push(`${path.relative(SRC, f)} uses ${re}`);
            }
            if (/\bfetch\s*\(/.test(src) && !f.endsWith(path.join('explicitBlur', 'client.ts'))) offenders.push(`${path.relative(SRC, f)} calls fetch`);
        }
        expect(offenders).toEqual([]);
    });

    it('client.ts reads only through isLocalImageUrl: its single fetch is behind that guard', () => {
        const src = code(path.join(SRC, 'utils', 'explicitBlur', 'client.ts'));
        expect(src.match(/\bfetch\s*\(/g)).toHaveLength(1);
        // the one fetch lives in blobOf(url); every method that calls it checks isLocalImageUrl(url) first
        expect(src.indexOf('const blobOf')).toBeGreaterThan(-1);
        for (const method of ['classifyImageUrl(url, cacheKey)', 'classifyFramesUrl(url, cacheKey)']) {
            const body = src.slice(src.indexOf(method));
            expect(body.indexOf('isLocalImageUrl(url)')).toBeGreaterThan(-1);
            expect(body.indexOf('isLocalImageUrl(url)')).toBeLessThan(body.indexOf('blobOf(url)'));
        }
        expect(src.match(/blobOf\(url\)/g)).toHaveLength(2);
        // the worker's only network touch is tf.loadLayersModel on the bundled, same-origin model URL
        const worker = code(path.join(SRC, 'workers', 'explicitImage.worker.ts'));
        expect(worker).not.toMatch(/https?:\/\//);
    });

    it('nothing about a verdict is logged or written to disk', () => {
        const offenders: string[] = [];
        for (const f of FEATURE_FILES) {
            const src = code(f);
            for (const re of [/console\.\w+/, /localStorage/, /sessionStorage/, /indexedDB/, /secureStore\b/]) {
                if (re.test(src)) offenders.push(`${path.relative(SRC, f)} uses ${re}`);
            }
            // The ONLY persistence is the user's own setting, in settings.ts, and only via secureLocalStore.
            if (/secureLocalStore/.test(src) && !f.endsWith(path.join('explicitBlur', 'settings.ts'))) offenders.push(`${path.relative(SRC, f)} touches secureLocalStore`);
        }
        expect(offenders).toEqual([]);
    });

    it('D2: the WASM backend loads its binaries from the bundled folder; the CDN default can never be reached', () => {
        const worker = code(path.join(SRC, 'workers', 'explicitImage.worker.ts'));
        // the path is always set, and always before the wasm backend is switched on
        expect(worker).toMatch(/setWasmPaths\(wasmBase, false\)/);
        expect(worker.indexOf('setWasmPaths(')).toBeLessThan(worker.indexOf('tf.setBackend(b)'));
        // no base path = the wasm backend refuses to start (tfjs would otherwise download from a CDN)
        expect(worker).toMatch(/if \(!wasmBase\) throw/);
        // the base is a same-origin URL resolved against the page, like the model
        const client = code(path.join(SRC, 'utils', 'explicitBlur', 'client.ts'));
        expect(client).toMatch(/new URL\('tfjs-wasm\/', document\.baseURI\)/);
        // the three binaries ship inside the app, next to the model: the build emits them from the installed package
        // (vite-plugin-tfjs-wasm.ts; tfjsWasmPlugin.test.ts checks the bytes), the dev server serves them same-origin
        const viteConfig = fs.readFileSync(path.resolve(SRC, '..', 'vite.config.ts'), 'utf8');
        expect(viteConfig).toMatch(/plugins: \[[^\]]*tfjsWasmPlugin\(/);
        const plugin = fs.readFileSync(path.resolve(SRC, '..', 'vite-plugin-tfjs-wasm.ts'), 'utf8');
        expect(plugin).toMatch(/fileName: `tfjs-wasm\/\$\{f\}`/);
        for (const f of ['tfjs-backend-wasm-simd.wasm', 'tfjs-backend-wasm-threaded-simd.wasm', 'tfjs-backend-wasm.wasm']) expect(plugin).toContain(`'${f}'`);
        for (const f of FEATURE_FILES) expect(code(f)).not.toMatch(/jsdelivr|unpkg|cdnjs|googleapis|storage\.googleapis/i);
    });

    it('D2: the app CSP already allows WebAssembly compilation and blob workers (rnnoise uses the same grant)', () => {
        const main = fs.readFileSync(path.resolve(SRC, '..', 'electron', 'main.ts'), 'utf8');
        expect(main).toMatch(/script-src 'self' blob: 'wasm-unsafe-eval'/);
        expect(main).toContain('"worker-src \'self\' blob:"');
    });

    it('the module header states the rule (so the next reader cannot miss it)', () => {
        const head = fs.readFileSync(path.join(SRC, 'utils', 'explicitBlur', 'classifier.ts'), 'utf8').slice(0, 2500);
        expect(head).toMatch(/PRIVACY RULE/);
        expect(head).toMatch(/NEVER REPORTS/);
        expect(head).toMatch(/NOT a CSAM detector/);
    });

    it('the settings key is classified in the backup registry as a plain preference', async () => {
        const { classifyKvKey } = await import('../../services/backupRegistry');
        expect(classifyKvKey('cipherline_explicit_blur_settings', 'u1')).toBe('include');
    });
});
