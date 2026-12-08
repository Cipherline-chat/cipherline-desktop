import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { tfjsWasmPlugin, tfjsWasmDir, TFJS_WASM_FILES } from '../../vite-plugin-tfjs-wasm';

const APP = resolve(__dirname, '..', '..');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

type Mw = (req: { url?: string }, res: { setHeader: (k: string, v: string) => void; end: (b: Buffer) => void }, next: (e?: unknown) => void) => void;

/** Runs the plugin's dev-server middleware for one URL and reports what it did. */
function serve(url: string): { passed: boolean; type?: string; body?: Buffer } {
    let mw: Mw | null = null;
    const plugin = tfjsWasmPlugin({ fromDir: APP });
    (plugin.configureServer as (s: unknown) => void)({ middlewares: { use: (f: Mw) => { mw = f; } } });
    const headers: Record<string, string> = {};
    let body: Buffer | undefined; let passed = false;
    mw!({ url }, { setHeader: (k, v) => { headers[k] = v; }, end: (b) => { body = b; } }, () => { passed = true; });
    return { passed, type: headers['Content-Type'], body };
}

describe('tfjs wasm binaries come from the installed package', () => {
    it('the package ships all three files', () => {
        const dir = tfjsWasmDir(APP);
        for (const f of TFJS_WASM_FILES) expect(existsSync(join(dir, f)), f).toBe(true);
    });

    it('the build emits each file at tfjs-wasm/<name> with the package bytes', () => {
        const emitted: Array<{ fileName: string; source: Uint8Array }> = [];
        const plugin = tfjsWasmPlugin({ fromDir: APP });
        (plugin.generateBundle as (this: unknown) => void).call({ emitFile: (a: { fileName: string; source: Uint8Array }) => { emitted.push(a); return 'x'; } });
        expect(emitted.map(e => e.fileName).sort()).toEqual(TFJS_WASM_FILES.map(f => `tfjs-wasm/${f}`).sort());
        const dir = tfjsWasmDir(APP);
        for (const e of emitted) expect(sha(e.source)).toBe(sha(readFileSync(join(dir, e.fileName.slice('tfjs-wasm/'.length)))));
    });

    it('the dev server answers the three names as application/wasm and passes everything else on', () => {
        for (const f of TFJS_WASM_FILES) {
            const r = serve(`/tfjs-wasm/${f}?v=1`);
            expect(r.passed, f).toBe(false);
            expect(r.type).toBe('application/wasm');
            expect(r.body!.subarray(0, 4)).toEqual(Buffer.from([0x00, 0x61, 0x73, 0x6d])); // "\0asm"
        }
        for (const other of ['/tfjs-wasm/../package.json', '/tfjs-wasm/evil.wasm', '/tfjs-wasm/', '/index.html', '/x/tfjs-wasm/tfjs-backend-wasm.wasm']) {
            expect(serve(other).passed, other).toBe(true);
        }
    });

    it('no copy is committed under public/ any more (a checked-in binary cannot be reviewed)', () => {
        expect(existsSync(join(APP, 'public', 'tfjs-wasm'))).toBe(false);
    });
});
