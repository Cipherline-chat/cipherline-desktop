// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startDividerDrag } from './dividerDrag';

const move = (x: number, buttons = 1) => document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, buttons }));
const sheet = () => document.querySelector('[data-divider-drag]');

describe('startDividerDrag', () => {
    let frames: FrameRequestCallback[] = [];
    const draw = () => { const f = frames; frames = []; for (const cb of f) cb(0); };
    beforeEach(() => {
        frames = [];
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb));
        vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => { frames = []; });
    });
    afterEach(() => { document.dispatchEvent(new MouseEvent('mouseup')); vi.restoreAllMocks(); });

    it('lays a sheet over the window while the button is down, and takes it away after', () => {
        const done = vi.fn();
        startDividerDrag(vi.fn(), done);
        expect(sheet()).not.toBeNull();
        document.dispatchEvent(new MouseEvent('mouseup'));
        expect(sheet()).toBeNull();
        expect(done).toHaveBeenCalledTimes(1);
    });
    it('hands on one move per frame, and the last one when the drag ends first', () => {
        const got: number[] = [];
        startDividerDrag((x) => got.push(x), vi.fn());
        move(10); move(20); move(30);
        expect(got).toEqual([]);
        draw();
        expect(got).toEqual([30]);
        move(40);
        document.dispatchEvent(new MouseEvent('mouseup'));
        expect(got).toEqual([30, 40]);
    });
    it('ends when the button was let go out of sight, or the window loses focus', () => {
        const done = vi.fn();
        startDividerDrag(vi.fn(), done);
        move(5, 0);
        expect(sheet()).toBeNull();
        startDividerDrag(vi.fn(), done);
        window.dispatchEvent(new Event('blur'));
        expect(sheet()).toBeNull();
        expect(done).toHaveBeenCalledTimes(2);
    });
    it('can be ended by its owner, once', () => {
        const done = vi.fn();
        const end = startDividerDrag(vi.fn(), done);
        end(); end();
        expect(done).toHaveBeenCalledTimes(1);
        expect(sheet()).toBeNull();
    });
});
