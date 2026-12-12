import { describe, expect, it, vi, beforeEach } from 'vitest';
import { join } from 'node:path';
import { composeRnnoiseInlineWorklet } from '../../vite-plugin-rnnoise-worklet';
import { RNNOISE_INLINE_WORKLET_SOURCE } from './rnnoiseInWorkletSource';
import { escapeNonAsciiJs } from './asciiJsSource';
import { forgetWorkletModuleUrl, resetWorkletModuleUrlsForTests, workletModuleUrl } from './workletModuleUrl';

// next-ram-diet (2026-12-10): the build ships the in-worklet RNNoise processor as its own file, so the renderer never
// keeps its ~4.8 MB text. The file must be the very same program, and a file that fails to load must fall back.
const FILE_URL = 'http://127.0.0.1/assets/rnnoise-inline-worklet-abc.js';
vi.mock('virtual:rnnoise-inline-worklet-url', () => ({ default: FILE_URL }));

describe('RNNoise worklet as a build file', () => {
    it('the build composes exactly the app\'s source (with the build\'s one-byte escaping)', async () => {
        const glue = join(__dirname, '../../../../node_modules/@shiguredo/rnnoise-wasm/dist/rnnoise.js');
        const built = await composeRnnoiseInlineWorklet(join(__dirname, '../..'), glue);
        expect(built.length).toBeGreaterThan(4_000_000);
        expect(built).toBe(escapeNonAsciiJs(RNNOISE_INLINE_WORKLET_SOURCE));
        // eslint-disable-next-line no-control-regex
        expect(/[^\x00-\x7f]/.test(built)).toBe(false);
    }, 60_000);

    describe('loader', () => {
        beforeEach(() => { resetWorkletModuleUrlsForTests(); vi.resetModules(); });
        it('hands out the file URL and no text', async () => {
            const { loadInlineRnnoiseWorkletSource, BUILT_WORKLET_FILE } = await import('./rnnoiseSources');
            const { workletModuleUrl: url } = await import('./workletModuleUrl');
            const src = await loadInlineRnnoiseWorkletSource();
            expect(src).toBe(BUILT_WORKLET_FILE);
            expect(url('rnnoise-inline-worklet', src)).toBe(FILE_URL);
        });
        it('falls back to the in-memory source once the file failed to load', async () => {
            const { loadInlineRnnoiseWorkletSource } = await import('./rnnoiseSources');
            const wm = await import('./workletModuleUrl');
            await loadInlineRnnoiseWorkletSource();
            wm.forgetWorkletModuleUrl('rnnoise-inline-worklet');
            const src = await loadInlineRnnoiseWorkletSource();
            expect(src).toBe(RNNOISE_INLINE_WORKLET_SOURCE);
            expect(wm.workletModuleUrl('rnnoise-inline-worklet', src)).toMatch(/^blob:/);
        }, 60_000);
    });

    it('other processors keep their Blob URLs', () => {
        resetWorkletModuleUrlsForTests();
        expect(workletModuleUrl('gate-worklet', 'registerProcessor("g", class {})')).toMatch(/^blob:/);
        forgetWorkletModuleUrl('gate-worklet');
    });
});
