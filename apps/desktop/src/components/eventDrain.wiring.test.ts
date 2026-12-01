import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { coalesceEnvelopesReadyEvents, coalesceKeyRequestEvents, withoutHandledEvents } from '../utils/channelKeyDistribution';

/**
 * Every `useEffect(() => { ...handle queue...; setXxxEvents(...) }, [xxxEvents])` drain in Dashboard.tsx. React queues a WS event's
 * append (useRealtime `setXxx(prev => [...prev, ev])`) BEFORE the effect's clear is applied, so an unconditional `setXxx([])` erases an
 * event the pass never saw: a key request never served, an envelopes-ready signal never pulled, a member-join hand-off missed, a read
 * marker lost. The fix drains only what the pass handled (`withoutHandledEvents`). Sibling: inboxRotation.wiring.test.ts (rotation queue).
 */
const dashboard = readFileSync(new URL('./Dashboard.tsx', import.meta.url), 'utf8');

/** React applies queued updates to a state IN CALL ORDER; model that. */
const apply = <T,>(state: T, queue: Array<(p: T) => T>): T => queue.reduce((s, u) => u(s), state);

/** [setter, handled-variable the functional drain must close over]. */
const QUEUES: Array<[string, string]> = [
    ['setSelfReadEvents', 'events'],
    ['setChannelReadEvents', 'handledReads'],
    ['setGuestKeyRequestEvents', 'batch'],
    ['setGuestKeyEvents', 'batch'],
    ['setKeyRequestedEvents', 'handledRequests'],
    ['setServerMemberJoinedEvents', 'batch'],
    ['setChannelKeyEnvelopesReadyEvents', 'handledReady'],
];

describe('queue drain race model (generic)', () => {
    it('old unconditional clear loses an event appended before the clear; the functional drain keeps it', () => {
        const A = { id: 'A' }, B = { id: 'B' };
        expect(apply<typeof A[]>([A], [p => [...p, B], () => []])).toEqual([]);
        expect(apply<typeof A[]>([A], [p => [...p, B], p => withoutHandledEvents(p, [A])])).toEqual([B]);
    });
});

describe('per-queue behaviour with real coalescers', () => {
    it('key requests for two servers arriving together: the second server is still served on the next pass', () => {
        const a = { server_id: 'S1', requester_device_id: 'dev-x' }, b = { server_id: 'S2', requester_device_id: 'dev-y' };
        const pass1 = coalesceKeyRequestEvents([a], 'me');
        const left = apply([a], [p => [...p, b], p => withoutHandledEvents(p, [a])]);
        expect(pass1).toEqual(['S1']);
        expect(coalesceKeyRequestEvents(left, 'me')).toEqual(['S2']);
    });
    it('envelopes-ready for two channels arriving together: the second channel is pulled on the next pass', () => {
        const a = { server_id: 'S', channel_id: 'C1' }, b = { server_id: 'S', channel_id: 'C2' };
        const left = apply([a], [p => [...p, b], p => withoutHandledEvents(p, [a])]);
        expect(coalesceEnvelopesReadyEvents(left).channelIds).toEqual(['C2']);
    });
});

describe('Dashboard drains every event queue with the functional form', () => {
    it('no `setXxxEvents([])` clear remains anywhere in Dashboard.tsx', () => {
        expect(dashboard).not.toMatch(/set[A-Za-z]*Events\(\s*\[\s*\]\s*\)/);
    });
    for (const [setter, handled] of QUEUES) {
        it(`${setter} drains with withoutHandledEvents(prev, ${handled})`, () => {
            expect(dashboard).toMatch(new RegExp(`${setter}\\(prev => withoutHandledEvents\\(prev, ${handled}\\)\\)`));
        });
    }
    it('the keyRequested drain still serves from the same snapshot it removes (no re-read of the live queue)', () => {
        expect(dashboard).toMatch(/const handledRequests = keyRequestedEvents;\s+for \(const serverId of coalesceKeyRequestEvents\(handledRequests, deviceId\)\)/);
    });
    it('the envelopes-ready drain coalesces from the same snapshot it removes', () => {
        expect(dashboard).toMatch(/const handledReady = channelKeyEnvelopesReadyEvents;\s+const \{ serverIds, channelIds \} = coalesceEnvelopesReadyEvents\(handledReady\)/);
    });
    it('the queue setters in useRealtime are append-only functional updates (the other half of the race)', () => {
        const rt = readFileSync(new URL('../hooks/useRealtime.ts', import.meta.url), 'utf8');
        for (const s of ['setSelfReadEvents', 'setGuestKeyEvents', 'setGuestKeyRequestEvents', 'setServerMemberJoinedEvents', 'setChannelReadEvents', 'setChannelKeyEnvelopesReadyEvents', 'setKeyRequestedEvents']) {
            expect(rt).toMatch(new RegExp(`${s}\\(prev => \\[\\.\\.\\.prev,`));
        }
    });
});
