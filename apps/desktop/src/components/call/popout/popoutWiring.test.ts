// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Track } from 'livekit-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const toasts = vi.hoisted(() => [] as { title: string }[]);
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push: (t: { title: string }) => { toasts.push(t); } }) }));

// The dock asks the app's one controller; here it is the test's.
const shared = vi.hoisted(() => ({ c: null as unknown }));
vi.mock('./popoutController', async (original) => {
    const real = await original<typeof import('./popoutController')>();
    return { ...real, callPopout: () => (shared.c as PopoutController | null) ?? real.callPopout() };
});

import { RoomContext } from '@livekit/components-react';
import type { FocusedStream } from '../../../contexts/CallContext';
import { ViewWindowProvider } from '../../../contexts/ViewWindowContext';
import { setScreenLockEngaged } from '../../../utils/screenLockEngaged';
import { createPopoutController, type PopoutController } from './popoutController';
import type { CallPopoutBridge, PopoutHostState, PopoutView, PopoutWindow } from './popoutWindow';
import { PopoutButton } from './PopoutButton';
import { CallPopoutLife } from './CallPopoutLife';
import { ViewGuard } from './ViewGuard';
import { InBothWindows } from './InBothWindows';
import { AloneLeaveDialog } from '../AloneLeaveDialog';
import { AnnotationRequestsDock } from '../AnnotationRequestsDock';
import { annotationStore, trackKey } from '../../../utils/annotationStore';

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

/** A host and a window that do what they are told, and write it down. */
function setup(opens = true, own?: Window) {
    const said: string[] = []; const doc = own?.document ?? document.implementation.createHTMLDocument(); doc.body.innerHTML = '<div id="call-popout-bar-root"></div><div id="call-popout-cover-root"></div>'; let view: PopoutView | null = null; let gen = 0; const ls = new Set<() => void>();
    const bridge = { ticket: async () => 't', state: async () => ({ open: false, alwaysOnTop: false, maximized: false }), control: (w: string) => { said.push(w); }, onState: (_: (s: PopoutHostState) => void) => () => {} } as unknown as CallPopoutBridge;
    const win = {
        open: async () => { said.push('open'); if (opens) { view = { window: own ?? { document: doc } as unknown as Window, generation: ++gen } as PopoutView; for (const l of ls) l(); } return opens; },
        close: () => { said.push('close'); view = null; for (const l of ls) l(); }, current: () => view, subscribe: (l: () => void) => { ls.add(l); return () => { ls.delete(l); }; },
    } as unknown as PopoutWindow;
    return { controller: createPopoutController(bridge, () => win), said, text: () => doc.body.textContent, byMember: () => { view = null; for (const l of ls) l(); } };
}

let root: Root, host: HTMLElement;
beforeEach(() => { toasts.length = 0; host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); setScreenLockEngaged(false); });
const draw = (e: React.ReactElement) => act(async () => { root.render(e); });
const button = () => host.querySelector('button');

const Life: React.FC<{ id: string | null; c: PopoutController }> = ({ id, c }) => React.createElement(CallPopoutLife, { callId: id, controller: c });

describe('the call window follows the call, the lock and signing out', () => {
    it('opens only in a call, is covered while locked, and closes on signing out', async () => {
        const { controller: c, said, text } = setup();
        await draw(React.createElement(Life, { id: null, c }));
        c.popOut(); expect(said).toEqual([]);
        await draw(React.createElement(Life, { id: 'a', c }));
        await act(async () => { c.popOut(); }); await flush();
        expect(c.get()).toMatchObject({ phase: 'open', out: true, face: 'call', callId: 'a' });
        expect(text()).toContain('Connecting'); // nobody draws the call in it yet
        await act(async () => { c.setDrawn(true); }); expect(text()).toBe('');
        await act(async () => { setScreenLockEngaged(true); });
        expect(c.get()).toMatchObject({ face: 'locked', out: true }); expect(text()).toContain('Cipherline is locked');
        await act(async () => { setScreenLockEngaged(false); });
        expect(c.get().face).toBe('call'); expect(text()).toBe('');
        await draw(React.createElement('i'));
        expect(said).toEqual(['open', 'close']);
        expect(c.get()).toMatchObject({ phase: 'closed', out: false, callId: null });
    });
    it('closes as soon as the call is left, without closing the app', async () => {
        const { controller: c, said } = setup();
        await draw(React.createElement(Life, { id: 'a', c }));
        await act(async () => { c.popOut(); }); await flush();
        await draw(React.createElement(Life, { id: null, c }));
        expect(said).toEqual(['open', 'close']);
        expect(c.get()).toMatchObject({ phase: 'closed', out: false, callId: null });
    });
    it('a window that could not open is said once, and the call stays in the app', async () => {
        const { controller: c } = setup(false);
        await draw(React.createElement(Life, { id: 'a', c }));
        await act(async () => { c.popOut(); }); await flush();
        await draw(React.createElement(Life, { id: 'a', c }));
        expect(c.get()).toMatchObject({ phase: 'closed', out: false, failed: true });
        expect(toasts).toHaveLength(1);
    });
});

