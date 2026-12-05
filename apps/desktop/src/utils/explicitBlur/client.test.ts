import { describe, it, expect, vi, afterEach } from 'vitest';
import { CLASSIFY_TIMEOUT_MS, createClassifierClient, isLocalImageUrl, type WorkerLike } from './client';
import { parseWorkerReply, type WorkerReply, type WorkerRequest } from './protocol';
import { isExplicit } from './classifier';

const fakeBitmap = () => ({ close: vi.fn(), width: 224, height: 224 }) as unknown as ImageBitmap;

class FakeWorker implements WorkerLike {
    posted: Array<{ msg: WorkerRequest; transfer?: Transferable[] }> = [];
    onmessage: ((e: MessageEvent) => void) | null = null;
    onerror: ((e: ErrorEvent) => void) | null = null;
    terminated = false;
    /** Scores in model order [Drawing, Hentai, Neutral, Porn, Sexy], or a raw reply override. */
    answer: (m: WorkerRequest) => WorkerReply | unknown = (m) =>
        m.type === 'classify' ? { type: 'result', id: m.id, scores: [0, 0, 0.1, 0.9, 0], inferMs: 12 }
            : m.type === 'warm' ? { type: 'ready', id: m.id, backend: 'cpu', loadMs: 340 } : null;
    postMessage(msg: WorkerRequest, transfer?: Transferable[]) {
        this.posted.push({ msg, transfer });
        const r = this.answer(msg);
        if (r) queueMicrotask(() => this.onmessage?.({ data: r } as MessageEvent));
    }
    terminate() { this.terminated = true; }
}

const setup = (over: Partial<FakeWorker> = {}, idleMs?: number) => {
    const w = Object.assign(new FakeWorker(), over);
    const factory = vi.fn(async () => w);
    const decoder = vi.fn(async () => fakeBitmap());
    const client = createClassifierClient({ workerFactory: factory, decoder, idleMs });
    return { w, factory, decoder, client };
};

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('parseWorkerReply', () => {
    it('accepts well-formed replies and drops everything else', () => {
        expect(parseWorkerReply({ type: 'result', id: 1, scores: [0, 0, 0, 1, 0], inferMs: 3 })).toMatchObject({ type: 'result', id: 1 });
        expect(parseWorkerReply({ type: 'ready', id: 2, backend: 'webgl', loadMs: 10 })).toMatchObject({ backend: 'webgl' });
        expect(parseWorkerReply({ type: 'error', id: 3, message: 'x' })).toMatchObject({ message: 'x' });
        expect(parseWorkerReply({ type: 'result', id: 1, scores: [0, 0, 0], inferMs: 3 })).toBeNull();
        expect(parseWorkerReply({ type: 'result', id: 1, scores: ['a', 0, 0, 0, 0], inferMs: 3 })).toBeNull();
        expect(parseWorkerReply({ type: 'ready', id: 2, backend: 'gpu', loadMs: 1 })).toBeNull();
        // D2: the three backends are webgl / wasm / cpu; the wasm reply also carries what the environment gave it
        expect(parseWorkerReply({ type: 'ready', id: 2, backend: 'wasm', loadMs: 10, simd: true, threads: false })).toEqual({ type: 'ready', id: 2, backend: 'wasm', loadMs: 10, simd: true, threads: false });
        expect(parseWorkerReply({ type: 'ready', id: 2, backend: 'wasm', loadMs: 10 })).toEqual({ type: 'ready', id: 2, backend: 'wasm', loadMs: 10 });
        expect(parseWorkerReply({ type: 'ready', id: 2, backend: 'wasm', loadMs: 10, simd: 'yes' })).toEqual({ type: 'ready', id: 2, backend: 'wasm', loadMs: 10 });
        expect(parseWorkerReply({ type: 'nope', id: 1 })).toBeNull();
        expect(parseWorkerReply({ type: 'error' })).toBeNull();
        expect(parseWorkerReply(null)).toBeNull();
        expect(parseWorkerReply('result')).toBeNull();
    });
});

