/**
 * Message protocol between the main thread (client.ts) and the classifier
 * worker (workers/explicitImage.worker.ts). Privacy rule: see classifier.ts.
 * Messages carry a pre-downscaled bitmap IN and five probabilities OUT, and
 * go over a same-process postMessage channel only.
 */
import { NSFW_CLASS_NAMES } from './classifier';

/** WebGL (real GPU) -> WebAssembly (SIMD, threads when the environment allows) -> plain JS CPU. */
export type TfBackend = 'webgl' | 'wasm' | 'cpu';
const BACKENDS: readonly string[] = ['webgl', 'wasm', 'cpu'];

/** Benchmark/test switches for the WebAssembly backend. Production never sets them. */
export interface WasmOptions { simd?: boolean; threads?: boolean }

export type WorkerRequest =
    /** First message after creation: where the bundled model lives (an absolute same-origin URL).
     *  `wasmBase` is the absolute same-origin directory holding the bundled .wasm binaries (public/tfjs-wasm/).
     *  `backend` forces a backend (benchmarks and tests only); omit it and the worker picks WebGL (real hardware
     *  only), then WASM, then CPU. */
    | { type: 'init'; modelUrl: string; wasmBase?: string; backend?: TfBackend; wasm?: WasmOptions }
    | { type: 'classify'; id: number; bitmap: ImageBitmap }
    | { type: 'warm'; id: number }
    | { type: 'dispose' };

export type WorkerReply =
    | { type: 'ready'; id: number; backend: TfBackend; loadMs: number; simd?: boolean; threads?: boolean }
    | { type: 'result'; id: number; scores: number[]; inferMs: number }
    | { type: 'error'; id: number; message: string };

/** Defensive parse of a reply from the worker; anything off-shape is dropped. */
export function parseWorkerReply(data: unknown): WorkerReply | null {
    if (!data || typeof data !== 'object') return null;
    const m = data as Record<string, unknown>;
    if (typeof m.id !== 'number') return null;
    switch (m.type) {
        case 'ready':
            if (typeof m.backend === 'string' && BACKENDS.includes(m.backend) && typeof m.loadMs === 'number') {
                return {
                    type: 'ready', id: m.id, backend: m.backend as TfBackend, loadMs: m.loadMs,
                    ...(typeof m.simd === 'boolean' ? { simd: m.simd } : {}),
                    ...(typeof m.threads === 'boolean' ? { threads: m.threads } : {}),
                };
            }
            return null;
        case 'result':
            if (Array.isArray(m.scores) && m.scores.length === NSFW_CLASS_NAMES.length
                && m.scores.every(n => typeof n === 'number') && typeof m.inferMs === 'number') {
                return { type: 'result', id: m.id, scores: m.scores as number[], inferMs: m.inferMs };
            }
            return null;
        case 'error':
            return { type: 'error', id: m.id, message: typeof m.message === 'string' ? m.message : 'classifier error' };
        default:
            return null;
    }
}
