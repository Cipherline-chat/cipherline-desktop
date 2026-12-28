/**
 * One pop-out for the app: joins the rules (popoutLifecycle.ts) to the real window (popoutWindow.ts). The buttons, the
 * window's own content and the main window's "Video popped out" all read the same snapshot from here.
 */
import { useSyncExternalStore } from 'react';
import { NO_POPOUT, pictureIsOut, popoutFace, popoutStep, type PopoutEvent, type PopoutFace, type PopoutLife } from './popoutLifecycle';
import { setSpeakingShownElsewhere } from '../../../utils/speakingAnalyser';
import type { FocusedStream } from '../../../contexts/CallContext';
import { createPopoutWindow, type CallPopoutBridge, type PopoutHostState, type PopoutView, type PopoutWindow } from './popoutWindow';

export interface PopoutSnapshot {
    /** This host can open such a window at all. */
    available: boolean;
    phase: PopoutLife['phase'];
    callId: string | null;
    face: PopoutFace;
    /** The main window shows people and controls only. */
    out: boolean;
    failed: boolean;
    view: PopoutView | null;
    host: PopoutHostState;
    /** The video the member asked to see large in it. A new object per request, so asking twice works twice. */
    asked: { focus: FocusedStream } | null;
    /** The call draws itself in it right now. If not, the app says why (CallPopoutLife). */
    drawn: boolean;
}

const HOST_OFF: PopoutHostState = { open: false, alwaysOnTop: false, maximized: false };

export interface PopoutController {
    get(): PopoutSnapshot;
    subscribe(l: () => void): () => void;
    send(e: PopoutEvent): void;
    /** Opens it, or brings an open one to the front; with one video large in it when asked from that video's menu. */
    popOut(focus?: FocusedStream): void;
    bringBack(): void;
    setAlwaysOnTop(on: boolean): void;
    showApp(): void;
    /** From the call's own view: it is on screen there, or it went away. */
    setDrawn(on: boolean): void;
    dispose(): void;
}

export function createPopoutController(bridge: CallPopoutBridge | undefined, make: (b: CallPopoutBridge) => PopoutWindow = createPopoutWindow): PopoutController {
    let life = NO_POPOUT;
    let host = HOST_OFF;
    let asked: PopoutSnapshot['asked'] = null;
    let drawn = false;
    const win = bridge ? make(bridge) : null;
    const listeners = new Set<() => void>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const build = (): PopoutSnapshot => ({
        available: !!bridge, phase: life.phase, callId: life.callId, face: popoutFace(life), out: pictureIsOut(life), failed: life.failed, view: win?.current() ?? null, host, asked, drawn,
    });
    let snap = build();
    const say = () => { snap = build(); setSpeakingShownElsewhere(snap.phase === 'open'); for (const l of [...listeners]) l(); };

    const send = (e: PopoutEvent) => {
        const [next, act] = popoutStep(life, e);
        life = next;
        if (life.phase === 'closed') asked = null;
        if (timer) { clearTimeout(timer); timer = null; }
        if (life.waitingUntil !== null) timer = setTimeout(() => send({ type: 'tick', now: Date.now() }), Math.max(0, life.waitingUntil - Date.now()) + 5);
        if (act === 'open' && win) void win.open().then((ok) => send({ type: ok ? 'opened' : 'refused' }), () => send({ type: 'refused' }));
        if (act === 'close') win?.close();
        say();
    };

    const offWin = win?.subscribe(() => { if (!win.current() && life.phase === 'open') send({ type: 'window-gone' }); else say(); });
    const offHost = bridge?.onState((s) => { host = s; say(); });
    void bridge?.state().then((s) => { host = s; say(); }).catch(() => { /* the first event brings it */ });

    return {
        get: () => snap,
        subscribe(l) { listeners.add(l); return () => { listeners.delete(l); }; },
        send,
        popOut(focus) {
            const was = life.phase;
            if (was === 'open') bridge?.control('show'); else send({ type: 'ask' });
            if (focus && life.phase !== 'closed') { asked = { focus }; say(); }
        },
        bringBack: () => send({ type: 'bring-back' }),
        setAlwaysOnTop(on) { bridge?.control('always-on-top', on); },
        showApp() { bridge?.control('show-app'); },
        setDrawn(on) { if (drawn !== on) { drawn = on; say(); } },
        dispose() { offWin?.(); offHost?.(); if (timer) clearTimeout(timer); win?.close(); listeners.clear(); },
    };
}

let one: PopoutController | null = null;
/** The app's single controller, made on first use. */
export function callPopout(): PopoutController {
    // The bridge is older than this window on a computer that has not updated its app yet.
    one ??= createPopoutController(typeof window === 'undefined' ? undefined : window.electronAPI?.callPopout);
    return one;
}

export const useCallPopout = (c: PopoutController = callPopout()): PopoutSnapshot => useSyncExternalStore(c.subscribe, c.get, c.get);
