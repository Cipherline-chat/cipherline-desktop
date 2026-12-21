// @vitest-environment jsdom
/**
 * Home clickable sooner (home-interactive, 2026-12-18): the pieces that shorten the time from the painted Home copy to
 * a live, clickable Home. Measured with harness/home-boot-bench.mjs; these pin the behaviour each cut depends on.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import fs from 'node:fs';
import path from 'node:path';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { AfterFirstPaint, resetAfterFirstPaintForTests, AFTER_FIRST_PAINT_COPY_WAIT_MS } from './AfterFirstPaint';
import { HydrationProvider, useHydration, useHydrationActions, useHydrationReady, WhenHydrated } from '../contexts/HydrationContext';
import * as snapshot from '../utils/homeSnapshot';

const src = (p: string) => fs.readFileSync(path.join(__dirname, p), 'utf8');

let root: Root | null = null;
const mount = (el: React.ReactElement) => {
    const host = document.createElement('div');
    root = createRoot(host);
    act(() => { root!.render(el); });
    return host;
};
afterEach(() => { act(() => { root?.unmount(); }); root = null; vi.useRealTimers(); vi.restoreAllMocks(); });

describe('AfterFirstPaint', () => {
    beforeEach(() => { resetAfterFirstPaintForTests(); });

    it('mounts nothing in the first build, then stage 1, then stage 2, each in its own later task', () => {
        vi.useFakeTimers();
        const host = mount(React.createElement(React.Fragment, null,
            React.createElement(AfterFirstPaint, { stage: 1 }, React.createElement('i', { id: 'one' })),
            React.createElement(AfterFirstPaint, { stage: 2 }, React.createElement('i', { id: 'two' })),
        ));
        expect(host.querySelector('#one')).toBeNull();
        expect(host.querySelector('#two')).toBeNull();
        // jsdom: no requestIdleCallback, so whenIdle falls back to a short timer; the frame is a 16 ms timer or rAF.
        act(() => { vi.advanceTimersByTime(70); });
        expect(host.querySelector('#one')).not.toBeNull();
        expect(host.querySelector('#two')).toBeNull();
        act(() => { vi.advanceTimersByTime(60); });
        expect(host.querySelector('#two')).not.toBeNull();
    });

    it('waits for the painted Home copy to go before opening stage 1 (or gives up waiting after the cap)', () => {
        vi.useFakeTimers();
        let showing = true;
        const listeners = new Set<() => void>();
        vi.spyOn(snapshot, 'isHomeSnapshotShowing').mockImplementation(() => showing);
        vi.spyOn(snapshot, 'subscribeHomeSnapshot').mockImplementation(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; });
        const host = mount(React.createElement(AfterFirstPaint, { stage: 1 }, React.createElement('i', { id: 'one' })));
        act(() => { vi.advanceTimersByTime(2_000); });
        expect(host.querySelector('#one')).toBeNull();
        act(() => { showing = false; for (const l of [...listeners]) l(); });
        act(() => { vi.advanceTimersByTime(70); });
        expect(host.querySelector('#one')).not.toBeNull();

        // A copy that never lifts does not hold the hosts back forever.
        act(() => { root?.unmount(); }); root = null;
        resetAfterFirstPaintForTests();
        showing = true;
        const host2 = mount(React.createElement(AfterFirstPaint, { stage: 1 }, React.createElement('i', { id: 'one' })));
        act(() => { vi.advanceTimersByTime(AFTER_FIRST_PAINT_COPY_WAIT_MS + 100); });
        expect(host2.querySelector('#one')).not.toBeNull();
    });
});

describe('HydrationContext slices', () => {
    it('a reader of the setters is never re-rendered by settles; a reader of ready re-renders once', () => {
        let actionRenders = 0, readyRenders = 0;
        let full: ReturnType<typeof useHydration> | null = null;
        const Actions = React.memo(() => { useHydrationActions(); actionRenders++; return null; });
        const Ready = React.memo(() => { useHydrationReady(); readyRenders++; return null; });
        const Full: React.FC = () => { full = useHydration(); return null; };
        mount(React.createElement(HydrationProvider, null, React.createElement(Actions), React.createElement(Ready), React.createElement(Full)));
        expect(actionRenders).toBe(1); expect(readyRenders).toBe(1);
        act(() => { full!.markSettled('conversations', 'cache'); });
        act(() => { full!.markSettled('friends', 'cache'); });
        expect(actionRenders).toBe(1); expect(readyRenders).toBe(1);
        act(() => { full!.markSettled('servers', 'cache'); });
        expect(full!.ready).toBe(true);
        expect(actionRenders).toBe(1);
        expect(readyRenders).toBe(2);
        act(() => { full!.markSettled('servers'); full!.bumpGeneration(); });
        expect(actionRenders).toBe(1); expect(readyRenders).toBe(2);
    });

    it('WhenHydrated hands ready to its render prop', () => {
        let full: ReturnType<typeof useHydration> | null = null;
        const Full: React.FC = () => { full = useHydration(); return null; };
        const host = mount(React.createElement(HydrationProvider, null,
            React.createElement(Full),
            React.createElement(WhenHydrated, null, (ready: boolean) => React.createElement('b', null, ready ? 'yes' : 'no'))));
        expect(host.textContent).toBe('no');
        act(() => { full!.releaseGate(); });
        expect(host.textContent).toBe('yes');
    });
});

describe('wiring (source)', () => {
    const dash = src('Dashboard.tsx');
    it('the Dashboard does not subscribe to the whole hydration value, ready, or every billing status fetch', () => {
        expect(dash).toContain('useHydrationActions()');
        expect(dash).not.toMatch(/\buseHydration\(\)/);
        expect(dash).not.toMatch(/\buseHydrationCore\(\)/);
        expect(dash).not.toMatch(/\buseSubscription\(\)/);
        expect(dash).toContain('export default React.memo(Dashboard);');
    });
    it('last session\'s lists are in the first render, and the cache settle runs in the first build\'s own commit', () => {
        expect(dash).toMatch(/useState<any\[\]>\(\(\) => \{ const c = readCachedConversations\(userId\)/);
        expect(dash).toContain('useState<FriendsPayload | null>(() => readCachedFriends(userId))');
        expect(dash).toMatch(/useLayoutEffect\(\(\) => \{\s*if \(!userId \|\| !isHomeAvatarPrewarmDone\(userId\)\) return;/);
        expect(src('../hooks/useServers.ts')).toContain('useState<ServerInfo[]>(() => readCachedServers(userId))');
    });
    it('the gate lifts the copy in a layout effect, and App does not re-render the Dashboard for its own updates', () => {
        expect(src('HydrationGate.tsx')).toMatch(/React\.useLayoutEffect\(\(\) => \{ if \(ready\) \{ markHomeBoot\('ready'\); releaseHomeSnapshot\('ready'\);/);
        const app = src('../App.tsx');
        expect(app).toContain('const handleInviteConsumed = useCallback(');
        expect(app).toContain('useHydrationCore()');
    });
    it('the one-time pop-up hosts are behind AfterFirstPaint; the click-path hosts are not', () => {
        const stage1 = dash.slice(dash.indexOf('<AfterFirstPaint stage={1}>'), dash.indexOf('</AfterFirstPaint>', dash.indexOf('<AfterFirstPaint stage={1}>')));
        for (const h of ['DeviceApprovalHost', 'WhatsNewHost', 'MonthOneHost', 'AnnouncementPopupHost', 'FirstWeekNudges', 'TrialEndingPrompt', 'AgeDeclarePrompt']) expect(stage1).toContain(`<${h}`);
        for (const h of ['ServerPagesHost', 'MiniappsRoot', 'RulesHost', 'MemberStateHost', 'SafetyHost', 'CloudReviewHost', 'AppsHost']) {
            const at = dash.search(new RegExp(`<${h}[\\s/>]`));
            expect(at).toBeGreaterThan(0);
            const before = dash.slice(0, at);
            expect(before.lastIndexOf('<AfterFirstPaint')).toBeLessThan(before.lastIndexOf('</AfterFirstPaint>'));
        }
    });
});
