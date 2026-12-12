import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// relined-ports (2026-12-11): the voice engine's bytes come from the bundled cl_audio.wasm file, and the 5.2 MB base64
// module is only a fallback, so the renderer does not keep its source text after a call.
const wasm = readFileSync(join(__dirname, '../audio/engine/cl_audio.wasm'));
async function load() { vi.resetModules(); return import('./clAudioSources'); }

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.doUnmock('./clAudioWasm'); });

describe('cl-audio engine bytes', { timeout: 30_000 }, () => {
    it('compiles the Module from the bundled .wasm file, never touching the base64 module', async () => {
        const fetchMock = vi.fn(async () => new Response(wasm, { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const base64 = vi.fn();
        vi.doMock('./clAudioWasm', () => { base64(); return { clAudioWasmModule: () => Promise.reject(new Error('x')), clAudioWasmBytes: () => new ArrayBuffer(0) }; });
        const m = await load();
        const mod = await m.loadClAudioWasmModule();
        expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toMatch(/cl_audio.*\.wasm/);
        expect(WebAssembly.Module.exports(mod).map(e => e.name)).toEqual(expect.arrayContaining(['cla_new', 'memory']));
        expect(await m.loadClAudioWasmModule()).toBe(mod);
        const bytes = await m.loadClAudioWasmBytes();
        expect(bytes.byteLength).toBe(wasm.byteLength);
        expect(base64).not.toHaveBeenCalled();
    });

    it.each([
        ['a network error', async () => { throw new TypeError('Failed to fetch'); }],
        ['an HTTP error', async () => new Response('nope', { status: 404 })],
        ['something that is not wasm (an HTML fallback page)', async () => new Response('<!doctype html>', { status: 200 })],
    ])('falls back to the embedded copy on %s', async (_name, impl) => {
        vi.stubGlobal('fetch', vi.fn(impl));
        const m = await load();
        const mod = await m.loadClAudioWasmModule();
        expect(WebAssembly.Module.exports(mod).map(e => e.name)).toEqual(expect.arrayContaining(['cla_new', 'memory']));
        expect((await m.loadClAudioWasmBytes()).byteLength).toBe(wasm.byteLength);
    });
});
