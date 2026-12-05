import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseWaiting, visibleWaitingEntry, type WaitingEntry } from './waitingStore';

const SID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const entry: WaitingEntry = { id: '33333333-3333-4333-8333-333333333333', serverId: SID, serverName: 'Game night', since: 1 };

describe('visibleWaitingEntry', () => {
    it('shows the waiting room while the person is not a member', () => {
        expect(visibleWaitingEntry(entry, [OTHER])).toBe(entry);
        expect(visibleWaitingEntry(entry, [])).toBe(entry);
    });
    it('never shows it for a server the person is an active member of, even with a stale pending request', () => {
        expect(visibleWaitingEntry(entry, [OTHER, SID])).toBeNull();
    });
    it('nothing in, nothing out', () => {
        expect(visibleWaitingEntry(null, [SID])).toBeNull();
    });
});

describe('parseWaiting still drops anything decided', () => {
    it('an approved row (closed by the server when they joined another way) is not waiting', () => {
        expect(parseWaiting([{ id: entry.id, server_id: SID, server_name: 'x', status: 'approved', created_at: new Date().toISOString() }])).toEqual([]);
        expect(parseWaiting([{ id: entry.id, server_id: SID, server_name: 'x', status: 'denied', created_at: new Date().toISOString() }])).toEqual([]);
    });
});

describe('Dashboard wiring', () => {
    it('the waiting-room page is gated on membership', () => {
        const src = readFileSync(new URL('../../components/Dashboard.tsx', import.meta.url), 'utf8');
        expect(src).toContain('visibleWaitingEntry(waitingRaw, servers.map(sv => sv.server_id))');
        expect(src).not.toMatch(/const waitingHere = useWaitingFor\(/);
    });
});
