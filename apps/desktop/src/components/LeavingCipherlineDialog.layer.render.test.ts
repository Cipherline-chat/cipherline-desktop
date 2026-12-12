// @vitest-environment jsdom
/**
 * The "You're leaving Cipherline" dialog must open ON TOP of whatever the link was
 * clicked in. Owner, 2026-12-09: clicking a song in a profile raised the dialog BEHIND
 * the profile (the plain `.mod` layer is z 1000; a profile is 10000-10001), so it looked
 * like nothing happened. The profile layers are read from their source, so raising a
 * profile above the dialog later fails here.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import LeavingCipherlineHost from './LeavingCipherlineDialog';
import { cancelLeave, getLeaveSnapshot, requestLeave } from '../utils/externalLinks/leaveGate';
import { describeExternalLink } from '../utils/externalLinks/describeLink';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    (window as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    });
});

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8');

/** Every z-index a profile view (popover, full profile, its sheets and badge popups) is drawn at. */
function profileLayers(): number[] {
    const zs: number[] = [];
    for (const m of read('ProfileModal.tsx').matchAll(/z-\[(\d+)\]/g)) zs.push(Number(m[1]));
    for (const f of ['../styles/profile-v3.css', '../styles/profile-card.css']) {
        for (const m of read(f).matchAll(/z-index:\s*(\d+)/g)) zs.push(Number(m[1]));
    }
    return zs;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
    const req = getLeaveSnapshot();
    if (req) act(() => cancelLeave(req.id));
    act(() => root?.unmount());
    host?.remove();
    document.body.innerHTML = '';
});

describe('Leaving-Cipherline dialog stacking', () => {
    it('the source scan finds the profile layers (guards the check below from passing on nothing)', () => {
        const zs = profileLayers();
        expect(zs).toContain(10000);
        expect(zs).toContain(10001);
    });

    it('opens above every profile layer', () => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        act(() => root!.render(React.createElement(LeavingCipherlineHost)));
        const model = describeExternalLink(new URL('https://open.spotify.com/track/2plbrEY59IikOBgBGLjaoe'));
        expect(model).not.toBeNull();
        act(() => { requestLeave(model!); });
        const overlay = document.querySelector<HTMLElement>('.mod');
        expect(overlay).not.toBeNull();
        expect(overlay!.querySelector('.lcd-card')).not.toBeNull();
        const z = Number(overlay!.style.zIndex);
        expect(z).toBeGreaterThan(Math.max(...profileLayers()));
    });
});
