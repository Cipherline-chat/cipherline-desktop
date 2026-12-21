import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { maxShareFpsFor, clampShareFpsFor, effectiveShareShortSide } from './screenShare';

const UHD = { width: 3840, height: 2160 };
const QHD = { width: 2560, height: 1440 };
const FHD = { width: 1920, height: 1080 };
const ULTRAWIDE = { width: 3440, height: 1440 };
const MBP = { width: 3024, height: 1964 };

describe('90 fps is not offered above 1440p (owner 2026-12-20)', () => {
    it('a 4K screen shared at Source is capped at 60', () => {
        expect(maxShareFpsFor('screen:0:0', 'source', UHD, 'windows')).toBe(60);
        expect(maxShareFpsFor('screen:0:0', 'source', MBP, 'windows')).toBe(60);
    });
    it('a saved 90 on a 4K screen at Source is clamped to 60; lower rates are untouched', () => {
        expect(clampShareFpsFor(90, 'screen:0:0', 'source', UHD, 'windows')).toBe(60);
        for (const f of [60, 30, 15] as const) expect(clampShareFpsFor(f, 'screen:0:0', 'source', UHD, 'windows')).toBe(f);
    });
        // Windows screens report 120 by source; the resolution tier (shareTiers) holds 1440p and Source to 90 afterwards.
    it('named resolutions up to 1440p on a 4K screen keep 90', () => {
        for (const r of ['1440p', '1080p', '720p', '480p'] as const) expect(maxShareFpsFor('screen:0:0', r, UHD, 'windows')).toBe(120);
    });
    it('1440p and 1080p screens, and a 3440x1440 ultra-wide, keep 90 at Source', () => {
        for (const sc of [QHD, FHD, ULTRAWIDE]) expect(maxShareFpsFor('screen:0:0', 'source', sc, 'windows')).toBe(120);
    });
    it('a window is still 60, and an unknown screen size does not cap', () => {
        expect(maxShareFpsFor('window:1:0', 'source', FHD, 'windows')).toBe(60);
        expect(maxShareFpsFor('screen:0:0', 'source', null, 'windows')).toBe(120);
    });
    it('Linux (id cannot tell screen from window) is capped at 60 above 1440p too', () => {
        expect(maxShareFpsFor('screen:0:0', 'source', UHD, 'linux')).toBe(60);
        expect(maxShareFpsFor('screen:0:0', 'source', FHD, 'linux')).toBe(90);
    });
    it('a named size is never larger than the screen', () => {
        expect(effectiveShareShortSide('1440p', FHD)).toBe(1080);
        expect(effectiveShareShortSide('source', UHD)).toBe(2160);
    });
});

describe('wiring: every place that offers or applies a frame rate asks the resolution-aware cap', () => {
    const read = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');
    it('every file that calls clampShareFpsFor/maxShareFpsFor imports it (undefined identifier crashed the call screen)', () => {
        for (const f of ['components/ScreenSharePickerModal.tsx', 'components/call/ControlBar.tsx', 'components/SidebarConference.tsx']) {
            const src = read(f);
            for (const name of ['clampShareFpsFor', 'maxShareFpsFor']) {
                if (!new RegExp(`\\b${name}\\(`).test(src)) continue;
                const imp = src.match(/import\s*\{([^}]*)\}\s*from\s*'[^']*utils\/screenShare'/g) ?? [];
                expect(imp.some(i => new RegExp(`\\b${name}\\b`).test(i)), `${f} must import ${name}`).toBe(true);
            }
        }
    });
    it('picker, live chips, quality retune and start clamp', () => {
        expect(read('components/ScreenSharePickerModal.tsx')).toContain('maxShareFpsFor(selectedSourceId, resolution)');
        expect(read('components/call/ControlBar.tsx')).toContain('clampShareFpsFor(f, currentShareSourceId, qResolution)');
        const sc = read('components/SidebarConference.tsx');
        expect(sc).toContain('frameRate = clampShareFpsFor(frameRate, current.sourceId, resolution)');
        expect(sc).toContain('maxFps: maxShareFpsFor(cur.sourceId, cur.resolution)');
    });
});
