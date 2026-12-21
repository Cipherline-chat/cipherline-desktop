/**
 * Main-thread side of the explicit-image comfort filter. Privacy rule: see
 * classifier.ts — local only, nothing reported, nothing persisted.
 *
 * Flow for one image:
 *   blob:/data: URL or Blob  ->  decode + DOWNSCALE to 224x224 off the main
 *   thread (createImageBitmap with resize)  ->  transfer the small bitmap to
 *   the worker  ->  five probabilities back  ->  cached in memory by key.
 *
 * The model and TensorFlow.js are only loaded when the first image is checked
 * (the worker chunk is a dynamic import and the worker loads the weights on its
 * first request), and the worker is terminated after an idle spell to give its
 * GPU memory back.
 *
 * Only LOCAL sources are classifiable (blob:, data:). A cross-origin https image
 * cannot be read back by the page (and fetching it ourselves would be an extra
 * request to someone's server), so it is reported as "unclassifiable" and left
 * unblurred (fail open). Every decrypted attachment, avatar, banner, server
 * icon and sticker in this app is a blob: URL by the time it renders.
 */
import { MODEL_INPUT_SIZE, scoresFromArray, type ExplicitScores } from './classifier';
import { pickFrameIndices, SHARED_ASSET_MAX_FRAMES, worstFrameScores } from './sharedAssets';
import { parseWorkerReply, type TfBackend, type WasmOptions, type WorkerReply, type WorkerRequest } from './protocol';
import { verdictCache } from './verdictCache';

export interface WorkerLike {
    postMessage(msg: WorkerRequest, transfer?: Transferable[]): void;
    terminate(): void;
    onmessage: ((e: MessageEvent) => void) | null;
    onerror: ((e: ErrorEvent) => void) | null;
}

export type WorkerFactory = () => Promise<WorkerLike>;
export type BitmapDecoder = (source: Blob | HTMLVideoElement) => Promise<ImageBitmap>;
/** Decode up to `maxFrames` spread-out frames of an image (one for a still), each already downscaled to the model's input size. */
export type FrameSampler = (blob: Blob, maxFrames: number) => Promise<ImageBitmap[]>;

export class ClassifierUnavailable extends Error {}

export const IDLE_TERMINATE_MS = 5 * 60_000;
/**
 * A request the worker never answers (a hung model load, a stalled WASM compile) must not leave an image blurred forever: after this long
 * it counts as "could not check" (decision D3: personal blur then fails open with the one-time notice, server-forced blur fails closed).
 * Generous on purpose: the first request carries the cold model load (about 0.5 s on WASM, 4 s on plain CPU, more on a slow disk).
 */
export const CLASSIFY_TIMEOUT_MS = 30_000;
const MAX_CONCURRENT_DECODES = 4;
const VIDEO_FRAME_TIMEOUT_MS = 8_000;

const defaultWorkerFactory: WorkerFactory = async () => {
    const mod = await import('../../workers/explicitImage.worker?worker');
    return new mod.default() as unknown as WorkerLike;
};

/** Downscale straight to the model's input size as part of decoding: the full-size bitmap never exists on the main thread. */
const defaultDecoder: BitmapDecoder = (source) =>
    createImageBitmap(source, { resizeWidth: MODEL_INPUT_SIZE, resizeHeight: MODEL_INPUT_SIZE, resizeQuality: 'high' });

/** Magic-byte type of the formats an emoji / sticker can be, so a blob with no (or a wrong) MIME still decodes frame by frame. */
function sniffType(b: Uint8Array, declared: string): string {
    if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
    if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
    return declared;
}

/**
 * The real sampler: WebCodecs ImageDecoder (Chromium / Electron) reads the frame list of a GIF / APNG / animated WebP, and a few frames spread
 * across it (first, middle, last, and between) are decoded and downscaled. Anything it cannot read (no ImageDecoder, a format it does not know,
 * a decode error) falls back to the first frame through createImageBitmap, which is exactly what a still needs.
 */
