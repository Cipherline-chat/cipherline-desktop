// @vitest-environment jsdom
/**
 * The image viewer must close even when its exit fade never reports finishing (reduce motion, a throttled
 * webview, an engine that drops animationend). Before the fix it waited on animationend alone and stayed
 * open as a full-screen layer that ate every click. Fix taken from Relined (Apache-2.0, Ben Daws).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
});

import { ImageLightbox } from './ImageLightbox';
import { ToastProvider } from '../contexts/ToastContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
});

function open(onClose: () => void) {
    act(() => { root.render(h(ToastProvider, null, h(ImageLightbox, { src: 'blob:x', onClose }))); });
}
const closeButton = () => document.body.querySelector<HTMLButtonElement>('button[aria-label="Close"]');

describe('ImageLightbox closing', () => {
    it('closes after the exit fade time even when no animationend arrives', () => {
        const onClose = vi.fn();
        open(onClose);
        expect(closeButton()).not.toBeNull();
        act(() => { closeButton()!.click(); });
        expect(onClose).not.toHaveBeenCalled();
        act(() => { vi.advanceTimersByTime(300); });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('calls onClose once when animationend and the timer both fire', () => {
        const onClose = vi.fn();
        open(onClose);
        act(() => { closeButton()!.click(); });
        const backdrop = document.body.querySelector<HTMLElement>('[style*="lb-bg-out"]');
        expect(backdrop).not.toBeNull();
        act(() => { backdrop!.dispatchEvent(new Event('animationend', { bubbles: true })); });
        expect(onClose).toHaveBeenCalledTimes(1);
        act(() => { vi.advanceTimersByTime(300); });
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