describe('which video is large in it', () => {
    const elena: FocusedStream = { identity: 'elena', source: Track.Source.Camera }, share: FocusedStream = { identity: 'elena', source: Track.Source.ScreenShare };
    it('is the one it was asked for, also when it is open already, and is forgotten when it closes', async () => {
        const { controller: c, said, byMember } = setup();
        c.send({ type: 'call', id: 'a', now: 0 });
        c.popOut(elena); await flush();
        expect(c.get().asked?.focus).toEqual(elena);
        const first = c.get().asked;
        c.popOut(share);
        expect(c.get().asked).not.toBe(first);
        expect(c.get().asked?.focus).toEqual(share);
        expect(said).toEqual(['open', 'show']);
        byMember();
        expect(c.get()).toMatchObject({ phase: 'closed', asked: null });
    });
    it('without a call nothing is asked for', () => { const { controller: c } = setup(); c.popOut(elena); expect(c.get().asked).toBeNull(); });
});

describe('the button in the call controls', () => {
    it('opens the window, then brings the call back', async () => {
        const { controller: c, said } = setup(); c.send({ type: 'call', id: 'a', now: 0 });
        await draw(React.createElement(PopoutButton, { controller: c }));
        expect(button()?.getAttribute('aria-pressed')).toBe('false');
        await act(async () => { button()!.click(); }); await flush();
        expect(button()?.getAttribute('aria-pressed')).toBe('true');
        expect(button()?.getAttribute('aria-label')).toMatch(/back/i);
        await act(async () => { button()!.click(); });
        expect(said).toEqual(['open', 'close']);
    });
    it('waits for a call, and is not there where no such window exists or inside the window itself', async () => {
        const { controller: c } = setup();
        await draw(React.createElement(PopoutButton, { controller: c }));
        expect(button()?.disabled).toBe(true);
        await draw(React.createElement(PopoutButton, { controller: createPopoutController(undefined) }));
        expect(button()).toBeNull();
        const other = document.createElement('iframe'); document.body.append(other);
        await draw(React.createElement(ViewWindowProvider, { view: other.contentWindow as unknown as Window, children: React.createElement(PopoutButton, { controller: c }) }));
        expect(button()).toBeNull(); other.remove();
    });
});

