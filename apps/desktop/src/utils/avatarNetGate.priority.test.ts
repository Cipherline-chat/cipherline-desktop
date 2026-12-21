import { describe, it, expect } from 'vitest';
import { acquireAvatarNet, __resetAvatarNetGate, NET_GATE_BURST, NET_GATE_VISIBLE_RESERVE } from './avatarNetGate';

describe('avatar net gate priority', () => {
    it('a warm never spends the last tokens, so a visible avatar still gets one at once', async () => {
        let t = 0;
        __resetAvatarNetGate({ now: () => t, sleep: async ms => { t += ms; } });
        // Warms drain only down to the reserve: the clock must advance (they wait) before each extra one.
        const before = t;
        for (let i = 0; i < NET_GATE_BURST - NET_GATE_VISIBLE_RESERVE; i++) await acquireAvatarNet('warm');
        expect(t).toBe(before);
        await acquireAvatarNet('warm'); // the next warm has to wait for a refill
        expect(t).toBeGreaterThan(before);
        // Visible loads still take from the reserve immediately.
        const mark = t;
        await acquireAvatarNet('visible');
        expect(t).toBe(mark);
        __resetAvatarNetGate();
    });
});
