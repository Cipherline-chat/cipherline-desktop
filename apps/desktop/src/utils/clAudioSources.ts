/**
 * Lazy loaders for the new audio engine's worklet source and WASM, same reason as speexSources.ts: nothing here may
 * enter the boot chunk; the first call that selects the engine pulls it in. The WASM comes from its own file, the base64
 * module is only the fallback (see fetchClAudioWasm).
 */

let workletSource: Promise<string> | null = null;
let wasmBytes: Promise<() => ArrayBuffer> | null = null;
let wasmModule: Promise<WebAssembly.Module> | null = null;

export function loadClAudioWorkletSource(): Promise<string> {
    if (!workletSource) {
        workletSource = import('./clAudioWorkletSource').then(m => m.CL_AUDIO_WORKLET_SOURCE);
        workletSource.catch(() => { workletSource = null; });
    }
    return workletSource;
}

/**
 * The engine's bytes from the bundled `cl_audio.wasm` file (3.9 MB), or null when it cannot be fetched (tests in Node, an
 * unexpected packaging). The base64 module (clAudioWasm.ts) is a 5.2 MB script whose source text and string literal the
 * renderer keeps for the rest of the session once a call has loaded it; fetched bytes are garbage once compiled. Same
 * origin as the JS chunks (connect-src 'self' on Electron and Next), same pattern as the rules engine (rules/index.ts).
 * Idea from Relined (Apache-2.0, Ben Daws), which fetches the file the same way.
 */
async function fetchClAudioWasm(): Promise<ArrayBuffer | null> {
    try {
        const { default: url } = await import('../audio/engine/cl_audio.wasm?url');
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        if (!WebAssembly.validate(buf)) throw new Error('not a wasm module');
        return buf;
    } catch {
        return null;
    }
}

/** A fresh copy of the engine's WASM bytes each call (the worklet gets its own via processorOptions). */
export async function loadClAudioWasmBytes(): Promise<ArrayBuffer> {
    // Not memoised when fetched: the file comes from the HTTP cache again, so no 3.9 MB copy stays alive between calls.
    const fetched = await fetchClAudioWasm();
    if (fetched) return fetched;
    if (!wasmBytes) {
        wasmBytes = import('./clAudioWasm').then(m => m.clAudioWasmBytes);
        wasmBytes.catch(() => { wasmBytes = null; });
    }
    return (await wasmBytes)();
}

/**
 * The engine's WASM compiled once per page and shared (memoised): hand it to workers and the worklet instead of bytes, so a second
 * owner (the Settings mic preview) does not compile 4 MB again. Callers fall back to loadClAudioWasmBytes() if this rejects or the
 * Module cannot be posted.
 */
export function loadClAudioWasmModule(): Promise<WebAssembly.Module> {
    if (!wasmModule) {
        wasmModule = fetchClAudioWasm().then(buf => buf
            ? WebAssembly.compile(buf)
            : import('./clAudioWasm').then(m => m.clAudioWasmModule()));
        wasmModule.catch(() => { wasmModule = null; });
    }
    return wasmModule;
}