describe('classifier client: worker message protocol', () => {
    it('is lazy: no worker, no decode, nothing happens until the first image', async () => {
        const { factory, decoder } = setup();
        expect(factory).not.toHaveBeenCalled();
        expect(decoder).not.toHaveBeenCalled();
    });

    it('sends init (model URL) first, then classify with the bitmap TRANSFERRED, and returns validated scores', async () => {
        const { w, client, decoder } = setup();
        const scores = await client.classifyBlob(new Blob(['x']));
        expect(decoder).toHaveBeenCalledTimes(1);
        expect(w.posted.map(p => p.msg.type)).toEqual(['init', 'classify']);
        const init = w.posted[0].msg as Extract<WorkerRequest, { type: 'init' }>;
        expect(init.modelUrl).toMatch(/nsfw\/model\.json$/);
        const cls = w.posted[1];
        expect((cls.msg as Extract<WorkerRequest, { type: 'classify' }>).bitmap).toBeDefined();
        expect(cls.transfer).toHaveLength(1);
        expect(scores).toEqual({ Drawing: 0, Hentai: 0, Neutral: 0.1, Porn: 0.9, Sexy: 0 });
        expect(isExplicit(scores!)).toBe(true);
        expect(client.stats().lastInferMs).toBe(12);
    });

    it('reuses one worker for many images', async () => {
        const { factory, client } = setup();
        await Promise.all([client.classifyBlob(new Blob(['a'])), client.classifyBlob(new Blob(['b'])), client.classifyBlob(new Blob(['c']))]);
        expect(factory).toHaveBeenCalledTimes(1);
    });

    it('warm() loads the model and reports the backend and load time', async () => {
        const { client } = setup();
        expect(await client.warm()).toBe('cpu');
        expect(client.stats()).toMatchObject({ backend: 'cpu', loadMs: 340 });
    });

    it('init tells the worker where the bundled WASM binaries live: a same-origin folder, never a CDN (D2)', async () => {
        vi.stubGlobal('document', { baseURI: 'http://127.0.0.1:5174/index.html' });
        const { w, client } = setup();
        await client.warm();
        const init = w.posted.find(p => p.msg.type === 'init')!.msg as Extract<WorkerRequest, { type: 'init' }>;
        expect(init.wasmBase).toBe('http://127.0.0.1:5174/tfjs-wasm/');
        expect(new URL(init.wasmBase!).origin).toBe(new URL(init.modelUrl).origin);
    });

    it('stats() surfaces the WASM SIMD / threads the worker reported', async () => {
        const { client } = setup({ answer: (m: WorkerRequest) => (m.type === 'warm' ? { type: 'ready', id: m.id, backend: 'wasm', loadMs: 90, simd: true, threads: true } : null) });
        expect(await client.warm()).toBe('wasm');
        expect(client.stats()).toMatchObject({ backend: 'wasm', simd: true, threads: true, loadMs: 90 });
    });

    it('forced backend and WASM switches are forwarded only when given (benchmarks and tests)', async () => {
        const w = new FakeWorker();
        const client = createClassifierClient({ workerFactory: async () => w, decoder: async () => fakeBitmap(), backend: 'wasm', wasm: { threads: false } });
        await client.warm();
        expect(w.posted.find(p => p.msg.type === 'init')!.msg).toMatchObject({ backend: 'wasm', wasm: { threads: false } });
    });

    it('a worker error reply is "no verdict" (fail open), not an exception', async () => {
        const { client } = setup({ answer: (m: WorkerRequest) => (m.type === 'classify' ? { type: 'error', id: m.id, message: 'oom' } : null) });
        expect(await client.classifyBlob(new Blob(['x']))).toBeNull();
    });

    it('D3: a worker that never answers is "no verdict" after the deadline, so an image is never blurred forever', async () => {
        vi.useFakeTimers();
        const { client } = setup({ answer: () => null });
        let settled: unknown = 'unset';
        void client.classifyBlob(new Blob(['x'])).then(v => { settled = v; });
        await vi.advanceTimersByTimeAsync(CLASSIFY_TIMEOUT_MS - 1000);
        expect(settled).toBe('unset');                                 // still within the cold-load allowance
        await vi.advanceTimersByTimeAsync(2000);
        expect(settled).toBeNull();                                    // what that means is the caller's policy (D3)
    });

    it('a late answer after the deadline is ignored, and the next request still works', async () => {
        vi.useFakeTimers();
        let hold = true;
        const { client, w } = setup({ answer: (m: WorkerRequest) => (hold ? null : m.type === 'classify' ? { type: 'result', id: m.id, scores: [0, 0, 0.1, 0.9, 0], inferMs: 5 } : null) });
        const first = client.classifyBlob(new Blob(['a']));
        await vi.advanceTimersByTimeAsync(CLASSIFY_TIMEOUT_MS + 10);
        expect(await first).toBeNull();
        hold = false;
        w.onmessage?.({ data: { type: 'result', id: 1, scores: [0, 0, 0.1, 0.9, 0], inferMs: 5 } } as MessageEvent); // the stale reply for request 1
        const second = client.classifyBlob(new Blob(['b']));
        await vi.advanceTimersByTimeAsync(5);
        expect(await second).not.toBeNull();
    });

    it('a malformed score vector from the worker is "no verdict"', async () => {
        const { client } = setup({ answer: (m: WorkerRequest) => (m.type === 'classify' ? { type: 'result', id: m.id, scores: [9, 9, 9, 9, 9], inferMs: 1 } : null) });
        expect(await client.classifyBlob(new Blob(['x']))).toBeNull();
    });

    it('a worker that cannot start, or dies, degrades to "no verdict" and is not retried in a loop', async () => {
        const factory = vi.fn(async () => { throw new Error('no worker'); });
        const client = createClassifierClient({ workerFactory: factory, decoder: async () => fakeBitmap() });
        expect(await client.classifyBlob(new Blob(['x']))).toBeNull();
        expect(await client.classifyBlob(new Blob(['y']))).toBeNull();
        expect(factory).toHaveBeenCalledTimes(1);

        const { w, client: c2 } = setup({ answer: () => null });
        const p = c2.classifyBlob(new Blob(['z']));
        await vi.waitFor(() => expect(w.posted.some(x => x.msg.type === 'classify')).toBe(true));
        w.onerror?.({ preventDefault() {} } as unknown as ErrorEvent);
        expect(await p).toBeNull();
        expect(w.terminated).toBe(true);
    });

    it('a failed decode (corrupt or unsupported image) is "no verdict"', async () => {
        const client = createClassifierClient({ workerFactory: async () => new FakeWorker(), decoder: async () => { throw new Error('cannot decode'); } });
        expect(await client.classifyBlob(new Blob(['x']))).toBeNull();
    });

    it('terminates the worker after an idle spell to give its GPU memory back', async () => {
        vi.useFakeTimers();
        const { w, client } = setup({}, 1000);
        const p = client.classifyBlob(new Blob(['x']));
        await vi.advanceTimersByTimeAsync(0);
        await p;
        expect(w.terminated).toBe(false);
        await vi.advanceTimersByTimeAsync(1100);
        expect(w.terminated).toBe(true);
    });
});

