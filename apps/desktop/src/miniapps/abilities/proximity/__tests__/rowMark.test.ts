// @vitest-environment jsdom
import { act, createElement as h, Fragment } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMix, resetMix } from '../mix';
import { TooFarRowMark } from '../ui';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => resetMix());

describe('the mark on a call list row', () => {
    it('shows while that person is out of range, and only on their row', () => {
        const box = document.body.appendChild(document.createElement('div'));
        const root = createRoot(box);
        const marks = () => box.querySelectorAll('.mapp-toofar').length;
        act(() => root.render(h(Fragment, null, h(TooFarRowMark, { identity: 'bob' }), h(TooFarRowMark, { identity: 'cat' }))));
        expect(marks()).toBe(0);
        act(() => applyMix(new Map([['bob', { v: 0, pan: 0 }]])));
        expect(marks()).toBe(1);
        act(() => resetMix());
        expect(marks()).toBe(0);
        act(() => root.unmount());
        box.remove();
    });
});
