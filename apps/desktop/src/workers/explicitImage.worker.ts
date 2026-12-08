/**
 * Explicit-image classifier worker (NSFWJS MobileNetV2 on TensorFlow.js).
 *
 * Privacy rule: see utils/explicitBlur/classifier.ts. This worker has no
 * network access of its own beyond ONE same-origin GET for the bundled weights
 * (public/nsfw/model.json + shard) and replies only to the thread that created
 * it. It logs nothing and keeps nothing between requests.
 *
 * Backend order (decision D2: blur works on every machine):
 *   1. WebGL, only on real GPU hardware (a software renderer such as SwiftShader
 *      or llvmpipe is detected and skipped, and a WebGL that turns out slow is
 *      abandoned after a timed self-test);
 *   2. WebAssembly, SIMD and threads when the environment supports them (the
 *      .wasm binaries are bundled under public/tfjs-wasm/ and fetched same-origin;
 *      tfjs would otherwise default to a CDN, so the path is ALWAYS set first);
 *   3. the pure-JS CPU backend.
 * The model is loaded lazily on the first `warm` or `classify`, never at startup.
 */
import * as tf from '@tensorflow/tfjs';
import { setWasmPaths } from '@tensorflow/tfjs-backend-wasm';
import { NSFWJS } from 'nsfwjs/core';
import { averageScores, MODEL_INPUT_SIZE, NSFW_CLASS_NAMES, needsSecondLook, scoresFromPredictions, type ExplicitScores } from '../utils/explicitBlur/classifier';
import type { TfBackend, WasmOptions, WorkerReply, WorkerRequest } from '../utils/explicitBlur/protocol';

// Typed by hand rather than `lib: webworker` (which collides with the DOM lib the rest of the app compiles under).
const ctxSelf = self as unknown as {
    postMessage(msg: unknown): void;
    onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
};

let modelUrl = '';
let wasmBase = '';
let forcedBackend: TfBackend | null = null;
let wasmOpts: WasmOptions = {};
let loading: Promise<Loaded> | null = null;
let queue: Promise<void> = Promise.resolve();

interface Loaded { model: NSFWJS; backend: TfBackend; loadMs: number; simd?: boolean; threads?: boolean }

/** A WebGL that classifies slower than this is not worth keeping over WebAssembly. */
const WEBGL_SLOW_MS = 350;
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render|microsoft basic/i;

function reply(msg: WorkerReply): void { ctxSelf.postMessage(msg); }

/** True only for a real GPU: a software rasteriser (or no WebGL at all) answers false. */
function hasHardwareWebgl(): boolean {
    try {
        if (typeof OffscreenCanvas === 'undefined') return false;
        const gl = new OffscreenCanvas(1, 1).getContext('webgl', { failIfMajorPerformanceCaveat: true }) as WebGLRenderingContext | null;
        if (!gl) return false;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
        return !SOFTWARE_RENDERER.test(name);
    } catch { return false; }
}

/** The ordered attempts for this device. A forced backend (benchmarks/tests) is tried first, then the rest. */
function backendPlan(forced: TfBackend | null, hardwareWebgl: boolean): TfBackend[] {
    const auto: TfBackend[] = [...(hardwareWebgl ? ['webgl' as const] : []), 'wasm', 'cpu'];
    if (!forced) return auto;
    return [forced, ...(['webgl', 'wasm', 'cpu'] as const).filter(b => b !== forced && (b !== 'webgl' || hardwareWebgl))];
}

async function activate(b: TfBackend): Promise<{ simd?: boolean; threads?: boolean }> {
    if (b === 'wasm') {
        if (!wasmBase) throw new Error('wasm path not set');
        setWasmPaths(wasmBase, false); // BEFORE the backend initialises: the default is a CDN download
        if (wasmOpts.simd === false) tf.env().set('WASM_HAS_SIMD_SUPPORT', false);
        if (wasmOpts.threads === false) tf.env().set('WASM_HAS_MULTITHREAD_SUPPORT', false);
    }
    if (!(await tf.setBackend(b))) throw new Error(`backend ${b} unavailable`);
    await tf.ready();
    if (b !== 'wasm') return {};
    return {
        simd: !!(await tf.env().getAsync('WASM_HAS_SIMD_SUPPORT')),
        threads: !!(await tf.env().getAsync('WASM_HAS_MULTITHREAD_SUPPORT')),
    };
}

