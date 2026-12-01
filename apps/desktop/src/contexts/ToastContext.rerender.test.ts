// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { act, memo } from 'react';
import { createRoot, type Root } from 'react-dom/client';
// The toast buttons' motion helpers read this at import time; jsdom has none.
vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});

import { ToastProvider, useToast } from './ToastContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
const mount = async (el: React.ReactElement) => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(el); });
};
afterEach(async () => {
    await act(async () => { root?.unmount(); });
    host?.remove();
    root = null; host = null;
    vi.useRealTimers();
});

describe('ToastProvider', () => {
    it('showing, dismissing and expiring a toast does not re-render a consumer', async () => {
        vi.useFakeTimers();
        const seen: ReturnType<typeof useToast>[] = [];
        const Consumer = memo(function Consumer() { seen.push(useToast()); return null; });
        await mount(React.createElement(ToastProvider, null, React.createElement(Consumer)));
        expect(seen.length).toBe(1);

        await act(async () => { seen[0].push({ message: 'first toast' }); });
        expect(document.body.textContent).toContain('first toast'); // the stack itself did update
        await act(async () => { seen[0].push({ message: 'second toast' }); });
        await act(async () => { host!.querySelector('button')!.click(); }); // dismiss one
        await act(async () => { vi.advanceTimersByTime(10_000); });       // the other expires
        expect(document.body.textContent).not.toContain('toast');
        expect(seen.length).toBe(1);
    });

    it('outside a provider, useToast returns one constant no-op', async () => {
        const seen: ReturnType<typeof useToast>[] = [];
        const Consumer: React.FC<{ n: number }> = () => { seen.push(useToast()); return null; };
        await mount(React.createElement(Consumer, { n: 1 }));
        await act(async () => { root!.render(React.createElement(Consumer, { n: 2 })); });
        expect(seen.length).toBe(2);
        expect(seen[1]).toBe(seen[0]);
    });
});
