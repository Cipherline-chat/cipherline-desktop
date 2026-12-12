import { describe, it, expect, vi, afterEach } from 'vitest';

afterEach(() => { vi.restoreAllMocks(); });
async function load() { vi.resetModules(); return import('./clAudioWasm'); }

describe('clAudioWasmModule: the engine is compiled once per page', () => {
    it('concurrent and later callers share one compile (same promise, same Module)', async () => {
        const m = await load();
        const spy = vi.spyOn(WebAssembly, 'compile');
        const [a, b] = await Promise.all([m.clAudioWasmModule(), m.clAudioWasmModule()]);
        const c = await m.clAudioWasmModule();
        expect(a).toBeInstanceOf(WebAssembly.Module);
        expect(b).toBe(a);
        expect(c).toBe(a);
        expect(spy).toHaveBeenCalledTimes(1);
    });

    it('the Module is the real engine: it exports the cla_ entry points', async () => {
        const m = await load();
        const names = WebAssembly.Module.exports(await m.clAudioWasmModule()).map(e => e.name);
        expect(names).toEqual(expect.arrayContaining(['cla_new', 'cla_push', 'memory']));
    });

    it('a failed compile is not cached: a later call compiles again', async () => {
        const m = await load();
        const spy = vi.spyOn(WebAssembly, 'compile').mockRejectedValueOnce(new Error('boom'));
        await expect(m.clAudioWasmModule()).rejects.toThrow('boom');
        await Promise.resolve();
        expect(await m.clAudioWasmModule()).toBeInstanceOf(WebAssembly.Module);
        expect(spy).toHaveBeenCalledTimes(2);
    });

    it('clAudioWasmBytes still returns a fresh copy each call', async () => {
        const m = await load();
        const a = m.clAudioWasmBytes(), b = m.clAudioWasmBytes();
        expect(a).not.toBe(b);
        expect(a.byteLength).toBe(b.byteLength);
    });
});
