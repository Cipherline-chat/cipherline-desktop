// @vitest-environment jsdom
import { createElement, useRef } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDismissOnOutsideClick } from './useDismissOnOutsideClick';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const Menu = ({ onClose }: { onClose: () => void }) => {
    const ref = useRef<HTMLDivElement>(null);
    useDismissOnOutsideClick(ref, true, onClose);
    return createElement('div', { ref }, createElement('button', { id: 'item' }, 'Full screen'));
};

describe('a menu open above an app', () => {
    let root: Root; let box: HTMLElement; let frame: HTMLIFrameElement; const onClose = vi.fn();
    beforeEach(() => {
        onClose.mockReset();
        box = document.body.appendChild(document.createElement('div'));
        frame = document.body.appendChild(document.createElement('iframe'));
        root = createRoot(box);
        act(() => root.render(createElement(Menu, { onClose })));
    });
    afterEach(() => { act(() => root.unmount()); box.remove(); frame.remove(); });
    const focusIs = (el: Element | null) => vi.spyOn(document, 'activeElement', 'get').mockReturnValue(el);

    it('closes when somebody clicks into the app: only the lost focus tells', () => {
        const spy = focusIs(frame);
        window.dispatchEvent(new Event('blur'));
        expect(onClose).toHaveBeenCalledTimes(1);
        spy.mockRestore();
    });
    it('stays when the member goes to another program', () => {
        const spy = focusIs(document.getElementById('item'));
        window.dispatchEvent(new Event('blur'));
        expect(onClose).not.toHaveBeenCalled();
        spy.mockRestore();
    });
    it('closes on an ordinary click outside, not on one inside', () => {
        document.getElementById('item')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        expect(onClose).not.toHaveBeenCalled();
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
