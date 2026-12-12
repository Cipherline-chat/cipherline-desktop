/**
 * First frame of an animated avatar / banner / server icon, as a PNG, off the
 * UI thread (utils/animatedImage.ts `getStill`).
 *
 * On the page this was createImageBitmap + a fresh canvas + drawImage +
 * canvas.toBlob: the draw and the read-back of a GPU canvas run on the UI
 * thread, and a list with many animated avatars arriving at once (opening Home
 * with 123 conversations, 607 avatars) made 218-321 ms freezes in the owner's
 * 2026-12-11 performance log (attributed to animatedImage.ts `extract`).
 *
 * Same pixels as before: decoded at full size, drawn 1:1, PNG out.
 * Protocol: utils/stillFrameProtocol.ts. No dynamic imports (they break the
 * worker build).
 */
import type { StillFrameRequest, StillFrameResponse } from '../utils/stillFrameProtocol';

interface WorkerScope {
    onmessage: ((e: MessageEvent<StillFrameRequest>) => void) | null;
    postMessage(message: StillFrameResponse): void;
}
const scope = self as unknown as WorkerScope;

scope.onmessage = async (e) => {
    const { id, blob } = e.data;
    try {
        const bmp = await createImageBitmap(blob);
        try {
            const canvas = new OffscreenCanvas(bmp.width, bmp.height);
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('no 2d context');
            ctx.drawImage(bmp, 0, 0);
            const out = await canvas.convertToBlob({ type: 'image/png' });
            scope.postMessage({ id, ok: true, blob: out });
        } finally {
            bmp.close();
        }
    } catch (err) {
        scope.postMessage({ id, ok: false, message: err instanceof Error ? err.message : String(err) });
    }
};
