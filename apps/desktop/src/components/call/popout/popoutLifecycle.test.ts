import { describe, expect, it } from 'vitest';
import { NEXT_CALL_MS, NO_POPOUT, pictureIsOut, popoutFace, popoutStep, type PopoutDo, type PopoutEvent, type PopoutLife } from './popoutLifecycle';

const run = (events: PopoutEvent[], from: PopoutLife = NO_POPOUT) => {
    let s = from; const acts: PopoutDo[] = [];
    for (const e of events) { const [n, a] = popoutStep(s, e); s = n; if (a) acts.push(a); }
    return { s, acts };
};
const OPEN: PopoutEvent[] = [{ type: 'call', id: 'a', now: 0 }, { type: 'ask' }, { type: 'opened' }];

describe('call pop-out: life of the window', () => {
    it('opens only while a call is on', () => {
        expect(run([{ type: 'ask' }]).acts).toEqual([]);
        const { s, acts } = run(OPEN);
        expect(acts).toEqual(['open']);
        expect([s.phase, popoutFace(s), pictureIsOut(s)]).toEqual(['open', 'call', true]);
    });
    it('a second ask while it opens or is open does not open another', () => {
        expect(run([OPEN[0], { type: 'ask' }, { type: 'ask' }, { type: 'opened' }, { type: 'ask' }]).acts).toEqual(['open']);
    });
    it('the member closing it only brings the picture back', () => {
        const { s, acts } = run([...OPEN, { type: 'window-gone' }]);
        expect(acts).toEqual(['open']);
        expect([s.phase, s.callId]).toEqual(['closed', 'a']);
        expect(run([...OPEN, { type: 'bring-back' }]).acts).toEqual(['open', 'close']);
    });
    it('leaving, being removed or an ended call closes it at once', () => {
        const ended = run([...OPEN, { type: 'call', id: null, now: 100 }]);
        expect(ended.acts).toEqual(['open', 'close']);
        expect(ended.s).toMatchObject({ phase: 'closed', callId: null, waitingUntil: null });
        // Also while the app is locked, and while the window is still coming up.
        expect(run([...OPEN, { type: 'locked', on: true }, { type: 'call', id: null, now: 0 }]).s.phase).toBe('closed');
        expect(run([{ type: 'call', id: 'a', now: 0 }, { type: 'ask' }, { type: 'call', id: null, now: 1 }, { type: 'opened' }]).acts).toEqual(['open', 'close', 'close']);
    });
    it('a move that never arrives closes it after a short wait, counted from the start of the move', () => {
        const moving = run([...OPEN, { type: 'call', id: null, moving: true, now: 100 }, { type: 'call', id: null, moving: true, now: 3_000 }]);
        expect([popoutFace(moving.s), pictureIsOut(moving.s), moving.s.waitingUntil]).toEqual(['waiting', false, 100 + NEXT_CALL_MS]);
        expect(run([{ type: 'tick', now: 100 + NEXT_CALL_MS - 1 }], moving.s).acts).toEqual([]);
        expect(run([{ type: 'tick', now: 100 + NEXT_CALL_MS }], moving.s)).toMatchObject({ acts: ['close'], s: { phase: 'closed' } });
        // The join is given up (failed, or cancelled): no waiting then.
        expect(run([{ type: 'call', id: null, now: 3_500 }], moving.s).acts).toEqual(['close']);
    });
    it('moving to another call keeps the window', () => {
        const { s, acts } = run([...OPEN, { type: 'call', id: null, moving: true, now: 0 }, { type: 'call', id: 'b', now: 1_500 }, { type: 'tick', now: 60_000 }]);
        expect(acts).toEqual(['open']);
        expect([s.phase, s.callId, popoutFace(s)]).toEqual(['open', 'b', 'call']);
    });
    it('a locked app shows nothing of the call in it, keeps it, and cannot open one', () => {
        const { s, acts } = run([...OPEN, { type: 'locked', on: true }]);
        expect([popoutFace(s), acts]).toEqual(['locked', ['open']]);
        expect(popoutFace(run([{ type: 'locked', on: false }], s).s)).toBe('call');
        expect(run([OPEN[0], { type: 'locked', on: true }, { type: 'ask' }]).acts).toEqual([]);
    });
    it('locked wins over an ended call', () => {
        expect(popoutFace(run([...OPEN, { type: 'locked', on: true }, { type: 'call', id: null, moving: true, now: 0 }]).s)).toBe('locked');
    });
    it('signing out closes it at once and forgets the call', () => {
        const { s, acts } = run([...OPEN, { type: 'locked', on: true }, { type: 'signed-out' }]);
        expect(acts).toEqual(['open', 'close']);
        expect(s).toEqual(NO_POPOUT);
    });
    it('a window that comes up after it was called off is closed again', () => {
        expect(run([OPEN[0], { type: 'ask' }, { type: 'signed-out' }, { type: 'opened' }]).acts).toEqual(['open', 'close', 'close']);
    });
    it('a refusal is said once and does not stay for the next call', () => {
        const { s } = run([OPEN[0], { type: 'ask' }, { type: 'refused' }]);
        expect([s.phase, s.failed]).toEqual(['closed', true]);
        expect(run([{ type: 'call', id: 'a', now: 1 }], s).s.failed).toBe(true);
        expect(run([{ type: 'call', id: 'b', now: 1 }], s).s.failed).toBe(false);
        expect(run([{ type: 'ask' }], s).s.failed).toBe(false);
    });
    it('late events of a closed window do nothing', () => {
        for (const e of [{ type: 'refused' }, { type: 'bring-back' }, { type: 'window-gone' }, { type: 'tick', now: 9e9 }] as PopoutEvent[]) {
            expect(run([e]).acts).toEqual([]);
        }
    });
});
