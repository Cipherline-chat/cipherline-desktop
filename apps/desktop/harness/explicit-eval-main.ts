/* eslint-disable -- evaluation harness, not shipped */
// Runs the SHIPPED classifier client (same worker, same bundled model, same createImageBitmap downscale, same ImageDecoder frame sampling
// for animations, same thresholds) over files the runner serves at /__eval/<index>. Only scores and verdicts leave this page; the image bytes
// are never drawn, screenshotted or logged.
import { createClassifierClient } from '../src/utils/explicitBlur/client';
import { isSharedAssetExplicit, labelFor } from '../src/utils/explicitBlur/sharedAssets';
import type { TfBackend } from '../src/utils/explicitBlur/protocol';

const q = new URLSearchParams(location.search);
const backend = (q.get('backend') as TfBackend | null) || undefined;
const client = createClassifierClient({ backend, idleMs: 3_600_000, timeoutMs: 120_000 });

(window as any).__ready = client.warm().then(b => ({ backend: b, ...client.stats() }));
(window as any).__eval = async (idx: number) => {
    const blob = await (await fetch(`/__eval/${idx}`)).blob();
    const s = await client.classifyFrames(blob);
    if (!s) return { error: 'no verdict' };
    return {
        scores: s,
        // D3a: the sender's label (>= 0.45 explicit, >= 0.7 incl. Sexy suggestive); a Standard viewer acts on 'explicit', a Strict viewer on both;
        // shared pictures (avatars, emojis ...) are refused at Porn+Hentai >= 0.6.
        label: labelFor(s),
        standard: labelFor(s) === 'explicit',
        strict: labelFor(s) !== null,
        block: isSharedAssetExplicit(s),
        bytes: blob.size,
    };
};
document.getElementById('out')!.textContent = 'ready';