const defaultSampler: FrameSampler = async (blob, maxFrames) => {
    const D = (globalThis as { ImageDecoder?: any }).ImageDecoder; // eslint-disable-line @typescript-eslint/no-explicit-any -- WebCodecs is not in this TS lib
    const resize = { resizeWidth: MODEL_INPUT_SIZE, resizeHeight: MODEL_INPUT_SIZE, resizeQuality: 'high' } as const;
    if (D) {
        try {
            const data = await blob.arrayBuffer();
            const type = sniffType(new Uint8Array(data, 0, Math.min(16, data.byteLength)), blob.type);
            if (type && await D.isTypeSupported(type)) {
                const dec = new D({ data, type });
                try {
                    await dec.tracks.ready;
                    await dec.completed.catch(() => undefined);
                    const n: number = dec.tracks.selectedTrack?.frameCount ?? 1;
                    const out: ImageBitmap[] = [];
                    for (const i of pickFrameIndices(n, maxFrames)) {
                        const { image } = await dec.decode({ frameIndex: i });
                        try { out.push(await createImageBitmap(image, resize)); } finally { image.close(); }
                    }
                    if (out.length > 0) return out;
                } finally { try { dec.close(); } catch { /* closed */ } }
            }
        } catch { /* fall through to the single-frame path */ }
    }
    return [await createImageBitmap(blob, resize)];
};

/** Absolute same-origin URL of the bundled weights (public/nsfw/), resolved against the page so it works in dev and in the packaged build. */
function modelUrl(): string {
    try { return new URL('nsfw/model.json', document.baseURI).href; } catch { return 'nsfw/model.json'; }
}

/** Absolute same-origin directory of the bundled WebAssembly binaries (public/tfjs-wasm/). Never a CDN. */
function wasmBase(): string {
    try { return new URL('tfjs-wasm/', document.baseURI).href; } catch { return 'tfjs-wasm/'; }
}

export interface ClassifierClientOptions {
    workerFactory?: WorkerFactory;
    decoder?: BitmapDecoder;
    /** Frame sampler for animated emojis / stickers (tests inject one; production uses ImageDecoder). */
    frameSampler?: FrameSampler;
    idleMs?: number;
    /** Per-request answer deadline (tests). */
    timeoutMs?: number;
    /** Force a TensorFlow backend (benchmarks and tests only). */
    backend?: TfBackend;
    /** Turn WASM SIMD / threads off (benchmarks and tests only). */
    wasm?: WasmOptions;
    /** Absolute URL of the weights (default: nsfw/model.json beside the page). The website portal serves them at /nsfw/. */
    modelUrl?: string;
    /** Absolute URL of the WebAssembly directory (default: tfjs-wasm/ beside the page). */
    wasmBase?: string;
}

export interface ClassifierClient {
    /** Classify a Blob (identity-cached when `cacheKey` is given). Resolves null when no verdict could be produced. */
    classifyBlob(blob: Blob, cacheKey?: string): Promise<ExplicitScores | null>;
    /**
     * Classify an emoji / sticker: a still is one frame, an animation is up to SHARED_ASSET_MAX_FRAMES frames spread across it, and the verdict is
     * the WORST frame (sharedAssets.ts worstFrameScores). Resolves null when no frame could be scored.
     */
    classifyFrames(blob: Blob, cacheKey?: string): Promise<ExplicitScores | null>;
    /** The same, from a blob:/data: image URL. */
    classifyFramesUrl(url: string, cacheKey?: string): Promise<ExplicitScores | null>;
    /** Classify a blob:/data: image URL. */
    classifyImageUrl(url: string, cacheKey?: string): Promise<ExplicitScores | null>;
    /** Classify one frame of a blob: video URL. */
    classifyVideoUrl(url: string, cacheKey?: string): Promise<ExplicitScores | null>;
    /** Pre-load the model (e.g. when the viewer is about to upload). Resolves the backend, or null if unavailable. */
    warm(): Promise<TfBackend | null>;
    /** Last timings the worker reported (in memory only; used by the benchmark harness). */
    stats(): { backend: TfBackend | null; simd: boolean | null; threads: boolean | null; loadMs: number | null; lastInferMs: number | null; lastError: string | null };
    stop(): void;
}

/** The bytes behind a blob:/data: URL (the one place this module reads a URL; it is always local). */
const blobOf = async (url: string): Promise<Blob> => (await fetch(url)).blob();

export function isLocalImageUrl(url: string): boolean {
    return url.startsWith('blob:') || url.startsWith('data:image/');
}

