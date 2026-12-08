/**
 * The worker's side of the message protocol, with TensorFlow.js and NSFWJS replaced by stubs
 * (the model itself is exercised by harness/explicit-bench.mjs). Privacy rule: see
 * utils/explicitBlur/classifier.ts; the worker only ever replies to its creator.
 *
 * Decision D2: the backend order is WebGL (real GPU only) -> WebAssembly -> CPU, and a machine with no GPU
 * must land on WASM, never on the 2.8 s CPU path and never on a software WebGL.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NSFW_CLASS_NAMES } from '../utils/explicitBlur/classifier';
import type { WorkerReply, WorkerRequest } from '../utils/explicitBlur/protocol';
import { labelFor } from '../utils/explicitBlur/sharedAssets';

const calls = vi.hoisted(() => ({ order: [] as string[] }));
const tf = vi.hoisted(() => {
    const flags: Record<string, boolean> = { WASM_HAS_SIMD_SUPPORT: true, WASM_HAS_MULTITHREAD_SUPPORT: true };
    return {
        flags,
        setBackend: vi.fn(async (_b: string) => true),
        ready: vi.fn(async () => {}),
        zeros: vi.fn(() => ({ dispose: vi.fn() })),
        reverse: vi.fn((_t: unknown, _axis: number) => ({ mirrored: true, dispose: vi.fn() })),
        browser: { fromPixels: vi.fn(() => ({ dispose: vi.fn() })) },
        env: () => ({
            set: (k: string, v: boolean) => { flags[k] = v; },
            getAsync: async (k: string) => flags[k],
        }),
    };
});
vi.mock('@tensorflow/tfjs', () => tf);
const wasm = vi.hoisted(() => ({ setWasmPaths: vi.fn((_p: string, _f?: boolean) => {}) }));
vi.mock('@tensorflow/tfjs-backend-wasm', () => wasm);

const model = vi.hoisted(() => ({
    ctorArgs: [] as unknown[],
    load: vi.fn(async () => {}),
    classify: vi.fn(async () => [] as Array<{ className: string; probability: number }>),
}));
vi.mock('nsfwjs/core', () => ({
    NSFWJS: class {
        constructor(...args: unknown[]) { model.ctorArgs = args; }
        load = model.load;
        classify = model.classify;
        dispose = vi.fn();
    },
}));

const sent: WorkerReply[] = [];
let onmessage: ((e: { data: WorkerRequest }) => void) | null = null;
const g = globalThis as unknown as Record<string, unknown>;

const PREDS = NSFW_CLASS_NAMES.map((className, i) => ({ className, probability: [0.01, 0.02, 0.05, 0.9, 0.02][i] }));
const bitmap = () => ({ close: vi.fn() }) as unknown as ImageBitmap;
const send = (m: WorkerRequest) => onmessage!({ data: m });
const settle = () => new Promise<void>(r => setTimeout(r, 0));
const backendsTried = () => tf.setBackend.mock.calls.map(c => c[0]);

/** What the worker's OffscreenCanvas says about WebGL. null = no WebGL at all. */
let glRenderer: string | null = 'NVIDIA GeForce RTX 2060/PCIe/SSE2';
let failIfCaveatSeen: boolean | undefined;

beforeEach(async () => {
    vi.resetModules();
    sent.length = 0; calls.order.length = 0;
    glRenderer = 'NVIDIA GeForce RTX 2060/PCIe/SSE2'; failIfCaveatSeen = undefined;
    tf.flags.WASM_HAS_SIMD_SUPPORT = true; tf.flags.WASM_HAS_MULTITHREAD_SUPPORT = true;
    tf.setBackend.mockReset(); tf.setBackend.mockImplementation(async (b: string) => { calls.order.push(`backend:${b}`); return true; });
    tf.zeros.mockClear(); tf.reverse.mockClear(); tf.browser.fromPixels.mockClear();
    wasm.setWasmPaths.mockReset(); wasm.setWasmPaths.mockImplementation(() => { calls.order.push('paths'); });
    model.load.mockReset(); model.load.mockImplementation(async () => {});
    model.classify.mockReset(); model.classify.mockImplementation(async () => PREDS);
    g.OffscreenCanvas = class {
        getContext(kind: string, attrs?: { failIfMajorPerformanceCaveat?: boolean }) {
            if (kind === 'webgl') {
                failIfCaveatSeen = attrs?.failIfMajorPerformanceCaveat;
                if (glRenderer === null) return null;
                return { getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 37446 }), getParameter: () => glRenderer };
            }
            return { fillStyle: '', fillRect() {}, drawImage() {}, getImageData: () => ({}) };
        }
    };
    const self_ = { postMessage: (m: WorkerReply) => { sent.push(m); }, onmessage: null as unknown };
    g.self = self_;
    await import('./explicitImage.worker');
    onmessage = self_.onmessage as typeof onmessage;
});
afterEach(() => { vi.restoreAllMocks(); });

