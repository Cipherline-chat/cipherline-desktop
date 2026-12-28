// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { mirrorDocument, type DocumentMirror } from './documentMirror';

let m: DocumentMirror | null = null;
const tick = () => new Promise((r) => setTimeout(r, 0));
const other = () => document.implementation.createHTMLDocument('');
const style = (css: string, id?: string) => { const s = document.createElement('style'); s.textContent = css; if (id) s.id = id; document.head.append(s); return s; };
const sheets = (d: Document) => Array.from(d.head.querySelectorAll('style')).map((s) => s.textContent);

afterEach(() => {
    m?.stop(); m = null;
    document.head.replaceChildren();
    const h = document.documentElement;
    for (const { name } of Array.from(h.attributes)) h.removeAttribute(name);
});

describe('call pop-out: looks like the app', () => {
    it('copies stylesheets in order and never moves the originals', () => {
        style('a{}'); style('b{}');
        const d = other();
        m = mirrorDocument(document, d);
        expect(sheets(d)).toEqual(['a{}', 'b{}']);
        expect(sheets(document)).toEqual(['a{}', 'b{}']);
    });
    it('follows a theme switch, a late stylesheet and a removed one', async () => {
        const theme = style(':root{--x:1}', 'cl-theme'); const b = style('b{}');
        const d = other();
        m = mirrorDocument(document, d);
        theme.textContent = ':root{--x:2}';
        const mid = document.createElement('style'); mid.textContent = 'mid{}'; document.head.insertBefore(mid, b);
        await tick();
        expect(sheets(d)).toEqual([':root{--x:2}', 'mid{}', 'b{}']);
        b.remove();
        await tick();
        expect(sheets(d)).toEqual([':root{--x:2}', 'mid{}']);
    });
    it('gives a linked stylesheet its full address and drops ids', () => {
        const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/assets/x.css'; l.id = 'x'; document.head.append(l);
        const d = other();
        m = mirrorDocument(document, d);
        const c = d.head.querySelector('link')!;
        expect(c.getAttribute('href')).toBe(new URL('/assets/x.css', document.baseURI).href);
        expect(c.id).toBe('');
    });
    it('carries theme, language and direction, both ways of change', async () => {
        const h = document.documentElement;
        h.lang = 'ar'; h.dir = 'rtl'; h.dataset.theme = 'midnight'; h.style.setProperty('--cl-bg', '#111');
        const d = other();
        m = mirrorDocument(document, d);
        const o = d.documentElement;
        expect([o.lang, o.dir, o.dataset.theme, o.style.getPropertyValue('--cl-bg')]).toEqual(['ar', 'rtl', 'midnight', '#111']);
        h.removeAttribute('dir'); h.dataset.theme = 'rose'; h.style.removeProperty('--cl-bg'); h.style.setProperty('--cl-two', '2');
        await tick();
        expect([o.dir, o.dataset.theme, o.style.getPropertyValue('--cl-bg'), o.style.getPropertyValue('--cl-two')]).toEqual(['', 'rose', '', '2']);
    });
    it('leaves what the fullscreen view writes for its own window alone, in both windows', async () => {
        const h = document.documentElement;
        h.dataset.clFullscreen = 'on'; h.dataset.clOccluded = 'on'; h.dataset.clWindow = 'blurred'; h.style.setProperty('--cl-fs-console-w', '240px');
        const d = other(); const o = d.documentElement;
        o.dataset.clFsIdle = 'on'; o.style.setProperty('--cl-call-dock-bottom', '9px');
        m = mirrorDocument(document, d);
        h.dataset.theme = 'x';
        await tick();
        for (const a of ['data-cl-fullscreen', 'data-cl-occluded', 'data-cl-window']) expect(o.hasAttribute(a), a).toBe(false);
        expect(o.style.getPropertyValue('--cl-fs-console-w')).toBe('');
        expect([o.dataset.clFsIdle, o.style.getPropertyValue('--cl-call-dock-bottom'), o.dataset.theme]).toEqual(['on', '9px', 'x']);
    });
    it('stops when told to', async () => {
        const d = other();
        m = mirrorDocument(document, d); m.stop();
        style('late{}');
        await tick();
        expect(sheets(d)).toEqual([]);
    });
});
