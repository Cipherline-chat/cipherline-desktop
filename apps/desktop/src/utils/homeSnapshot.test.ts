// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mem, fakeStore } = vi.hoisted(() => {
    const mem = new Map<string, string>();
    return {
        mem,
        fakeStore: {
            getItem: (k: string) => mem.get(k) ?? null,
            setItem: (k: string, v: string) => { mem.set(k, v); },
            removeItem: (k: string) => { mem.delete(k); },
            isAccountReady: (u: string) => u === 'u1',
        },
    };
});
vi.mock('./secureLocalStore', () => ({ default: fakeStore, secureLocalStore: fakeStore }));

import {
    scrubTree, paintBlocker, buildSnapshotOverlay, captureHomeSnapshot, readHomeSnapshot, captureBlocker,
    releaseHomeSnapshot, isHomeSnapshotShowing, HOME_SNAPSHOT_VERSION, HOME_SNAPSHOT_MAX_AGE_MS, type HomeSnapshot,
} from './homeSnapshot';

function dashboard(inner = ''): HTMLElement {
    const root = document.createElement('div');
    root.setAttribute('data-layout', 'drift');
    root.innerHTML = `<div data-ob-anchor="home-pane"><span data-ob-anchor="home-eyebrow">Monday, January 5</span><h1 data-ob-anchor="home-greeting">Good evening, Dawson.</h1>${inner}</div>`;
    document.body.appendChild(root);
    return root;
}

