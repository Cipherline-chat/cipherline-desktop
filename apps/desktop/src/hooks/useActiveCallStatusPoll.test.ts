// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CallStates } from '../utils/callStatus';

const post = vi.fn();
vi.mock('axios', () => ({ default: { post: (...a: unknown[]) => post(...a) } }));

import { useActiveCallStatusPoll, CALL_STATUS_POLL_MS, CALL_STATUS_IDLE_MS } from './useActiveCallStatusPoll';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let hidden = false;
let root: Root | null = null;
const ref: { current: CallStates } = { current: {} };
const onStatuses = vi.fn();
const Host: React.FC<{ token: string | null; n?: number }> = ({ token }) => {
    // A fresh callback every render, as a caller might pass.
    useActiveCallStatusPoll(token, ref, s => onStatuses(s));
    return null;
};
const render = async (token: string | null, n = 0) => {
    root ??= createRoot(document.createElement('div'));
    await act(async () => { root!.render(React.createElement(Host, { token, n })); });
};
const tick = async (ms = CALL_STATUS_POLL_MS) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const setHidden = async (v: boolean) => {
    hidden = v;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0); });
};

beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    ref.current = {};
    onStatuses.mockReset();
    post.mockReset();
    post.mockResolvedValue({ data: { a: { active: true } } });
});
afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = null;
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('useActiveCallStatusPoll', () => {
    it('uses no interval, looks slowly while idle, and reads the active ids at each tick', async () => {
        const spy = vi.spyOn(globalThis, 'setInterval');
        await render('tok');
        await tick();
        expect(post).not.toHaveBeenCalled(); // nothing active

        ref.current = { a: { duration: 1, active: true }, b: { duration: 1, active: false } };
        await render('tok', 1);
        await tick(CALL_STATUS_IDLE_MS - CALL_STATUS_POLL_MS); // idle cadence until a call is tracked
        ref.current = { c: { duration: 1, active: true } };
        await render('tok', 2);
        await tick();

        expect(post.mock.calls.map(c => c[1])).toEqual([{ session_ids: ['a'] }, { session_ids: ['c'] }]);
        expect(onStatuses).toHaveBeenCalledTimes(2);
        expect(spy).not.toHaveBeenCalled();
    });

    it('asks nothing while hidden, and once as soon as it is visible again', async () => {
        ref.current = { a: { duration: 1, active: true } };
        await render('tok');
        await setHidden(true);
        await tick(CALL_STATUS_POLL_MS * 5);
        expect(post).not.toHaveBeenCalled();
        await setHidden(false);
        expect(post).toHaveBeenCalledTimes(1);
    });

    it('does nothing without a token and cleans up on unmount', async () => {
        ref.current = { a: { duration: 1, active: true } };
        await render(null);
        await tick();
        expect(post).not.toHaveBeenCalled();
        await render('tok');
        await act(async () => { root!.unmount(); });
        root = null;
        await tick();
        await setHidden(false);
        expect(post).not.toHaveBeenCalled();
    });
});