describe('classifier client: caching and local-only sources', () => {
    it('only blob: and data:image URLs are classifiable', () => {
        expect(isLocalImageUrl('blob:abc')).toBe(true);
        expect(isLocalImageUrl('data:image/png;base64,AAA')).toBe(true);
        expect(isLocalImageUrl('https://example.com/a.png')).toBe(false);
        expect(isLocalImageUrl('http://localhost/a.png')).toBe(false);
        expect(isLocalImageUrl('clmedia://x')).toBe(false);
    });

    it('a remote URL is never fetched and never reaches the worker', async () => {
        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        const { factory, client } = setup();
        expect(await client.classifyImageUrl('https://evil.example/pic.png')).toBeNull();
        expect(await client.classifyVideoUrl('https://evil.example/v.mp4')).toBeNull();
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(factory).not.toHaveBeenCalled();
    });

    it('verdicts are cached per key: a second look (even with a re-minted URL) does not re-run the model', async () => {
        const fetchSpy = vi.fn(async () => ({ blob: async () => new Blob(['x']) }));
        vi.stubGlobal('fetch', fetchSpy);
        const { w, client, decoder } = setup();
        const a = await client.classifyImageUrl('blob:one', 'att:cache-test-1');
        const b = await client.classifyImageUrl('blob:two', 'att:cache-test-1');
        expect(b).toEqual(a);
        expect(decoder).toHaveBeenCalledTimes(1);
        expect(w.posted.filter(p => p.msg.type === 'classify')).toHaveLength(1);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(fetchSpy).toHaveBeenCalledWith('blob:one');
    });

    it('concurrent requests for the same image share one inference', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => ({ blob: async () => new Blob(['x']) })));
        const { w, client } = setup();
        await Promise.all([1, 2, 3].map(() => client.classifyImageUrl('blob:same', 'att:cache-test-2')));
        expect(w.posted.filter(p => p.msg.type === 'classify')).toHaveLength(1);
    });
});