export function createClassifierClient(opts: ClassifierClientOptions = {}): ClassifierClient {
    const factory = opts.workerFactory ?? defaultWorkerFactory;
    const decoder = opts.decoder ?? defaultDecoder;
    const sampler = opts.frameSampler ?? defaultSampler;
    const idleMs = opts.idleMs ?? IDLE_TERMINATE_MS;
    const timeoutMs = opts.timeoutMs ?? CLASSIFY_TIMEOUT_MS;

    let worker: WorkerLike | null = null;
    let workerStarting: Promise<WorkerLike> | null = null;
    let broken = false;
    let seq = 0;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const pending = new Map<number, { resolve: (r: WorkerReply) => void; reject: (e: Error) => void }>();
    let backend: TfBackend | null = null;
    let simd: boolean | null = null;
    let threads: boolean | null = null;
    let loadMs: number | null = null;
    let lastInferMs: number | null = null;
    let lastError: string | null = null; // in memory only; surfaced to the benchmark, never logged or sent

    const failAll = (err: Error) => { for (const p of pending.values()) p.reject(err); pending.clear(); };

    const stop = () => {
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        try { worker?.terminate(); } catch { /* already gone */ }
        worker = null; workerStarting = null;
        failAll(new ClassifierUnavailable('stopped'));
    };

    const armIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => { if (pending.size === 0) stop(); else armIdle(); }, idleMs);
    };

    async function getWorker(): Promise<WorkerLike> {
        if (broken) throw new ClassifierUnavailable('worker unavailable');
        if (worker) return worker;
        if (!workerStarting) {
            workerStarting = factory().then(w => {
                w.onmessage = (e: MessageEvent) => {
                    const r = parseWorkerReply(e.data);
                    if (!r) return;
                    const p = pending.get(r.id);
                    if (!p) return;
                    pending.delete(r.id);
                    p.resolve(r);
                };
                w.onerror = (e: ErrorEvent) => {
                    e.preventDefault?.();
                    // The script itself died (failed to load / threw at top level): stop for this session.
                    broken = true;
                    try { w.terminate(); } catch { /* gone */ }
                    worker = null; workerStarting = null;
                    failAll(new ClassifierUnavailable('worker error'));
                };
                w.postMessage({ type: 'init', modelUrl: opts.modelUrl ?? modelUrl(), wasmBase: opts.wasmBase ?? wasmBase(), ...(opts.backend ? { backend: opts.backend } : {}), ...(opts.wasm ? { wasm: opts.wasm } : {}) });
                worker = w;
                return w;
            }).catch(err => { broken = true; workerStarting = null; throw new ClassifierUnavailable(String(err)); });
        }
        return workerStarting;
    }

    async function call(msg: { type: 'warm' } | { type: 'classify'; bitmap: ImageBitmap }, transfer: Transferable[] = []): Promise<WorkerReply> {
        const w = await getWorker();
        const id = ++seq;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const reply = new Promise<WorkerReply>((resolve, reject) => {
            timer = setTimeout(() => { pending.delete(id); reject(new ClassifierUnavailable('no answer in time')); }, timeoutMs);
            pending.set(id, { resolve: r => { clearTimeout(timer); resolve(r); }, reject: e => { clearTimeout(timer); reject(e); } });
        });
        try {
            w.postMessage({ ...msg, id } as WorkerRequest, transfer);
        } catch (err) {
            clearTimeout(timer);
            pending.delete(id);
            throw new ClassifierUnavailable(String(err));
        }
        armIdle();
        return reply;
    }

    // Bound the number of simultaneous fetch+decode steps (a chat with fifty images mounts them together).
    let active = 0;
    const waiters: Array<() => void> = [];
    async function limited<T>(fn: () => Promise<T>): Promise<T> {
        if (active >= MAX_CONCURRENT_DECODES) await new Promise<void>(r => waiters.push(r));
        active++;
        try { return await fn(); } finally { active--; waiters.shift()?.(); }
    }

    async function runOnBitmap(bitmap: ImageBitmap): Promise<ExplicitScores | null> {
        let reply: WorkerReply;
        try {
            reply = await call({ type: 'classify', bitmap }, [bitmap]);
        } catch (err) {
            try { bitmap.close(); } catch { /* already transferred */ }
            throw err;
        }
        if (reply.type === 'result') {
            lastInferMs = reply.inferMs;
            return scoresFromArray(reply.scores);
        }
        if (reply.type === 'error') lastError = reply.message;
        return null;
    }

    const guard = (compute: () => Promise<ExplicitScores | null>) => async (): Promise<ExplicitScores | null> => {
        try { return await compute(); } catch { return null; } // fail open: no verdict = no blur
    };

    async function runOnFrames(blob: Blob): Promise<ExplicitScores | null> {
        const bitmaps = await sampler(blob, SHARED_ASSET_MAX_FRAMES);
        const got: ExplicitScores[] = [];
        let firstErr: unknown = null;
        for (let i = 0; i < bitmaps.length; i++) {
            try {
                const s = await runOnBitmap(bitmaps[i]);
                if (s) got.push(s);
            } catch (err) {
                // runOnBitmap closed the failed bitmap; close the rest that never reached the worker.
                firstErr ??= err;
                for (let j = i + 1; j < bitmaps.length; j++) { try { bitmaps[j].close(); } catch { /* gone */ } }
                break;
            }
        }
        if (got.length === 0 && firstErr) throw firstErr;
        return worstFrameScores(got);
    }

    return {
        classifyFrames(blob, cacheKey) {
            const compute = guard(() => limited(() => runOnFrames(blob)));
            return cacheKey ? verdictCache.resolve(cacheKey, compute) : compute();
        },
        classifyFramesUrl(url, cacheKey) {
            if (!isLocalImageUrl(url)) return Promise.resolve(null);
            const compute = guard(() => limited(async () => runOnFrames(await blobOf(url))));
            return verdictCache.resolve(cacheKey ?? url, compute);
        },
        classifyBlob(blob, cacheKey) {
            const compute = guard(() => limited(async () => runOnBitmap(await decoder(blob))));
            return cacheKey ? verdictCache.resolve(cacheKey, compute) : compute();
        },
        classifyImageUrl(url, cacheKey) {
            if (!isLocalImageUrl(url)) return Promise.resolve(null);
            const compute = guard(() => limited(async () => {
                const blob = await blobOf(url);
                return runOnBitmap(await decoder(blob));
            }));
            return verdictCache.resolve(cacheKey ?? url, compute);
        },
        classifyVideoUrl(url, cacheKey) {
            if (!url.startsWith('blob:')) return Promise.resolve(null);
            const compute = guard(() => limited(async () => runOnBitmap(await decoder(await grabVideoFrame(url)))));
            return verdictCache.resolve(cacheKey ?? url, compute);
        },
        async warm() {
            try {
                const r = await call({ type: 'warm' });
                if (r.type === 'ready') { backend = r.backend; loadMs = r.loadMs; simd = r.simd ?? null; threads = r.threads ?? null; return r.backend; }
                if (r.type === 'error') lastError = r.message;
            } catch (err) { lastError = String(err); }
            return null;
        },
        stats: () => ({ backend, simd, threads, loadMs, lastInferMs, lastError }),
        stop,
    };
}

/**
 * One frame of a video, as a decodable element: ~10% in (capped at 1s) so a
 * black first frame does not read as "clear". Resolves the <video> itself, which
 * createImageBitmap accepts.
 */
function grabVideoFrame(url: string): Promise<HTMLVideoElement> {
    return new Promise((resolve, reject) => {
        const v = document.createElement('video');
        v.muted = true; v.preload = 'auto'; v.playsInline = true;
        const t = setTimeout(() => { cleanup(); reject(new Error('video frame timeout')); }, VIDEO_FRAME_TIMEOUT_MS);
        const cleanup = () => { clearTimeout(t); v.onloadedmetadata = null; v.onseeked = null; v.onerror = null; };
        v.onerror = () => { cleanup(); reject(new Error('video decode error')); };
        v.onloadedmetadata = () => {
            const d = Number.isFinite(v.duration) ? v.duration : 0;
            v.onseeked = () => { cleanup(); resolve(v); };
            v.currentTime = Math.min(1, d * 0.1) || 0.001;
        };
        v.src = url;
    });
}

/** The app-wide client (lazy: nothing starts until the first classify/warm call). */
export const explicitClassifier: ClassifierClient = createClassifierClient();
