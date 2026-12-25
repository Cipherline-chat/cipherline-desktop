/**
 * Source scan: the parts of "who may START a call" that have no mount harness (the move submenu, Dashboard). What the rows
 * of the channel list do is rendered in calls/callRows.render.test.ts; the rule itself is utils/startCallsGate.test.ts.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readEn } from '../../test-support/enSource';

const here = dirname(fileURLToPath(import.meta.url));
const src = readEn(join(here, 'ServerContextPanel.tsx'));
const dashboard = readEn(join(here, '..', 'Dashboard.tsx'));

const between = (text: string, from: string, to: string) => {
    const a = text.indexOf(from);
    const b = text.indexOf(to, a + 1);
    return { a, b, block: a >= 0 && b > a ? text.slice(a, b) : '' };
};

describe('who may start a call: one rule for the row, the "+", the menu and a drop', () => {
    it('canStartCalls reads the live channel row (can_start_call), not a stale copy', () => {
        expect(src).toMatch(/const canStartCalls = useCallback\(\s*\(channelId: string\): boolean => canStartCallsIn\(allChannels\.find\(c => c\.channel_id === channelId\)\)/);
    });

    it('the "Move to ▸ New call in …" submenu entries need canStartCalls; existing-call entries do not', () => {
        // The destination rule lives in utils/callMoveDestinations.ts (behaviour covered by its own test); the menu must
        // hand it BOTH viewer gates.
        expect(src).toMatch(/listMoveDestinations\(\{[\s\S]{0,400}?canConnect,\s*canStartCalls,/);
        const dests = readEn(join(here, '..', '..', 'utils', 'callMoveDestinations.ts'));
        expect(dests).toContain('if (!input.canConnect(h.channel_id) || !input.canStartCalls(h.channel_id)) continue;');
        // The existing-call loop: CONNECT only.
        expect(dests).toMatch(/if \(!input\.canConnect\(c\.huddle_id\)\) continue;/);
    });
});

describe('Dashboard.handleSpawnHuddleCall — refuses locally BEFORE tearing down the current call', () => {
    const fn = between(dashboard, 'const handleSpawnHuddleCall = useCallback(', '/** Join an *existing* call under a Huddle');

    it('meta: found the handler', () => {
        expect(fn.a).toBeGreaterThan(0);
        expect(fn.b).toBeGreaterThan(fn.a);
    });

    it('checks canStartCallsIn(huddle) ahead of doSpawn (which leaves the old voice channel / call first)', () => {
        const check = fn.block.indexOf('if (!canStartCallsIn(huddle)) {');
        const spawn = fn.block.indexOf('const doSpawn = async () => {');
        const leave = fn.block.indexOf('leave_voice');
        expect(check).toBeGreaterThan(0);
        expect(check).toBeLessThan(spawn);
        expect(spawn).toBeLessThan(leave);
    });
});
