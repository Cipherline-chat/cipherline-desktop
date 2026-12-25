// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

let items: Array<Record<string, unknown>> = [];
const subs = new Set<() => void>();
vi.mock('../transfers', async (real) => ({
    ...(await real<typeof import('../transfers')>()),
    transfers: () => items,
    subscribeTransfers: (l: () => void) => { subs.add(l); return () => { subs.delete(l); }; },
}));

import { Transfers, TRANSFER_NOTICE_MS } from '../FilesHost';
import { transferSlot } from '../slot';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const set = (...states: string[]) => act(() => { items = states.map((state, i) => ({ id: `t${i}`, state, name: 'a', done: 1, total: 1 })); for (const l of subs) l(); });
const chip = () => document.querySelector('.mapp-xfer-chip');
afterEach(() => { vi.useRealTimers(); });

describe('the transfers notice', () => {
    it('leaves by itself after the last one, stays for a failure, and sits in an app\'s bar when one is open', () => {
        vi.useFakeTimers();
        const box = document.body.appendChild(document.createElement('div'));
        const root = createRoot(box);
        act(() => root.render(h(Transfers)));
        set('done');
        expect(chip()!.className).not.toContain('--quiet');
        expect(chip()!.parentElement).toBe(document.body);
        act(() => { vi.advanceTimersByTime(TRANSFER_NOTICE_MS); });
        expect(chip()!.className).toContain('--quiet');
        set('done', 'done');
        expect(chip()!.className).not.toContain('--quiet');
        set('done', 'failed');
        act(() => { vi.advanceTimersByTime(TRANSFER_NOTICE_MS * 5); });
        expect(chip()!.className).not.toContain('--quiet');
        const bar = document.body.appendChild(document.createElement('span'));
        let off: (() => void) | void;
        act(() => { off = transferSlot(bar); });
        expect(chip()!.parentElement).toBe(bar);
        expect(chip()!.className).toContain('--bar');
        act(() => { (off as () => void)(); });
        expect(chip()!.parentElement).toBe(document.body);
        act(() => root.unmount());
    });
});
