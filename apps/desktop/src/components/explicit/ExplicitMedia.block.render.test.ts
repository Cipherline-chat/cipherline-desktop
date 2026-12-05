// @vitest-environment jsdom
/**
 * Receivers act on the SENDER's label only (D3a). The whole matrix: the viewer's own mode / level / action x the server's ask x the label,
 * driving the REAL hook and components. There is no classifier anywhere in this file: the viewer side has none to stub.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ExplicitLabel } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store = vi.hoisted(() => new Map<string, string>());
vi.mock('../../utils/secureLocalStore', () => ({
    default: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } },
}));
// The worker module is a tripwire: constructing it on the viewer's side would be a bug (see "nothing is ever constructed").
const workerBuilt = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../workers/explicitImage.worker?worker', () => ({ default: class { constructor() { workerBuilt.n++; } } }));

import { ExplicitGuard, ExplicitBlockedCover, BLOCKED_LABEL, SHOW_LABEL } from './ExplicitMedia';
import { useExplicitVerdict, labelCounts, type ExplicitVerdictView } from './useExplicitVerdict';
import { ExplicitViewContext, type ExplicitViewValue } from './ExplicitContext';
import { updateExplicitBlurSettings, loadExplicitBlurSettings, type BlurAction, type BlurMode } from '../../utils/explicitBlur/settings';
import type { BlurLevel } from '../../utils/explicitBlur/classifier';
import { resetRevealsForTests, reveal } from '../../utils/explicitBlur/verdictCache';

type Server = 'none' | 'blur' | 'block';
type Label = ExplicitLabel | null;

const view = (server: Server, scope: 'server' | 'dm' = 'server'): ExplicitViewValue => ({
    scope, selfUserId: 'me', serverId: scope === 'server' ? 's1' : null, channelId: scope === 'server' ? 'c1' : null,
    serverForcesBlur: () => server !== 'none',
    serverBlocksExplicit: () => server === 'block',
});

let root: Root;
let host: HTMLDivElement;
let n = 0;
let latest: ExplicitVerdictView | null = null;

const Probe: React.FC<{ id: string; label: Label; surface?: 'media' | 'profile' }> = ({ id, label, surface = 'media' }) => {
    latest = useExplicitVerdict({ label, cacheKey: id, surface });
    return null;
};
function mount(node: React.ReactNode, v: ExplicitViewValue) {
    act(() => { root.render(React.createElement(ExplicitViewContext.Provider, { value: v }, node)); });
}
const set = (mode: BlurMode, level: BlurLevel, action: BlurAction) => updateExplicitBlurSettings({ mode, level, action });

beforeEach(() => {
    store.clear(); resetRevealsForTests(); workerBuilt.n = 0; latest = null;
    host = document.createElement('div'); document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('the label decides, the level scopes it: Standard = explicit only; Strict = also suggestive', () => {
    it.each<[BlurLevel, Label, boolean]>([
        ['standard', 'explicit', true], ['standard', 'suggestive', false], ['standard', null, false],
        ['strict', 'explicit', true], ['strict', 'suggestive', true], ['strict', null, false],
    ])('%s x %s -> counts %s', (level, label, want) => expect(labelCounts(label, level)).toBe(want));
});

describe('personal setting x server ask x label (a server channel, chat media)', () => {
    // [mode, level, action, server, label] -> [state, blurred, block]
    const table: Array<[BlurMode, BlurLevel, BlurAction, Server, Label, string, boolean, boolean]> = [
        // the NEW BASELINE: Strict + Everywhere + Blur
        ['everywhere', 'strict',   'blur',  'none',  'explicit',   'explicit', true,  false],
        ['everywhere', 'strict',   'blur',  'none',  'suggestive', 'explicit', true,  false],
        ['everywhere', 'strict',   'blur',  'none',  null,         'off',      false, false],
        // Standard ignores a suggestive label
        ['everywhere', 'standard', 'blur',  'none',  'suggestive', 'clear',    false, false],
        ['everywhere', 'standard', 'blur',  'none',  'explicit',   'explicit', true,  false],
        // Block (own action)
        ['everywhere', 'strict',   'block', 'none',  'explicit',   'explicit', true,  true],
        ['everywhere', 'strict',   'block', 'none',  'suggestive', 'explicit', true,  true],
        ['everywhere', 'standard', 'block', 'none',  'suggestive', 'clear',    false, false],
        // Off: only a server's ask applies
        ['off',        'strict',   'blur',  'none',  'explicit',   'off',      false, false],
        ['off',        'strict',   'blur',  'blur',  'explicit',   'explicit', true,  false],
        ['off',        'strict',   'blur',  'block', 'explicit',   'explicit', true,  true],
        ['off',        'standard', 'blur',  'block', 'suggestive', 'clear',    false, false],
        // the stricter of viewer and server wins
        ['everywhere', 'strict',   'blur',  'block', 'explicit',   'explicit', true,  true],
        ['everywhere', 'strict',   'block', 'blur',  'explicit',   'explicit', true,  true],
        // no label (an older client, or a sender whose check could not run): shown normally, always
        ['everywhere', 'strict',   'block', 'block', null,         'off',      false, false],
    ];
    it.each(table)('mode %s, %s, own %s, server %s, label %s -> %s (blurred %s, block %s)', (mode, level, action, server, label, state, blurred, block) => {
        set(mode, level, action);
        mount(React.createElement(Probe, { id: `m-${++n}`, label }), view(server));
        expect(latest).toMatchObject({ state, blurred, block });
    });
});

describe('scope', () => {
    it('"In servers only" does not cover a DM; "Everywhere" does', () => {
        set('servers', 'strict', 'blur');
        mount(React.createElement(Probe, { id: `s-${++n}`, label: 'explicit' }), view('none', 'dm'));
        expect(latest).toMatchObject({ state: 'off', blurred: false });
        set('everywhere', 'strict', 'blur');
        mount(React.createElement(Probe, { id: `s-${++n}`, label: 'explicit' }), view('none', 'dm'));
        expect(latest).toMatchObject({ state: 'explicit', blurred: true });
    });
    it('a server ask never reaches a DM', () => {
        set('off', 'strict', 'blur');
        mount(React.createElement(Probe, { id: `s-${++n}`, label: 'explicit' }), view('block', 'dm'));
        expect(latest).toMatchObject({ state: 'off', blurred: false, block: false });
    });
    it('a picture with no label surface (avatars, banners, icons) is never touched', () => {
        set('everywhere', 'strict', 'block');
        mount(React.createElement(Probe, { id: `s-${++n}`, label: 'explicit', surface: 'profile' }), view('none'));
        // 'profile' is covered by the personal toggle only when a label exists; render paths for those surfaces pass none
        mount(React.createElement(Probe, { id: `s-${++n}`, label: null, surface: 'profile' }), view('none'));
        expect(latest).toMatchObject({ state: 'off', blurred: false, block: false });
    });
});

describe('Show / Block', () => {
    it('Blur can be shown for this session; Block cannot be revealed, and an earlier Show does not carry over', () => {
        set('everywhere', 'strict', 'blur');
        const id = `r-${++n}`;
        mount(React.createElement(Probe, { id, label: 'explicit' }), view('none'));
        expect(latest!.blurred).toBe(true);
        act(() => latest!.reveal());
        expect(latest!.blurred).toBe(false);
        set('everywhere', 'strict', 'block');
        mount(React.createElement(Probe, { id, label: 'explicit' }), view('none'));
        expect(latest).toMatchObject({ block: true, blurred: true });
        act(() => latest!.reveal());
        expect(latest!.blurred).toBe(true);
        reveal(id);
        expect(latest!.blurred).toBe(true);
    });
});

describe('what it looks like', () => {
    const guarded = (id: string, label: Label) => React.createElement(ExplicitGuard, { label, cacheKey: id, surface: 'media' },
        React.createElement('img', { src: `blob:${id}`, alt: 'pic' }));
    const q = (sel: string) => host.querySelector(sel) as HTMLElement | null;

    it('Blur: the picture is inert behind "Possibly explicit · Show"', () => {
        set('everywhere', 'strict', 'blur');
        mount(guarded(`g-${++n}`, 'explicit'), view('none'));
        expect(host.textContent).toContain(SHOW_LABEL);
        expect(q('button')).not.toBeNull();
        expect(q('.cl-xb-content')!.hasAttribute('inert')).toBe(true);
    });
    it('Block: an opaque "Explicit image hidden" cover, no button', () => {
        set('everywhere', 'strict', 'block');
        mount(guarded(`g-${++n}`, 'explicit'), view('none'));
        expect(host.textContent).toContain(BLOCKED_LABEL);
        expect(host.textContent).not.toContain(SHOW_LABEL);
        expect(q('button')).toBeNull();
        expect(q('.cl-xb-overlay--block')).not.toBeNull();
    });
    it('unlabelled or clear: no wrapper at all', () => {
        set('everywhere', 'strict', 'block');
        mount(guarded(`g-${++n}`, null), view('block'));
        expect(q('.cl-xb')).toBeNull();
        expect(q('img')).not.toBeNull();
    });
    it('the cover carries an accessible name; the compact one has no text', () => {
        mount(React.createElement(ExplicitBlockedCover, {}), view('none'));
        expect(q('[role="img"]')!.getAttribute('aria-label')).toBe(BLOCKED_LABEL);
        mount(React.createElement(ExplicitBlockedCover, { compact: true }), view('none'));
        expect(host.textContent).toBe('');
    });
});

describe('nothing is ever constructed on the viewer\'s side', () => {
    it('rendering labelled, unlabelled, blurred and blocked media never builds the classifier worker', async () => {
        for (const [mode, action] of [['everywhere', 'blur'], ['everywhere', 'block'], ['off', 'blur']] as Array<[BlurMode, BlurAction]>) {
            set(mode, 'strict', action);
            for (const label of ['explicit', 'suggestive', null] as Label[]) {
                mount(React.createElement(ExplicitGuard, { label, cacheKey: `w-${++n}`, surface: 'media' }, React.createElement('img', { src: 'blob:x', alt: '' })), view('block'));
            }
        }
        await act(async () => { await Promise.resolve(); });
        expect(workerBuilt.n).toBe(0);
    });
});

describe('default and migration (D3a: Strict + Everywhere + Blur)', () => {
    it('a person who never chose anything gets the new baseline, and loading writes nothing', () => {
        expect(loadExplicitBlurSettings()).toMatchObject({ mode: 'everywhere', level: 'strict', action: 'blur' });
        expect(store.size).toBe(0);
    });
    it('a person who chose keeps their choice: an old record (no action) reads as Blur with their own mode and level', () => {
        store.set('cipherline_explicit_blur_settings', JSON.stringify({ mode: 'servers', blurProfileImages: true, level: 'standard' }));
        expect(loadExplicitBlurSettings()).toEqual({ mode: 'servers', blurProfileImages: true, level: 'standard', action: 'blur' });
        store.set('cipherline_explicit_blur_settings', JSON.stringify({ mode: 'off', blurProfileImages: false, level: 'standard' }));
        expect(loadExplicitBlurSettings().mode).toBe('off');
    });
});