const INIT = { type: 'init', modelUrl: 'http://127.0.0.1:5174/nsfw/model.json', wasmBase: 'http://127.0.0.1:5174/tfjs-wasm/' } as const;

describe('explicit image worker protocol', () => {
    it('loads nothing at startup: no model, no backend until the first warm / classify', () => {
        expect(model.load).not.toHaveBeenCalled();
        expect(tf.setBackend).not.toHaveBeenCalled();
        expect(sent).toEqual([]);
    });

    it('init sets the model URL; warm loads the MobileNetV2 layers model at 224 and reports backend + load time', async () => {
        send(INIT);
        send({ type: 'warm', id: 7 });
        await settle();
        expect(model.ctorArgs).toEqual(['http://127.0.0.1:5174/nsfw/model.json', { size: 224, type: 'layers' }]);
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ type: 'ready', id: 7, backend: 'webgl' });
        expect((sent[0] as Extract<WorkerReply, { type: 'ready' }>).loadMs).toBeGreaterThanOrEqual(0);
    });

    it('classify returns the five probabilities in the shared class order, echoing the request id', async () => {
        send(INIT);
        const bm = bitmap();
        send({ type: 'classify', id: 42, bitmap: bm });
        await settle(); await settle();
        expect(sent).toHaveLength(1);
        const r = sent[0] as Extract<WorkerReply, { type: 'result' }>;
        expect(r).toMatchObject({ type: 'result', id: 42 });
        expect(r.scores).toEqual([0.01, 0.02, 0.05, 0.9, 0.02]); // Drawing, Hentai, Neutral, Porn, Sexy
        expect(r.inferMs).toBeGreaterThanOrEqual(0);
        expect(bm.close).toHaveBeenCalled();                      // the transferred bitmap is released
    });

    it('answers many classify requests one at a time, in order', async () => {
        send(INIT);
        for (const id of [1, 2, 3]) send({ type: 'classify', id, bitmap: bitmap() });
        await settle(); await settle(); await settle(); await settle();
        expect(sent.map(m => m.id)).toEqual([1, 2, 3]);
    });

    it('a malformed model output is an error reply, not a verdict', async () => {
        model.classify.mockImplementation(async () => [{ className: 'Porn', probability: 0.9 }]);
        send({ ...INIT, backend: 'cpu' });
        send({ type: 'classify', id: 5, bitmap: bitmap() });
        await settle(); await settle();
        expect(sent[0]).toMatchObject({ type: 'error', id: 5 });
    });

    it('classify before init is an error reply (no model URL), never a guess', async () => {
        send({ type: 'classify', id: 9, bitmap: bitmap() });
        await settle(); await settle();
        expect(sent[0]).toMatchObject({ type: 'error', id: 9 });
    });
});

