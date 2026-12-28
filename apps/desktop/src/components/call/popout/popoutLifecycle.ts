/**
 * When the pop-out window is open, covered or closed (docs/plans/call-popout-2026-12-26.md, "Life of the window"). Pure.
 *
 * The rules, in the member's words:
 *  - it opens because they asked, and only while a call is on;
 *  - closing it, by its own X or "Bring back", brings the picture back to the app and never ends the call;
 *  - leaving, being removed or the call ending closes it at once; only a move to another call keeps it, while the new
 *    one is joined (`moving`), with the new call in it;
 *  - a locked app shows nothing in it, and the window stays where it is until the app is unlocked;
 *  - signing out closes it at once.
 */
export type PopoutPhase = 'closed' | 'opening' | 'open';

export interface PopoutLife {
    phase: PopoutPhase;
    callId: string | null;
    locked: boolean;
    /** A move to another call: the window waits this long for the new one. */
    waitingUntil: number | null;
    /** The last opening did not work out: said once in the main window. */
    failed: boolean;
}

export type PopoutEvent =
    | { type: 'ask' }
    | { type: 'opened' }
    | { type: 'refused' }
    | { type: 'window-gone' }
    | { type: 'bring-back' }
    | { type: 'call'; id: string | null; now: number; moving?: boolean }
    | { type: 'tick'; now: number }
    | { type: 'locked'; on: boolean }
    | { type: 'signed-out' };

/** What the caller has to do to the real window. */
export type PopoutDo = 'open' | 'close' | null;

/** A move to another call takes a second or two; one that hangs must not leave a window about. */
export const NEXT_CALL_MS = 4_000;

export const NO_POPOUT: PopoutLife = { phase: 'closed', callId: null, locked: false, waitingUntil: null, failed: false };

const shut = (s: PopoutLife): [PopoutLife, PopoutDo] => [{ ...s, phase: 'closed', waitingUntil: null }, s.phase === 'closed' ? null : 'close'];

export function popoutStep(s: PopoutLife, e: PopoutEvent): [PopoutLife, PopoutDo] {
    switch (e.type) {
        case 'ask':
            if (s.phase !== 'closed' || !s.callId || s.locked) return [s, null];
            return [{ ...s, phase: 'opening', failed: false }, 'open'];
        case 'opened':
            // It came up after the call ended, the app locked it away or it was called off: not wanted any more.
            return s.phase === 'opening' ? [{ ...s, phase: 'open' }, null] : [s, s.phase === 'closed' ? 'close' : null];
        case 'refused':
            return s.phase === 'opening' ? [{ ...s, phase: 'closed', waitingUntil: null, failed: true }, null] : [s, null];
        case 'window-gone':
            return [{ ...s, phase: 'closed', waitingUntil: null }, null];
        case 'bring-back':
            return shut(s);
        case 'call':
            if (e.id) return [{ ...s, callId: e.id, waitingUntil: null, failed: s.callId === e.id && s.failed }, null];
            if (s.phase === 'closed') return [{ ...s, callId: null, waitingUntil: null, failed: false }, null];
            if (!e.moving) return shut({ ...s, callId: null, failed: false });
            return [{ ...s, callId: null, waitingUntil: s.waitingUntil ?? e.now + NEXT_CALL_MS }, null];
        case 'tick':
            return s.waitingUntil !== null && e.now >= s.waitingUntil && !s.callId ? shut(s) : [s, null];
        case 'locked':
            return [{ ...s, locked: e.on }, null];
        case 'signed-out':
            return shut({ ...NO_POPOUT, phase: s.phase });
    }
}

/** What the window shows. `cover` means the call view is not in that document at all, not merely hidden. */
export type PopoutFace = 'nothing' | 'call' | 'locked' | 'waiting';
export const popoutFace = (s: PopoutLife): PopoutFace =>
    s.phase !== 'open' ? 'nothing' : s.locked ? 'locked' : s.callId ? 'call' : 'waiting';

/** Does the main window step back and say "Video popped out"? */
export const pictureIsOut = (s: PopoutLife): boolean => s.phase === 'open' && !!s.callId;
