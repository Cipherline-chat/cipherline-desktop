/** Apps are open: heavy visible work only warns; 3D files, blob workers and mouse look are allowed. Background and escape limits stay. */
import { describe, expect, it } from 'vitest';
import { FrameMonitor, MEMORY_LIMIT_BYTES, MEMORY_WARN_BYTES } from './monitor';
import { extOf, EXT_CONTENT_TYPE, isValidBundlePath, MAX_BUNDLE_BYTES, MAX_BUNDLE_FILES } from './release';
import { clappCsp } from './clapp-handler';
import { decidePermissionRequest } from '../permission-policy';
import { Miniapps } from '@cipherline/shared';

const mk = () => { const m = new FrameMonitor(); m.add('f'); return m; };

describe('monitor', () => {
    it('a busy visible app is warned once and never closed', () => {
        const m = mk(); const hot = { cpuPct: 400, memBytes: 1, visible: true };
        const got: unknown[] = [];
        for (let t = 0; t <= 600_000; t += 5_000) got.push(m.sample('f', hot, t));
        expect(got.filter(Boolean)).toEqual(['busy']);
    });
    it('a lot of memory warns once; only a runaway is closed', () => {
        const m = mk(); const big = { cpuPct: 1, memBytes: MEMORY_WARN_BYTES + 1, visible: true };
        expect(MEMORY_WARN_BYTES).toBeGreaterThanOrEqual(1024 ** 3);
        expect(m.sample('f', big, 0)).toBe('busy');
        expect(m.sample('f', big, 5_000)).toBeNull();
        expect(m.sample('f', { ...big, memBytes: MEMORY_LIMIT_BYTES + 1 }, 10_000)).toBe('memory');
    });
    it('background limits stay', () => {
        const m = mk(); const bg = { cpuPct: 50, memBytes: 1, visible: false };
        expect(m.sample('f', bg, 0)).toBeNull();
        expect(m.sample('f', bg, 60_000)).not.toBeNull();
    });
});

describe('bundle', () => {
    it('takes game assets', () => {
        for (const p of ['m/ship.glb', 'm/ship.gltf', 'm/ship.bin', 't/a.ktx2', 't/sky.hdr', 'f/a.ttf', 's/a.wav', 'v/intro.mp4', 'f/a.otf', 'f/a.woff', 's/a.flac', 't/a.basis']) {
            expect(isValidBundlePath(p), p).toBe(true);
            expect(EXT_CONTENT_TYPE[extOf(p)], p).toBeTruthy();
            expect(Miniapps.BUNDLE_EXTENSIONS as readonly string[], p).toContain(extOf(p));
        }
        for (const p of ['a.exe', 'a.dll', 'a.sh', 'a.bat']) expect(isValidBundlePath(p), p).toBe(false);
    });
    it('is big enough for a 3D game, and both lists agree', () => {
        expect(MAX_BUNDLE_BYTES).toBe(Miniapps.MiniappLimits.BUNDLE_MAX_BYTES);
        expect(MAX_BUNDLE_FILES).toBe(Miniapps.MiniappLimits.BUNDLE_MAX_FILES);
        expect(MAX_BUNDLE_BYTES).toBeGreaterThanOrEqual(100 * 1024 * 1024);
        expect(Object.keys(EXT_CONTENT_TYPE).sort()).toEqual([...Miniapps.BUNDLE_EXTENSIONS].sort());
    });
});

describe('frame', () => {
    it('may start blob workers and nothing wider', () => {
        const csp = clappCsp('a'.repeat(32), []);
        expect(csp).toContain('worker-src blob:;');
        expect(csp).toContain("child-src 'none'");
    });
    it('may lock the pointer, and still gets no camera or full screen', () => {
        const app = ['http://localhost:45500'];
        const ask = (permission: string) => decidePermissionRequest({ permission, requestingUrl: 'clapp://' + 'a'.repeat(32) + '/index.html', isMainFrame: false, topLevelUrl: app[0] + '/' }, app);
        expect(ask('pointerLock')).toBe(true);
        expect(ask('screen-wake-lock')).toBe(true);
        expect(decidePermissionRequest({ permission: 'screen-wake-lock', requestingUrl: 'https://player.vimeo.com/x', isMainFrame: false, topLevelUrl: app[0] + '/' }, app)).toBe(false);
        for (const p of ['media', 'fullscreen', 'geolocation', 'notifications', 'clipboard-read']) expect(ask(p), p).toBe(false);
    });
});
