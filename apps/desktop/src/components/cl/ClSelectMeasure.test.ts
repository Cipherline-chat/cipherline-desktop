// @vitest-environment jsdom
/**
 * ClSelect sizes its menu from a measurement of that same menu. When a cap a
 * fraction of a pixel short brought in a scrollbar that wrapped a label, the
 * measurement flipped between two heights until React threw "Maximum update
 * depth exceeded" (error #185): opening Screen Lock's "Lock after inactivity"
 * crashed the app at some display scales.
 *
 * jsdom has no layout, so the menu's geometry is modelled here from what real
 * Chromium reported: natural height 243.5px, and 20px taller whenever the cap
 * is short of that (scrollbar, so the longest label wraps).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ClSelect } from './ClSelect';

vi.mock('../../utils/clPhysics', () => ({ playIco: () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NATURAL = 243.5;
const WRAPPED = 263.5;
const content = (el: HTMLElement) => ((parseFloat(el.style.maxHeight) || 280) < NATURAL ? WRAPPED : NATURAL);
const isMenu = (el: Element) => el.classList.contains('selm');

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
    vi.useFakeTimers();
    // scrollHeight excludes the 2px border and snaps DOWN here, as on the affected scales.
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
        return isMenu(this) ? Math.floor(content(this as HTMLElement) - 2) : 0;
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const el = this as HTMLElement;
        const height = isMenu(el) ? Math.min(content(el), parseFloat(el.style.maxHeight) || 280) : 36;
        return { top: 100, bottom: 100 + height, left: 0, right: 180, width: 180, height, x: 0, y: 100, toJSON: () => ({}) } as DOMRect;
    });
    Element.prototype.scrollIntoView = () => {};
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

const OPTIONS = ['Never (manual only)', '1 minute', '5 minutes', '15 minutes', '30 minutes', '1 hour']
    .map((label, i) => ({ value: String(i), label }));

describe('ClSelect menu measurement', () => {
    it('settles on the natural height, opens and picks without looping', () => {
        const onChange = vi.fn();
        act(() => root.render(React.createElement(ClSelect<string>, { options: OPTIONS, value: '2', onChange })));
        act(() => { host.querySelector<HTMLButtonElement>('.selt')!.click(); });
        const menu = document.querySelector<HTMLElement>('.selm')!;
        // Rounded up: never short of the content, so no scrollbar and no wrap.
        expect(menu.style.maxHeight).toBe('244px');

        act(() => { menu.querySelectorAll('button')[3].click(); });
        act(() => { vi.advanceTimersByTime(1000); });
        expect(onChange).toHaveBeenCalledWith('3');
    });
});
