import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withoutHandledEvents } from '../utils/channelKeyDistribution';

const dashboard = readFileSync(new URL('./Dashboard.tsx', import.meta.url), 'utf8');
const between = (from: string, to: string): string => { const a = dashboard.indexOf(from); expect(a).toBeGreaterThan(-1); const b = dashboard.indexOf(to, a); expect(b).toBeGreaterThan(a); return dashboard.slice(a, b); };

type Ev = { channel_id: string };
const A: Ev = { channel_id: 'mod-log' };
const B: Ev = { channel_id: 'mod-inbox' };
/** React applies queued updates to a state IN CALL ORDER; model that. */
const apply = <T,>(state: T, queue: Array<(p: T) => T>): T => queue.reduce((s, u) => u(s), state);

describe('rotation signal queue drain: a signal that lands between the render and the effect is not lost', () => {
    it('models the race: the old unconditional clear erases the second channel\'s signal', () => {
        // State [A]; the effect saw [A]. B (the hidden mod inbox) is appended BEFORE the effect's clear is applied.
        const old = apply<Ev[]>([A], [p => [...p, B], () => []]);
        expect(old).toEqual([]); // B lost: the inbox key never rotated
    });
    it('withoutHandledEvents keeps B for the next pass and drops only A', () => {
        const fixed = apply<Ev[]>([A], [p => [...p, B], p => withoutHandledEvents(p, [A])]);
        expect(fixed).toEqual([B]);
    });
    it('is by identity, keeps order, and is a no-op copy for an empty handled set', () => {
        const A2 = { ...A };
        expect(withoutHandledEvents([A, A2, B], [A])).toEqual([A2, B]);
        const q = [A, B];
        const out = withoutHandledEvents(q, []);
        expect(out).toEqual(q);
        expect(out).not.toBe(q);
    });
    it('Dashboard drains the rotation queue with the functional form, never setChannelKeyRotationEvents([])', () => {
        expect(dashboard).not.toMatch(/setChannelKeyRotationEvents\(\s*\[\s*\]\s*\)/);
        const drain = between('Drain the rotation queue', '[channelKeyRotationEvents]);');
        expect(drain).toMatch(/const handled = channelKeyRotationEvents/);
        expect(drain).toMatch(/setChannelKeyRotationEvents\(prev => withoutHandledEvents\(prev, handled\)\)/);
    });
});

describe('Dashboard: a rotated mod-inbox epoch gets its drop-box key published', () => {
    const rotate = between('const rotateCallsChannelKey = useCallback', 'Jitter-schedule at most one rotation per channel');
    it('publishes after the new epoch is distributed, only for the mod_inbox kind', () => {
        const dist = rotate.indexOf('await distributeChannelKeys(serverId, channelId, [epoch]');
        const pub = rotate.indexOf('publishInboxEpochKeyWithRetry(realKeyIo(serverId, token), channelId, epoch)');
        expect(dist).toBeGreaterThan(-1);
        expect(pub).toBeGreaterThan(dist);
        expect(rotate.slice(rotate.lastIndexOf('if (isModInboxKind)', pub), pub)).toContain('isModInboxKind');
        expect(rotate).toContain("const isModInboxKind = (kind as string | undefined) === 'mod_inbox'");
    });
    it('a holder that stood down also publishes once it holds the rotator\'s epoch (rotator crashed before publishing)', () => {
        expect(rotate).toMatch(/held >= serverLatest\) \{[\s\S]*?isModInboxKind[\s\S]*?publishInboxEpochKeyWithRetry\(realKeyIo\(serverId, token\), channelId, held\)/);
    });
});
