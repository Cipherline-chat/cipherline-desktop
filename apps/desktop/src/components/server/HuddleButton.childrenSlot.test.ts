// @vitest-environment jsdom
/**
 * HuddleButton keeps no empty children slot. `expanded` is a per-channel choice that outlives the
 * calls; with the last call gone the slot (mt-1 + pb-2 = 12 px) used to render as an empty box under the
 * card, so some cards in a list were 12 px taller and the gaps between cards looked uneven (tester report,
 * 2026-11-29).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';

// jsdom has no matchMedia; a motion helper HuddleButton imports reads it at
// module load. Hoisted so it exists before that import runs.
vi.hoisted(() => {
    if (typeof window !== 'undefined' && !window.matchMedia) {
        (window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({
            matches: false, media: q, onchange: null,
            addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
        });
    }
});

import { HuddleButton } from './HuddleButton';

let root: Root;
const el = () => document.getElementById('root') as HTMLElement;

function render(over: Partial<React.ComponentProps<typeof HuddleButton>> = {}) {
    const props: React.ComponentProps<typeof HuddleButton> = {
        name: 'Calls',
        activeParticipantCount: 0,
        activeCallCount: 0,
        canConnect: true,
        isActiveForMe: false,
        expanded: false,
        onToggleExpanded: vi.fn(),
        onSpawn: vi.fn(),
        ...over,
    };
    act(() => { root.render(React.createElement(HuddleButton, props)); });
    return props;
}

beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    document.body.innerHTML = '<div id="root"></div>';
    root = createRoot(el());
});
afterEach(() => { act(() => root.unmount()); });

describe('HuddleButton — children slot', () => {
    const slot = () => el().querySelector('.pb-2.space-y-1, .pb-1');
    const kid = React.createElement('div', { 'data-testid': 'call-card' }, 'call');

    it('expanded with a running call renders the call cards', () => {
        render({ expanded: true, activeCallCount: 1, children: kid });
        expect(el().querySelector('[data-testid="call-card"]')).not.toBeNull();
    });

    it('expanded but with no calls left renders no empty slot', () => {
        render({ expanded: true, activeCallCount: 0 });
        expect(slot()).toBeNull();
    });
});
