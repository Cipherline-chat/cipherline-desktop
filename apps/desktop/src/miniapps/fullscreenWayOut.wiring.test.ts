/**
 * Nobody gets stuck in full screen: a button of Cipherline's own is always there, outside what the app or a page can draw
 * on, and Esc is heard also from inside a frame.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const layer = read('./FrameLayer.tsx');
const web = read('./web/WebSlot.tsx');

describe('the way out of full screen', () => {
    it('the host bar stands above every app that is not a web page, and the app starts under it', () => {
        expect(layer).toContain('{fullscreen && !small && !webPage && rect && <FullscreenChrome');
        expect(layer).toContain('titleBarBottom() + (webPageRef.current ? 0 : FULL_BAR_H)');
        expect(layer).toMatch(/className="mapp-full-exit" onClick=\{\(\) => miniappsStore\.setFullscreen\(null\)\} aria-label=\{t\('Leave full screen'\)\}/);
    });
    it('a web page has the button in the host strip, which is there whatever the page shows', () => {
        const strip = web.slice(web.indexOf('<div className="cl-web-strip">'), web.indexOf('<div className="cl-web-area">'));
        expect(strip).toContain('{fullscreen && <button type="button" className="cl-web-ib" aria-label={t(\'Leave full screen\')}');
    });
    it('Esc from inside a frame leaves it too', () => {
        expect(layer).toContain('host?.onFrameEscape?.(');
        expect(read('../../electron/preload.ts')).toContain("ipcRenderer.on('miniapps:frame-escape'");
    });
});
