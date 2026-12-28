// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPopoutWindow, type CallPopoutBridge, type PopoutHostState } from './popoutWindow';
import { createPopoutController } from './popoutController';
import { viewWindows, __resetViewWindowsForTests } from '../../../utils/viewWindows';

const page = () => { const d = document.implementation.createHTMLDocument(''); Object.defineProperty(d, 'readyState', { value: 'complete' }); return d; };
const fakeWindow = () => {
    const w = { closed: false, name: 'cl-call-x', document: page(), addEventListener: vi.fn(), removeEventListener: vi.fn(), close: vi.fn(() => { w.closed = true; }) };
    return w;
};
const HOST = (open: boolean): PopoutHostState => ({ open, alwaysOnTop: false, maximized: false });
function bridge(name: string | null = 'cl-call-x') {
    const subs = new Set<(s: PopoutHostState) => void>();
    const b: CallPopoutBridge = { ticket: vi.fn(async () => name), state: async () => HOST(false), control: vi.fn(), onState: (cb) => { subs.add(cb); return () => { subs.delete(cb); }; } };
    return { b, say: (open: boolean) => { for (const s of [...subs]) s(HOST(open)); }, subs };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); __resetViewWindowsForTests(); });

describe('call pop-out: the window itself', () => {
    it('opens an empty page under the ticket name, clears the name and builds the places the view needs', async () => {
        const { b, say } = bridge(); const w = fakeWindow();
        const open = vi.fn(() => { queueMicrotask(() => say(true)); return w as unknown as Window; });
        const p = createPopoutWindow(b, open);
        const done = p.open();
        await vi.advanceTimersByTimeAsync(500);
        expect(await done).toBe(true);
        expect(open).toHaveBeenCalledWith('about:blank', 'cl-call-x', 'popup');
        expect(w.name).toBe('');
        expect(w.document.title).toBe('Cipherline call');
        expect(Array.from(w.document.body.children).map((e) => e.id)).toEqual(['call-popout-bar-root', 'call-fullscreen-root', 'call-fullscreen-controls-root', 'call-popout-cover-root']);
        expect(viewWindows()).toHaveLength(2);
        p.close();
        expect(w.close).toHaveBeenCalled();
        expect(b.control).toHaveBeenCalledWith('close');
        expect(viewWindows()).toHaveLength(1);
    });
    it('does not even try without a ticket, and says no when the host refuses', async () => {
        const open = vi.fn(() => null);
        expect(await createPopoutWindow(bridge(null).b, open).open()).toBe(false);
        expect(open).not.toHaveBeenCalled();
        expect(await createPopoutWindow(bridge().b, open).open()).toBe(false);
    });
    it('waits for the host, then for the page that stays (WebView2 swaps the first one)', async () => {
        const { b, say } = bridge(); const w = fakeWindow(); const first = w.document;
        const p = createPopoutWindow(b, () => w as unknown as Window);
        const done = p.open();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(p.current()).toBeNull();
        w.document = page(); say(true);
        await vi.advanceTimersByTimeAsync(500);
        expect(await done).toBe(true);
        expect(first.getElementById('call-fullscreen-root')).toBeNull();
        expect(w.document.getElementById('call-fullscreen-root')).not.toBeNull();
    });
    it('gives up when the window never comes up, and leaves nothing behind', async () => {
        const { b, subs } = bridge(); const w = fakeWindow();
        const p = createPopoutWindow(b, () => w as unknown as Window);
        const done = p.open();
        await vi.advanceTimersByTimeAsync(7_000);
        expect(await done).toBe(false);
        expect(w.close).toHaveBeenCalled();
        expect(subs.size).toBe(0);
        expect(viewWindows()).toHaveLength(1);
    });
    it('draws again when the page inside is replaced later', async () => {
        const { b, say } = bridge(); const w = fakeWindow();
        const p = createPopoutWindow(b, () => w as unknown as Window);
        void p.open(); say(true);
        await vi.advanceTimersByTimeAsync(500); say(true); await vi.advanceTimersByTimeAsync(500);
        expect(p.current()?.generation).toBe(1);
        w.document = page();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(p.current()?.generation).toBe(2);
        expect(w.document.getElementById('call-fullscreen-root')).not.toBeNull();
        p.close();
    });
    it('notices the member closing it, whichever side says so first', async () => {
        for (const how of ['host', 'page'] as const) {
            const { b, say } = bridge(); const w = fakeWindow();
            const c = createPopoutController(b, (x) => createPopoutWindow(x, () => { queueMicrotask(() => say(true)); return w as unknown as Window; }));
            c.send({ type: 'call', id: 'a', now: 0 });
            c.popOut();
            await vi.advanceTimersByTimeAsync(600);
            expect(c.get()).toMatchObject({ phase: 'open', out: true, face: 'call' });
            if (how === 'host') say(false); else { w.closed = true; await vi.advanceTimersByTimeAsync(500); }
            expect(c.get()).toMatchObject({ phase: 'closed', out: false, view: null });
            c.dispose();
        }
    });
    it('an ended call closes it at once', async () => {
        const { b, say } = bridge(); const w = fakeWindow();
        const c = createPopoutController(b, (x) => createPopoutWindow(x, () => { queueMicrotask(() => say(true)); return w as unknown as Window; }));
        c.send({ type: 'call', id: 'a', now: Date.now() });
        c.popOut();
        await vi.advanceTimersByTimeAsync(600);
        c.send({ type: 'call', id: null, now: Date.now() });
        expect(c.get().phase).toBe('closed');
        expect(w.close).toHaveBeenCalled();
        expect(b.control).toHaveBeenCalledWith('close');
        c.dispose();
    });
    it('a move to a call that never arrives closes it after the wait', async () => {
        const { b, say } = bridge(); const w = fakeWindow();
        const c = createPopoutController(b, (x) => createPopoutWindow(x, () => { queueMicrotask(() => say(true)); return w as unknown as Window; }));
        c.send({ type: 'call', id: 'a', now: Date.now() });
        c.popOut();
        await vi.advanceTimersByTimeAsync(600);
        c.send({ type: 'call', id: null, moving: true, now: Date.now() });
        await vi.advanceTimersByTimeAsync(3_900);
        expect(c.get().phase).toBe('open');
        await vi.advanceTimersByTimeAsync(300);
        expect(c.get().phase).toBe('closed');
        expect(w.close).toHaveBeenCalled();
        c.dispose();
    });
    it('is not offered on a host without it', () => {
        const c = createPopoutController(undefined);
        c.send({ type: 'call', id: 'a', now: 0 });
        expect(c.get().available).toBe(false);
    });
});