describe('D2 backend order: WebGL (real GPU) -> WebAssembly -> CPU', () => {
    it('a real GPU gets WebGL, and WASM is not even initialised', async () => {
        send(INIT); send({ type: 'warm', id: 1 }); await settle();
        expect(backendsTried()).toEqual(['webgl']);
        expect(wasm.setWasmPaths).not.toHaveBeenCalled();
        expect(failIfCaveatSeen).toBe(true); // the probe asks the browser to refuse a software renderer
    });

    it('a software renderer (SwiftShader) is skipped: a no-GPU machine goes to WASM, not to 200 ms software WebGL', async () => {
        glRenderer = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)';
        send(INIT); send({ type: 'warm', id: 1 }); await settle();
        expect(backendsTried()).toEqual(['wasm']);
        expect(sent[0]).toMatchObject({ type: 'ready', backend: 'wasm', simd: true, threads: true });
    });

    it.each(['llvmpipe (LLVM 15.0.7, 256 bits)', 'Microsoft Basic Render Driver', 'Mesa Software Rasterizer'])('%s counts as software', async (name) => {
        glRenderer = name;
        send(INIT); send({ type: 'warm', id: 1 }); await settle();
        expect(backendsTried()).toEqual(['wasm']);
    });

    it('no WebGL at all (unavailable context) also lands on WASM', async () => {
        glRenderer = null;
        send(INIT); send({ type: 'warm', id: 1 }); await settle();
        expect(backendsTried()).toEqual(['wasm']);
        expect(sent[0]).toMatchObject({ type: 'ready', backend: 'wasm' });
    });

    it('a WebGL that is present but SLOW (timed self-test over 350 ms) is abandoned for WASM', async () => {
        let now = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => now);
        model.classify.mockImplementationOnce(async () => { now += 900; return PREDS; });
        send(INIT); send({ type: 'warm', id: 1 }); await settle();
        expect(backendsTried()).toEqual(['webgl', 'wasm']);
        expect(sent[0]).toMatchObject({ type: 'ready', backend: 'wasm' });
    });

    it('a fast WebGL passes the self-test and stays', async () => {
        let now = 0;
        vi.spyOn(performance, 'now').mockImplementation(() => now);
        model.classify.mockImplementationOnce(async () => { now += 60; return PREDS; });
        send(INIT); send({ type: 'warm', id: 1 }); await settle();
        expect(backendsTried()).toEqual(['webgl']);
    });

    it('WASM failing to initialise falls through to plain CPU', async () => {
        glRenderer = null;
        tf.setBackend.mockImplementation(async (b: string) => { calls.order.push(`backend:${b}`); return b !== 'wasm'; });
        send(INIT); send({ type: 'warm', id: 1 }); await settle();
        expect(backendsTried()).toEqual(['wasm', 'cpu']);
        expect(sent[0]).toMatchObject({ type: 'ready', backend: 'cpu' });
    });

    it('a WASM backend that throws (blocked .wasm) also falls through to CPU', async () => {
        glRenderer = null;
        tf.setBackend.mockImplementation(async (b: string) => { if (b === 'wasm') throw new Error('CompileError'); return true; });
        send(INIT); send({ type: 'warm', id: 1 }); await settle();
        expect(sent[0]).toMatchObject({ type: 'ready', backend: 'cpu' });
    });

    it('SIMD / threads availability is reported from the environment flags', async () => {
        glRenderer = null; tf.flags.WASM_HAS_MULTITHREAD_SUPPORT = false;
        send(INIT); send({ type: 'warm', id: 1 }); await settle();
        expect(sent[0]).toMatchObject({ type: 'ready', backend: 'wasm', simd: true, threads: false });
    });

    it('the benchmark switches turn WASM SIMD and threads off before the backend starts', async () => {
        glRenderer = null;
        send({ ...INIT, backend: 'wasm', wasm: { simd: false, threads: false } }); send({ type: 'warm', id: 1 }); await settle();
        expect(sent[0]).toMatchObject({ type: 'ready', backend: 'wasm', simd: false, threads: false });
    });

    it('a forced cpu backend (benchmarks) never touches WebGL or WASM', async () => {
        send({ ...INIT, backend: 'cpu' }); send({ type: 'warm', id: 1 }); await settle();
        expect(backendsTried()).toEqual(['cpu']);
        expect(wasm.setWasmPaths).not.toHaveBeenCalled();
    });

    it('a forced wasm backend is tried first even on a machine with a real GPU', async () => {
        send({ ...INIT, backend: 'wasm' }); send({ type: 'warm', id: 1 }); await settle();
        expect(backendsTried()).toEqual(['wasm']);
    });

    it('every backend failing is ONE error reply, and the next request retries instead of caching the failure', async () => {
        model.load.mockImplementation(async () => { throw new Error('404 model.json'); });
        send(INIT); send({ type: 'warm', id: 1 });
        await settle(); await settle(); await settle();
        expect(sent[0]).toMatchObject({ type: 'error', id: 1 });
        model.load.mockImplementation(async () => {});
        send({ type: 'warm', id: 2 });
        await settle(); await settle();
        expect(sent[1]).toMatchObject({ type: 'ready', id: 2 });
    });
});

