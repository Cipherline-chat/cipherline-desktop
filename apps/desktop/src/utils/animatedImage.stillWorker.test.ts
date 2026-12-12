// @vitest-environment jsdom
/**
 * getStill makes the first frame in a worker (workers/stillFrame.worker.ts) so
 * a burst of animated avatars no longer freezes the UI thread (owner's
 * 2026-12-11 log: 218-321 ms in animatedImage.ts `extract`), and falls back to
 * the page path whenever the worker is missing, fails a file or breaks.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { getStill, __setStillWorkerFactoryForTests, STILL_WORKER_IDLE_MS } from './animatedImage';
import type { StillFrameRequest, StillFrameResponse } from './stillFrameProtocol';

class FakeWorker {
    onmessage: ((e: MessageEvent<StillFrameResponse>) => void) | null = null;
    onerror: ((e: ErrorEvent) => void) | null = null;
    posted: StillFrameRequest[] = [];
    terminated = false;
    private answer: (r: StillFrameRequest) => StillFrameResponse | 'crash' | 'silent';
    constructor(answer: (r: StillFrameRequest) => StillFrameResponse | 'crash' | 'silent') { this.answer = answer; }
    postMessage(r: StillFrameRequest) {
        this.posted.push(r);
        const a = this.answer(r);
        queueMicrotask(() => {
            if (a === 'silent') return;
            if (a === 'crash') { this.onerror?.({} as ErrorEvent); return; }
            this.onmessage?.({ data: a } as MessageEvent<StillFrameResponse>);
        });
    }
    terminate() { this.terminated = true; }
}

const png = (tag: string) => new Blob([tag], { type: 'image/png' });
let n = 0;
const src = () => new Blob([`GIF89a-${++n}`], { type: 'image/gif' });

// The page path (jsdom has no createImageBitmap / canvas.toBlob): a recognisable stand-in.
const pageStill = png('page');
beforeEach(() => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 2, height: 2, close() {} })));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb: BlobCallback) { cb(pageStill); });
    let urls = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => `blob:still-${++urls}-${(b as Blob).size}`);
});
afterEach(() => {
    __setStillWorkerFactoryForTests(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('getStill: first frame in a worker', () => {
    it('uses the worker\'s PNG and never touches the page canvas', async () => {
        const w = new FakeWorker((r) => ({ id: r.id, ok: true, blob: png('worker-still') }));
        __setStillWorkerFactoryForTests(() => w);
        const toBlob = vi.mocked(HTMLCanvasElement.prototype.toBlob);
        const blob = src();
        const url = await getStill(`blob:a-${n}`, blob);
        expect(url).toMatch(/^blob:still-/);
        expect(url).toContain(`-${png('worker-still').size}`);
        expect(w.posted).toHaveLength(1);
        expect(w.posted[0].blob).toBe(blob);
        expect(toBlob).not.toHaveBeenCalled();
    });

    it('one worker serves a burst of stills', async () => {
        let made = 0;
        const w = new FakeWorker((r) => ({ id: r.id, ok: true, blob: png(`s${r.id}`) }));
        __setStillWorkerFactoryForTests(() => { made++; return w; });
        const urls = await Promise.all(Array.from({ length: 12 }, (_, i) => getStill(`blob:burst-${i}`, src())));
        expect(urls.every(u => u !== null)).toBe(true);
        expect(made).toBe(1);
        expect(w.posted.map(p => p.id)).toEqual([...new Set(w.posted.map(p => p.id))]);
    });

    it('a file the worker cannot read gets the page path', async () => {
        const w = new FakeWorker((r) => ({ id: r.id, ok: false, message: 'decode' }));
        __setStillWorkerFactoryForTests(() => w);
        const url = await getStill('blob:bad-1', src());
        expect(url).toContain(`-${pageStill.size}`);
    });

    it('no worker in this runtime: the page path, and it does not retry making one', async () => {
        let tries = 0;
        __setStillWorkerFactoryForTests(() => { tries++; return null; });
        expect(await getStill('blob:noworker-1', src())).toContain(`-${pageStill.size}`);
        expect(await getStill('blob:noworker-2', src())).toContain(`-${pageStill.size}`);
        expect(tries).toBe(1);
    });

    it('a crashed worker: waiting stills fall back to the page, later ones go straight there', async () => {
        let made = 0;
        const w = new FakeWorker(() => 'crash');
        __setStillWorkerFactoryForTests(() => { made++; return w; });
        expect(await getStill('blob:crash-1', src())).toContain(`-${pageStill.size}`);
        expect(w.terminated).toBe(true);
        expect(await getStill('blob:crash-2', src())).toContain(`-${pageStill.size}`);
        expect(made).toBe(1);
    });

    it('the worker ends after a quiet spell and a new one is made for the next still', async () => {
        vi.useFakeTimers();
        const workers: FakeWorker[] = [];
        __setStillWorkerFactoryForTests(() => { const w = new FakeWorker((r) => ({ id: r.id, ok: true, blob: png('x') })); workers.push(w); return w; });
        await getStill('blob:idle-1', src());
        expect(workers[0].terminated).toBe(false);
        vi.advanceTimersByTime(STILL_WORKER_IDLE_MS + 1);
        expect(workers[0].terminated).toBe(true);
        await getStill('blob:idle-2', src());
        expect(workers).toHaveLength(2);
    });

    it('the worker is spelled the way Vite bundles it, and draws 1:1 to a PNG', () => {
        const here = dirname(fileURLToPath(import.meta.url));
        const page = readFileSync(join(here, 'animatedImage.ts'), 'utf8');
        expect(page).toMatch(/new Worker\(new URL\('\.\.\/workers\/stillFrame\.worker\.ts', import\.meta\.url\)/);
        const worker = readFileSync(join(here, '../workers/stillFrame.worker.ts'), 'utf8');
        expect(worker).toMatch(/new OffscreenCanvas\(bmp\.width, bmp\.height\)/);
        expect(worker).toMatch(/drawImage\(bmp, 0, 0\)/);
        expect(worker).toMatch(/convertToBlob\(\{ type: 'image\/png' \}\)/);
        expect(worker).not.toMatch(/import\(/);
    });
});