describe('homeSnapshot (instant Home)', () => {
    beforeEach(() => { mem.clear(); document.body.innerHTML = ''; document.head.innerHTML = ''; });

    it('scrubs everything that can run, fetch or navigate', () => {
        const host = document.createElement('div');
        host.innerHTML = `
          <script>alert(1)</script><iframe src="https://x"></iframe><form action="/x"><input></form>
          <a href="javascript:alert(1)" onclick="alert(1)" onmouseover="x()">link</a>
          <img src="https://evil.example/p.png" onerror="alert(1)"><img src="data:image/webp;base64,AAAA">
          <svg><use href="#icon"></use><use href="https://evil.example/s.svg#i"></use></svg>
          <div style="color: red; background-image: url(https://evil.example/t.png)">x</div>
          <div style="background: url('data:image/png;base64,AAAA')">y</div>
          <style>.a { background: url(https://evil.example/c) }</style><style>.b { color: red }</style>
          <canvas></canvas><button tabindex="0" autofocus>b</button>`;
        scrubTree(host);
        const html = host.innerHTML;
        expect(html).not.toMatch(/<script|<iframe|<form|<canvas|javascript:|onclick|onmouseover|onerror|evil\.example|autofocus|tabindex/i);
        expect(html).toContain('data:image/webp;base64,AAAA');
        expect(html).toContain('href="#icon"');
        expect(html).toContain('color: red');
        expect(html).toContain("url('data:image/png;base64,AAAA')");
        expect(html).toContain('.b { color: red }');
    });

    it('captures Home (not another view), only for a ready account and never with a Screen Lock PIN or a dialog open', () => {
        expect(captureHomeSnapshot('u1', dashboard('<script>x()</script>'), 'Dawson')).toBeGreaterThan(0);
        const snap = readHomeSnapshot('u1')!;
        expect(snap.v).toBe(HOME_SNAPSHOT_VERSION);
        expect(snap.firstName).toBe('Dawson');
        expect(snap.html).not.toContain('<script');

        mem.clear();
        const other = document.createElement('div');
        document.body.appendChild(other);
        expect(captureHomeSnapshot('u1', other, 'Dawson')).toBe(0); // no Home in it
        expect(captureHomeSnapshot('u2', dashboard(), 'Dawson')).toBe(0); // account not ready

        mem.set('cipherline_screenlock_settings', JSON.stringify({ enabled: true, verifier: { ctB64: 'x' } }));
        expect(captureBlocker()).toBe('screen-lock');
        expect(captureHomeSnapshot('u1', dashboard(), 'Dawson')).toBe(0);
        mem.delete('cipherline_screenlock_settings');

        const dlg = document.createElement('div');
        dlg.setAttribute('role', 'dialog');
        document.body.appendChild(dlg);
        expect(captureBlocker()).toBe('dialog');
        expect(captureHomeSnapshot('u1', dashboard(), 'Dawson')).toBe(0);
        dlg.remove();
    });

    it('skips capture while a closed dialog\'s backdrop or a fade is still on screen', () => {
        document.body.innerHTML = '';
        const appRoot = document.createElement('div'); appRoot.id = 'root'; document.body.appendChild(appRoot);
        const big = { width: 1366, height: 768, top: 0, left: 0, right: 1366, bottom: 768, x: 0, y: 0, toJSON() {} } as DOMRect;
        const small = { ...big, width: 300, height: 60 } as DOMRect;
        Object.defineProperty(window, 'innerWidth', { value: 1366, configurable: true });
        Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true });
        expect(captureBlocker()).toBe(null);

        // A portaled backdrop (ClModal: .cl-kit > .mod, fixed, full window) left after role="dialog" went away.
        const kit = document.createElement('div'); const mod = document.createElement('div');
        mod.style.position = 'fixed'; mod.getBoundingClientRect = () => big;
        expect(captureBlocker()).toBe(null); // transparent full-window layer (the apps layer): nothing dimmed
        mod.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
        kit.appendChild(mod); document.body.appendChild(kit);
        expect(captureBlocker()).toBe('fade');
        mod.style.opacity = '0';
        expect(captureBlocker()).toBe(null); // fully faded out = not on screen
        mod.style.opacity = '1'; mod.getBoundingClientRect = () => small; // a toast is fine
        expect(captureBlocker()).toBe(null);
        kit.remove();

        // The Night Dive sea (default Dark theme): opaque, fixed, full window, portaled to <body>, but BEHIND the app
        // (z-index -1). It is on screen all the time, so counting it blocked every capture (2026-12-19).
        const sea = document.createElement('div');
        sea.style.position = 'fixed'; sea.style.zIndex = '-1'; sea.style.backgroundColor = 'rgb(11, 15, 30)';
        sea.getBoundingClientRect = () => big;
        document.body.appendChild(sea);
        expect(captureBlocker()).toBe(null);
        sea.style.zIndex = '50'; // the same layer OVER the app is a backdrop
        expect(captureBlocker()).toBe('fade');
        sea.remove();

        // A running, finite fade on a big element; a looping idle animation does not block.
        const el = document.createElement('div'); el.getBoundingClientRect = () => big; appRoot.appendChild(el);
        const anim = (endTime: number) => ({ playState: 'running', effect: { target: el, getComputedTiming: () => ({ endTime }) } });
        const doc = document as unknown as { getAnimations: () => unknown[] };
        const orig = doc.getAnimations;
        doc.getAnimations = () => [anim(260)];
        expect(captureBlocker()).toBe('fade');
        doc.getAnimations = () => [anim(Infinity)];
        expect(captureBlocker()).toBe(null);
        doc.getAnimations = orig;
    });

    it('paints only when it matches this launch', () => {
        captureHomeSnapshot('u1', dashboard(), 'Dawson');
        const snap = readHomeSnapshot('u1')!;
        const now = snap.at + 1000;
        expect(paintBlocker(snap, now)).toBeNull();
        expect(paintBlocker(null, now)).toBe('none');
        expect(paintBlocker({ ...snap, v: 999 }, now)).toBe('none');
        expect(paintBlocker(snap, snap.at + HOME_SNAPSHOT_MAX_AGE_MS + 1)).toBe('stale');
        expect(paintBlocker({ ...snap, w: snap.w + 40 }, now)).toBe('window-size');
        expect(paintBlocker({ ...snap, locale: 'xx' }, now)).toBe('locale');
        expect(paintBlocker({ ...snap, look: { ...snap.look, 'data-theme': 'midnight' } }, now)).toBe('look:data-theme');
        mem.set('cipherline_screenlock_settings', JSON.stringify({ enabled: true }));
        expect(paintBlocker(snap, now)).toBe('screen-lock');
        mem.set('cipherline_screenlock_settings', '{corrupt');
        expect(paintBlocker(snap, now)).toBe('screen-lock'); // unreadable = assume locked
    });

    it('builds an inert, scrubbed overlay with today\'s date and greeting', () => {
        const snap: HomeSnapshot = {
            v: HOME_SNAPSHOT_VERSION, at: Date.now(), w: 1, h: 1, dpr: 1, locale: 'en', look: {}, firstName: 'Dawson',
            html: '<div data-layout="drift"><span data-ob-anchor="home-eyebrow">old date</span><h1 data-ob-anchor="home-greeting">Good evening, Dawson.</h1><img src="blob:x" onerror="alert(1)"></div>',
        };
        const morning = new Date(2026, 11, 18, 9, 0, 0);
        const overlay = buildSnapshotOverlay(snap, morning)!;
        expect(overlay.hasAttribute('inert')).toBe(true);
        expect(overlay.getAttribute('aria-hidden')).toBe('true');
        expect(overlay.querySelector('[data-ob-anchor="home-greeting"]')!.textContent).toBe('Good morning, Dawson.');
        expect(overlay.querySelector('[data-ob-anchor="home-eyebrow"]')!.textContent).toMatch(/December 18/);
        expect(overlay.innerHTML).not.toMatch(/onerror|blob:/);
        // Two top-level elements = not one Dashboard: refused.
        expect(buildSnapshotOverlay({ ...snap, html: '<div></div><div></div>' })).toBeNull();
    });

    it('release is a no-op when nothing is painted', () => {
        expect(isHomeSnapshotShowing()).toBe(false);
        releaseHomeSnapshot('ready');
        expect(isHomeSnapshotShowing()).toBe(false);
    });
});