describe('D2 + privacy: the WASM binaries come from the bundled, same-origin folder, never a CDN', () => {
    it('the path is set to the init base BEFORE the wasm backend starts, with platform fetch off', async () => {
        glRenderer = null;
        send(INIT); send({ type: 'warm', id: 1 }); await settle();
        expect(wasm.setWasmPaths).toHaveBeenCalledWith('http://127.0.0.1:5174/tfjs-wasm/', false);
        expect(calls.order.indexOf('paths')).toBeGreaterThanOrEqual(0);
        expect(calls.order.indexOf('paths')).toBeLessThan(calls.order.indexOf('backend:wasm'));
    });

    it('with no base path the wasm backend is REFUSED (tfjs would otherwise fall back to a CDN download); CPU takes over', async () => {
        glRenderer = null;
        send({ type: 'init', modelUrl: 'http://x/nsfw/model.json' }); send({ type: 'warm', id: 1 }); await settle();
        expect(wasm.setWasmPaths).not.toHaveBeenCalled();
        expect(backendsTried()).toEqual(['cpu']);
        expect(sent[0]).toMatchObject({ type: 'ready', backend: 'cpu' });
    });
});

describe('second look at a borderline hit (the cat-GIF false positive)', () => {
    const preds = (Porn: number, Hentai = 0, Sexy = 0) => {
        const m: Record<string, number> = { Drawing: 0, Hentai, Neutral: Math.max(0, 1 - Porn - Hentai - Sexy), Porn, Sexy };
        return NSFW_CLASS_NAMES.map(className => ({ className, probability: m[className] }));
    };
    /** Classify one bitmap with the model answering `first`, then `mirrored`; returns the scores the worker sent back. */
    async function run(first: ReturnType<typeof preds>, mirrored: ReturnType<typeof preds> | Error) {
        model.classify.mockReset();
        send(INIT);
        send({ type: 'warm', id: 1 });
        await settle(); await settle();
        model.classify.mockReset();
        model.classify.mockImplementationOnce(async () => first);
        model.classify.mockImplementationOnce(async () => { if (mirrored instanceof Error) throw mirrored; return mirrored; });
        send({ type: 'classify', id: 2, bitmap: bitmap() });
        await settle(); await settle();
        const r = sent.find(m => m.type === 'result') as Extract<WorkerReply, { type: 'result' }>;
        const get = (n: typeof NSFW_CLASS_NAMES[number]) => r.scores[NSFW_CLASS_NAMES.indexOf(n)];
        return labelFor({ Drawing: get('Drawing'), Hentai: get('Hentai'), Neutral: get('Neutral'), Porn: get('Porn'), Sexy: get('Sexy') });
    }

    it('false positive: a cat frame the mirrored look disagrees with is not labelled', async () => {
        // Measured on the shipped model: one crop of the reported GIF scored 0.62, other views of it 0.07 and below.
        expect(await run(preds(0.62, 0, 0.03), preds(0.07, 0, 0.02))).toBeNull();
        expect(tf.reverse).toHaveBeenCalledWith(expect.anything(), 1); // mirrored left-right
    });

    it('true positive: a borderline hit that both looks agree on stays explicit', async () => {
        expect(await run(preds(0.65, 0, 0.2), preds(0.5, 0, 0.3))).toBe('explicit');
    });

    it('true positive: drawn content (Hentai) is confirmed the same way', async () => {
        expect(await run(preds(0.05, 0.55), preds(0.05, 0.5))).toBe('explicit');
    });

    it('true positive: a confident hit gets no second look at all', async () => {
        expect(await run(preds(0.8), preds(0))).toBe('explicit');
        expect(tf.reverse).not.toHaveBeenCalled();
    });

    it('below the explicit bar nothing changes: suggestive by Sexy alone keeps its label', async () => {
        expect(await run(preds(0.31, 0, 0.5), preds(0))).toBe('suggestive');
        expect(tf.reverse).not.toHaveBeenCalled();
    });

    it('an unconfirmed explicit hit with a lot of Sexy is still suggestive', async () => {
        expect(await run(preds(0.5, 0, 0.45), preds(0.2, 0, 0.45))).toBe('suggestive');
    });

    it('a second look that fails keeps the first verdict', async () => {
        expect(await run(preds(0.6), new Error('boom'))).toBe('explicit');
    });
});