async function loadOn(b: TfBackend): Promise<Loaded> {
    const t0 = performance.now();
    const caps = await activate(b);
    const model = new NSFWJS(modelUrl, { size: MODEL_INPUT_SIZE, type: 'layers' });
    await model.load(); // includes one warm-up prediction
    if (b === 'webgl' && !forcedBackend) {
        // Timed self-test: a WebGL that is present but slow (integrated, blocklisted, remote desktop) loses to WASM.
        const probe = tf.zeros([MODEL_INPUT_SIZE, MODEL_INPUT_SIZE, 3], 'int32') as tf.Tensor3D;
        const t = performance.now();
        await model.classify(probe, NSFW_CLASS_NAMES.length);
        probe.dispose();
        if (performance.now() - t > WEBGL_SLOW_MS) { model.dispose(); throw new Error('webgl too slow'); }
    }
    return { model, backend: b, loadMs: performance.now() - t0, ...caps };
}

function load(): Promise<Loaded> {
    if (!loading) {
        loading = (async () => {
            if (!modelUrl) throw new Error('model url not set');
            let last: unknown = null;
            for (const b of backendPlan(forcedBackend, hasHardwareWebgl())) {
                try { return await loadOn(b); } catch (err) { last = err; }
            }
            throw last instanceof Error ? last : new Error('no backend could load the model');
        })();
        // A failed load must be retryable, not cached forever.
        loading.catch(() => { loading = null; });
    }
    return loading;
}

/** Composite on white (so a transparent PNG is not read as black), then to a 224x224x3 tensor. */
function toTensor(bitmap: ImageBitmap): tf.Tensor3D {
    const canvas = new OffscreenCanvas(MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
    const g = canvas.getContext('2d');
    if (!g) throw new Error('no 2d context');
    g.fillStyle = 'white';
    g.fillRect(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
    g.drawImage(bitmap, 0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
    return tf.browser.fromPixels(g.getImageData(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE));
}

/** One score of the input; a borderline hit is scored again mirrored and averaged (classifier.ts SECOND_LOOK_BELOW). */
async function score(model: NSFWJS, input: tf.Tensor3D): Promise<ExplicitScores> {
    const first = scoresFromPredictions(await model.classify(input, NSFW_CLASS_NAMES.length));
    if (!first) throw new Error('malformed model output');
    if (!needsSecondLook(first)) return first;
    let mirrored: tf.Tensor3D | null = null;
    try {
        mirrored = tf.reverse(input, 1);
        const second = scoresFromPredictions(await model.classify(mirrored, NSFW_CLASS_NAMES.length));
        return second ? averageScores(first, second) : first;
    } catch {
        return first; // a second look that fails never clears a hit
    } finally {
        mirrored?.dispose();
    }
}

async function classify(id: number, bitmap: ImageBitmap): Promise<void> {
    try {
        const { model } = await load();
        const t0 = performance.now();
        const input = toTensor(bitmap);
        bitmap.close();
        const scores = await score(model, input);
        input.dispose();
        reply({ type: 'result', id, scores: NSFW_CLASS_NAMES.map(n => scores[n]), inferMs: performance.now() - t0 });
    } catch (err) {
        try { bitmap.close(); } catch { /* already closed */ }
        reply({ type: 'error', id, message: err instanceof Error ? err.message : 'classify failed' });
    }
}

ctxSelf.onmessage = (e) => {
    const m = e.data;
    switch (m.type) {
        case 'init':
            if (typeof m.modelUrl === 'string') modelUrl = m.modelUrl;
            if (typeof m.wasmBase === 'string') wasmBase = m.wasmBase;
            forcedBackend = m.backend === 'cpu' || m.backend === 'webgl' || m.backend === 'wasm' ? m.backend : null;
            wasmOpts = m.wasm && typeof m.wasm === 'object' ? { simd: m.wasm.simd, threads: m.wasm.threads } : {};
            return;
        case 'warm':
            load().then(
                r => reply({ type: 'ready', id: m.id, backend: r.backend, loadMs: r.loadMs, ...(r.simd !== undefined ? { simd: r.simd } : {}), ...(r.threads !== undefined ? { threads: r.threads } : {}) }),
                err => reply({ type: 'error', id: m.id, message: err instanceof Error ? err.message : 'load failed' }),
            );
            return;
        case 'classify':
            // Strictly one inference at a time: bounds peak tensor memory.
            queue = queue.then(() => classify(m.id, m.bitmap));
            return;
        case 'dispose':
            loading?.then(r => r.model.dispose()).catch(() => {});
            loading = null;
            return;
    }
};