describe('classifier client: emojis and stickers (frames)', () => {
    // [Drawing, Hentai, Neutral, Porn, Sexy]
    const CLEAR_SCORES = [0, 0, 0.95, 0.03, 0.02];
    const PORN_SCORES = [0, 0, 0.1, 0.9, 0];
    const mk = (perFrame: number[][], over: { sampler?: () => Promise<ImageBitmap[]> } = {}) => {
        const w = new FakeWorker();
        let n = 0;
        w.answer = (m) => m.type === 'classify' ? { type: 'result', id: m.id, scores: perFrame[Math.min(n++, perFrame.length - 1)], inferMs: 1 } : null;
        const bitmaps = perFrame.map(() => fakeBitmap());
        const sampler = vi.fn(over.sampler ?? (async () => bitmaps));
        const client = createClassifierClient({ workerFactory: async () => w, decoder: async () => fakeBitmap(), frameSampler: sampler });
        return { w, client, sampler, bitmaps };
    };

    it('scores every sampled frame and judges the worst: one explicit frame in an animation is explicit', async () => {
        const { client, w, sampler } = mk([CLEAR_SCORES, CLEAR_SCORES, PORN_SCORES, CLEAR_SCORES]);
        const r = await client.classifyFrames(new Blob(['x'], { type: 'image/gif' }));
        expect(sampler).toHaveBeenCalledTimes(1);
        expect(w.posted.filter(p => p.msg.type === 'classify')).toHaveLength(4);
        expect(isExplicit(r!)).toBe(true);
    });

    it('an all-clear animation is clear', async () => {
        const { client } = mk([CLEAR_SCORES, CLEAR_SCORES]);
        expect(isExplicit((await client.classifyFrames(new Blob(['x'])))!)).toBe(false);
    });

    it('caches by key: the second ask does not decode or score again', async () => {
        const { client, w, sampler } = mk([PORN_SCORES]);
        await client.classifyFrames(new Blob(['x']), 'em:s:att-1');
        await client.classifyFrames(new Blob(['y']), 'em:s:att-1');
        expect(sampler).toHaveBeenCalledTimes(1);
        expect(w.posted.filter(p => p.msg.type === 'classify')).toHaveLength(1);
    });

    it('a sampler that throws is "no verdict" (the caller fails open), never an exception', async () => {
        const { client } = mk([PORN_SCORES], { sampler: async () => { throw new Error('undecodable'); } });
        expect(await client.classifyFrames(new Blob(['x']))).toBeNull();
    });

    it('classifyFramesUrl only reads local blob:/data: URLs', async () => {
        const { client, sampler } = mk([PORN_SCORES]);
        expect(await client.classifyFramesUrl('https://example.com/a.png')).toBeNull();
        expect(sampler).not.toHaveBeenCalled();
    });
});
