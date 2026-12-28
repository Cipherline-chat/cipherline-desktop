/**
 * Who draws the main window's caption buttons (electron/window-chrome.ts), and
 * that main.ts actually routes both the BrowserWindow option and the live
 * theme repaint through it. 2026-11-21: Linux now uses the native overlay
 * like Windows (the HTML buttons were swallowed by a drag strip in 1.0.23).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { usesNativeCaptionOverlay, titleBarOverlayFor, callPopoutChromeFor, TITLE_BAR_HEIGHT_PX } from './window-chrome';
import { BOOT_THEME_IDS, bootPalette } from './theme-boot';

const main = readFileSync(resolve(__dirname, 'main.ts'), 'utf8');

describe('usesNativeCaptionOverlay', () => {
    it.each([
        ['win32', true],
        ['linux', true],
        ['darwin', false],   // traffic lights, never an overlay
        ['freebsd', false],
        ['', false],
    ])('%s -> %s', (platform, expected) => {
        expect(usesNativeCaptionOverlay(platform)).toBe(expected);
    });
});

describe('titleBarOverlayFor', () => {
    const colours = { color: '#0B0F1E', symbolColor: '#F4F7FF' };

    it('is the theme colours at the title bar height on Windows and Linux', () => {
        for (const p of ['win32', 'linux']) {
            expect(titleBarOverlayFor(p, colours)).toEqual({ ...colours, height: 34 });
        }
        expect(TITLE_BAR_HEIGHT_PX).toBe(34);
    });

    it('is undefined on macOS (no overlay option at all)', () => {
        expect(titleBarOverlayFor('darwin', colours)).toBeUndefined();
    });

    it('carries every built-in theme through unchanged on Linux', () => {
        for (const id of BOOT_THEME_IDS) {
            const pal = bootPalette(id);
            expect(titleBarOverlayFor('linux', pal.titleBar)).toEqual({ color: pal.titleBar.color, symbolColor: pal.titleBar.symbolColor, height: 34 });
        }
    });
});

describe('callPopoutChromeFor', () => {
    const colours = { color: 'black', symbolColor: 'white' };
    it('macOS gets a native title bar: the traffic lights sit in it, and the system moves the window', () => {
        expect(callPopoutChromeFor('darwin', colours)).toEqual({ frame: true, titleBarStyle: 'default' });
    });
    it.each(['win32', 'linux'])('%s stays frameless with the overlay buttons', (platform) => {
        expect(callPopoutChromeFor(platform, colours)).toEqual({ frame: false, titleBarStyle: 'hidden', titleBarOverlay: { ...colours, height: 34 } });
    });
    it('main.ts uses it, and the pop-out host does not force the frame off', () => {
        expect(main).toContain('...callPopoutChromeFor(process.platform,');
        const host = readFileSync(resolve(__dirname, 'call-popout.ts'), 'utf8');
        expect(host).toContain('frame: chrome.frame ?? false');
    });
});

describe('main.ts wiring', () => {
    it('the main BrowserWindow takes its overlay from titleBarOverlayFor', () => {
        expect(main).toContain('titleBarOverlay: titleBarOverlayFor(process.platform, themeColors.titleBar),');
    });

    it('the live theme repaint uses the same helper (no win32-only branch left)', () => {
        const fn = main.slice(main.indexOf('function paintWindowColors('), main.indexOf('\n}\n', main.indexOf('function paintWindowColors(')));
        expect(fn).toContain('titleBarOverlayFor(process.platform, titleBarColoursFor(colors, nightDive.active()))');
        expect(fn).toContain('setTitleBarOverlay(overlay)');
        expect(fn).not.toMatch(/platform === 'win32'/);
    });

    it('no other titleBarOverlay option is scoped to win32 only', () => {
        expect(main).not.toMatch(/titleBarOverlay:\s*process\.platform === 'win32'/);
    });

    it('positive control: the pre-fix option would fail the wiring check', () => {
        const before = main.replace('titleBarOverlay: titleBarOverlayFor(process.platform, themeColors.titleBar),', "titleBarOverlay: process.platform === 'win32' ? {");
        expect(before).toMatch(/titleBarOverlay:\s*process\.platform === 'win32'/);
    });
});

describe('the pop-out window can be moved', () => {
    // Real mouse proof: harness/call-popout-run.mjs, step barClicks (draggedBy). `none` cut the whole bar out of the drag area.
    it('the full screen view\'s own drag strip takes no part there', () => {
        const css = readFileSync(resolve(__dirname, '../src/components/call/popout/CallPopout.css'), 'utf8');
        expect(css).toContain('#call-fullscreen-root .drag-region { -webkit-app-region: initial; }');
    });
});
