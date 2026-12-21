import { describe, expect, it, vi } from 'vitest';
import { BotVoiceHandoff } from './botVoiceHandoff';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const BOT = 'b0700000-0000-4000-8000-0000000000a1';
const APP = '0b0a0000-0000-4000-8000-00000000a001';

function rig(me: string, candidates = [A, B, C]) {
    let t = 0;
    const timers: { at: number; fn: () => void; id: number }[] = [];
    let id = 0;
    const send = vi.fn(async () => undefined);
    const h = new BotVoiceHandoff({
        myUserId: me,
        send,
        expectedCheck: () => 'CHECK',
        stepMs: 4000,
        resendMinMs: 5000,
        now: () => t,
        setTimer: (fn, ms) => { const x = { at: t + ms, fn, id: ++id }; timers.push(x); return x.id; },
        clearTimer: (x) => { const i = timers.findIndex((y) => y.id === x); if (i >= 0) timers.splice(i, 1); },
    });
    h.setCandidates(candidates);
    const advance = (ms: number) => {
        t += ms;
        for (;;) {
            timers.sort((a, b) => a.at - b.at);
            const next = timers[0];
            if (!next || next.at > t) break;
            timers.shift();
            next.fn();
        }
    };
    return { h, send, advance };
}

describe('BotVoiceHandoff', () => {
    it('the first in line sends at once; the second only if no ACK came within one step', () => {
        const first = rig(A);
        const second = rig(B);
        for (const r of [first, second]) { r.h.setEpoch(3); r.h.botPresent(BOT, APP); }
        first.advance(0);
        expect(first.send).toHaveBeenCalledWith(BOT, APP, 3);
        second.advance(3999);
        expect(second.send).not.toHaveBeenCalled();
        second.h.keyAck(BOT, 3, 'CHECK');
        second.advance(10_000);
        expect(second.send).not.toHaveBeenCalled();
    });

    it('with no ACK, the second sends after one step', () => {
        const r = rig(B);
        r.h.setEpoch(3);
        r.h.botPresent(BOT, APP);
        r.advance(4000);
        expect(r.send).toHaveBeenCalledTimes(1);
    });

    it('a member who may not hand off never sends', () => {
        const r = rig(C, [A, B]);
        r.h.setEpoch(1);
        r.h.botPresent(BOT, APP);
        r.advance(60_000);
        expect(r.send).not.toHaveBeenCalled();
    });

    it('an epoch change sends the new key once; an ACK with the wrong check does not count', () => {
        const onMismatch = vi.fn();
        const r = rig(A);
        (r.h as unknown as { d: { onMismatch: unknown } }).d.onMismatch = onMismatch;
        r.h.setEpoch(3);
        r.h.botPresent(BOT, APP);
        r.advance(0);
        r.h.keyAck(BOT, 3, 'WRONG');
        expect(onMismatch).toHaveBeenCalledWith(BOT, 3);
        r.h.keyAck(BOT, 3, 'CHECK');
        r.advance(6000);
        r.h.setEpoch(4);
        r.advance(0);
        expect(r.send.mock.calls.map((c: unknown[]) => c[2])).toEqual([3, 4]);
    });

    it('an ACK for a key we did not derive makes us send ours (a modified app handed the bot a wrong key), until a matching ACK', () => {
        const r = rig(A);
        r.h.setEpoch(3);
        r.h.botPresent(BOT, APP);
        r.advance(0);
        expect(r.send).toHaveBeenCalledTimes(1);
        r.h.keyAck(BOT, 3, 'WRONG');
        r.advance(5000);
        expect(r.send).toHaveBeenCalledTimes(2);
        r.h.keyAck(BOT, 3, 'CHECK');
        r.advance(20_000);
        expect(r.send).toHaveBeenCalledTimes(2);
    });

    it('a key request re-sends, rate limited per bot; a request for a future epoch waits', () => {
        const r = rig(A);
        r.h.setEpoch(3);
        r.h.botPresent(BOT, APP);
        r.advance(0);
        r.h.keyRequest(BOT, APP, 3);
        r.advance(0);
        expect(r.send).toHaveBeenCalledTimes(1); // inside resendMin
        r.advance(5000);
        expect(r.send).toHaveBeenCalledTimes(2);
        r.h.keyRequest(BOT, APP, 9);
        r.advance(20_000);
        expect(r.send).toHaveBeenCalledTimes(2);
    });

    it('a bot that left is forgotten; dispose stops everything', () => {
        const r = rig(B);
        r.h.setEpoch(2);
        r.h.botPresent(BOT, APP);
        r.h.botGone(BOT);
        r.advance(10_000);
        expect(r.send).not.toHaveBeenCalled();
        r.h.botPresent(BOT, APP);
        r.h.dispose();
        r.advance(10_000);
        expect(r.send).not.toHaveBeenCalled();
    });

    it('a failed send lets a later request try again', async () => {
        const r = rig(A);
        r.send.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'FORBIDDEN' }));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        r.h.setEpoch(1);
        r.h.botPresent(BOT, APP);
        r.advance(0);
        await Promise.resolve();
        r.h.keyRequest(BOT, APP, null);
        r.advance(5000);
        expect(r.send).toHaveBeenCalledTimes(2);
        warn.mockRestore();
    });
});