describe('a question of the call is asked in both windows', () => {
    let frame: HTMLIFrameElement, there: Window;
    beforeEach(() => { frame = document.createElement('iframe'); document.body.append(frame); there = frame.contentWindow!; });
    afterEach(async () => { await draw(React.createElement('i')); frame.remove(); shared.c = null; });
    const asks = (d: Document) => d.querySelectorAll('[role="alertdialog"]').length;
    const press = (d: Document, word: RegExp) => act(async () => { [...d.querySelectorAll('button')].find((b) => word.test(b.textContent ?? ''))!.click(); });

    /** Like SidebarConference: one countdown, one answer. */
    const Alone: React.FC<{ c: PopoutController; said: string[] }> = ({ c, said }) => {
        const [left, setLeft] = React.useState<number | null>(60);
        const answer = (what: string) => () => { said.push(what); setLeft(null); };
        return left === null ? null : React.createElement(InBothWindows, { controller: c, children: React.createElement(AloneLeaveDialog, { minutes: 1440, secondsLeft: left, onStay: answer('stay'), onLeaveNow: answer('leave') }) });
    };
    const open = async () => {
        const s = setup(true, there); s.controller.send({ type: 'call', id: 'a', now: 0 });
        s.controller.popOut(); await flush(); await act(async () => { s.controller.setDrawn(true); });
        return s;
    };

    it.each([['the app', () => document], ['the call window', () => there.document]] as const)('alone in the call: one answer in %s closes it in both', async (_where, doc) => {
        const { controller: c } = await open(); const said: string[] = [];
        await draw(React.createElement(Alone, { c, said }));
        expect([asks(document), asks(there.document)]).toEqual([1, 1]);
        expect(there.document.body.textContent).toContain('60s');
        await press(doc(), /stay in call/i);
        expect(said).toEqual(['stay']);
        expect([asks(document), asks(there.document)]).toEqual([0, 0]);
    });
    it('Escape in the call window is the same answer, given once', async () => {
        const { controller: c } = await open(); const said: string[] = [];
        await draw(React.createElement(Alone, { c, said }));
        await act(async () => { there.document.body.dispatchEvent(new (there as Window & typeof globalThis).KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        expect(said).toEqual(['stay']); expect([asks(document), asks(there.document)]).toEqual([0, 0]);
    });
    it('only in the app while it is locked, before the call is drawn there, and when the window is gone', async () => {
        const { controller: c, byMember } = await open();
        await draw(React.createElement(Alone, { c, said: [] }));
        const both = () => [asks(document), asks(there.document)];
        expect(both()).toEqual([1, 1]);
        await act(async () => { c.send({ type: 'locked', on: true }); }); expect(both()).toEqual([1, 0]);
        await act(async () => { c.send({ type: 'locked', on: false }); }); expect(both()).toEqual([1, 1]);
        await act(async () => { c.setDrawn(false); }); expect(both()).toEqual([1, 0]);
        await act(async () => { c.setDrawn(true); }); expect(both()).toEqual([1, 1]);
        await act(async () => { byMember(); }); expect(both()).toEqual([1, 0]);
    });
    it.each([['the app', /allow/i, () => document], ['the call window', /allow/i, () => there.document]] as const)('a request to draw: allowed in %s, gone in both', async (_where, word, doc) => {
        const { controller: c } = await open(); shared.c = c;
        const kenji = { identity: 'kenji', name: 'Kenji' }, key = trackKey('me', Track.Source.ScreenShare);
        const room = { on() {}, off() {}, localParticipant: { identity: 'me' }, remoteParticipants: new Map([['kenji', kenji]]), getParticipantByIdentity: () => kenji };
        await draw(React.createElement(RoomContext.Provider, { value: room as never }, React.createElement(AnnotationRequestsDock, { me: 'me' })));
        const rows = () => [document, there.document].map((d) => d.querySelectorAll('.annot-req-row').length);
        expect(rows()).toEqual([0, 0]);
        await act(async () => { annotationStore.addRequest(key, 'kenji'); }); expect(rows()).toEqual([1, 1]);
        expect(there.document.body.textContent).toContain('Kenji wants to draw on your screen');
        await press(doc(), word);
        expect(rows()).toEqual([0, 0]); expect(annotationStore.getState().grants[key]).toContain('kenji');
        await act(async () => { annotationStore.reset(); });
    });
    it('the real places use it, and the list of drawing requests is kept once', () => {
        const read = (f: string) => readFileSync(join(__dirname, f), 'utf8');
        expect(read('../../SidebarConference.tsx')).toMatch(/<InBothWindows><AloneLeaveDialog/);
        const dock = read('../AnnotationRequestsDock.tsx');
        expect(dock.match(/setAnnotationKeybindContext\(ctx\)/g)).toHaveLength(1);
        for (const src of [dock, read('../AloneLeaveDialog.tsx')]) expect(src).toContain('view.document.body');
    });
});

describe('a fault in one of the extra views', () => {
    it('takes only that view away and says so to its owner', async () => {
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => {}); const broken = vi.fn();
        const Bad = () => { throw new Error('bad'); };
        await draw(React.createElement('div', null, React.createElement('b', null, 'the call'), React.createElement(ViewGuard, { what: 'x', onBroken: broken, children: React.createElement(Bad) })));
        expect(host.textContent).toBe('the call'); expect(broken).toHaveBeenCalledTimes(1); quiet.mockRestore();
    });
});

describe('the name on the strip', () => {
    it('is the title the card of the running call shows, the channel only as long as no call is known', () => {
        expect(readFileSync(join(__dirname, '../../Dashboard.tsx'), 'utf8')).toContain('activeCallTitle = live ? callTitle(activeHuddleChannel, live.name, live.participants) : call.voiceChannelName;');
        expect(readFileSync(join(__dirname, '../../SidebarConference.tsx'), 'utf8')).toContain("<CallPopout title={activeChatTitle ?? ''}");
    });
});

describe('the app draws no video while the window has it', () => {
    const src = readFileSync(join(__dirname, '../../SidebarConference.tsx'), 'utf8');
    it('every list of tiles, and the large one, is empty then', () => {
        for (const rule of ['const localCam = !videoAway && ', 'const visibleRemoteCamParticipants = videoAway ? [] : ', 'const visibleScreenShareParticipants = videoAway ? [] : ', 'const localShareTile = localScreenShare && !ownShareHidden && !videoAway ?', '<CallViewOverride view={videoAway ? NOTHING_LARGE_HERE : AS_IT_IS}>']) expect(src).toContain(rule);
        // One rule decides where the video is (utils/callPlacement.ts).
        expect(src).toContain("callVideoPlace({ inOwnWindow: useCallPopout().out, fullscreen: !!callCtx?.isFullscreen }) === 'window'");
    });
    it('the three views share one set of tracks: no second room, connection or subscription is made for them', () => {
        for (const f of ['CallPopout.tsx', 'popoutWindow.ts', 'popoutController.ts', '../pip/TalkingVideo.tsx']) expect(readFileSync(join(__dirname, f), 'utf8')).not.toMatch(/new Room\(|LiveKitRoom|setSubscribed|\.connect\(|new Audio\(|livekit_token/);
    });
});
