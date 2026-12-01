// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LiveCallDuration } from './LiveCallDuration';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(async () => { await act(async () => { root?.unmount(); }); root = null; vi.useRealTimers(); });

describe('LiveCallDuration', () => {
    it('counts up once a second without re-rendering its parent, and stops on unmount', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        let parentRenders = 0;
        let commits = 0;
        const Parent: React.FC = () => {
            parentRenders++;
            return React.createElement(Profiler, { id: 'clock', onRender: () => { commits++; } },
                React.createElement(LiveCallDuration, { startMs: Date.parse('2025-12-31T23:59:00Z') }));
        };
        const host = document.createElement('div');
        root = createRoot(host);
        await act(async () => { root!.render(React.createElement(Parent)); });
        expect(host.textContent).toBe('01:00');
        await act(async () => { vi.advanceTimersByTime(1000); });
        await act(async () => { vi.advanceTimersByTime(1000); });
        expect(host.textContent).toBe('01:02');
        expect(commits).toBe(3);
        expect(parentRenders).toBe(1);
        await act(async () => { root!.unmount(); });
        root = null;
        expect(vi.getTimerCount()).toBe(0);
    });

    it('shows 00:00 for an unreadable or future start time', async () => {
        for (const startMs of [NaN, Date.now() + 60_000]) {
            const host = document.createElement('div');
            root = createRoot(host);
            await act(async () => { root!.render(React.createElement(LiveCallDuration, { startMs })); });
            expect(host.textContent).toBe('00:00');
            await act(async () => { root!.unmount(); });
            root = null;
        }
    });
});
