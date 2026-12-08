import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { declineEndsAt, parseWaiting, REASK_WAIT_MS, visibleWaitingEntry, waitingStore, type WaitingEntry } from './waitingStore';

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

describe('parseWaiting drops approved and withdrawn requests, and keeps a turned-down one as turned down', () => {
    it('an approved row (closed by the server when they joined another way) is not waiting', () => {
        expect(parseWaiting([{ id: entry.id, server_id: SID, server_name: 'x', status: 'approved', created_at: new Date().toISOString() }])).toEqual([]);
        expect(parseWaiting([{ id: entry.id, server_id: SID, server_name: 'x', status: 'cancelled', created_at: new Date().toISOString() }])).toEqual([]);
    });
    it('a denied row is kept, marked denied (audit 2026-12-07: it used to vanish with the toast)', () => {
        expect(parseWaiting([{ id: entry.id, server_id: SID, server_name: 'x', status: 'denied', created_at: new Date().toISOString() }])).toEqual([
            expect.objectContaining({ id: entry.id, status: 'denied' }),
        ]);
    });
});

describe('Dashboard wiring', () => {
    it('the waiting-room page is gated on membership', () => {
        const src = readFileSync(new URL('../../components/Dashboard.tsx', import.meta.url), 'utf8');
        expect(src).toContain('visibleWaitingEntry(waitingRaw, servers.map(sv => sv.server_id))');
        expect(src).not.toMatch(/const waitingHere = useWaitingFor\(/);
    });
});

describe('a turned-down request ends when the API takes a new ask (24 h after the decision)', () => {
    const T = 1_800_000_000_000;
    const denied: WaitingEntry = { ...entry, status: 'denied', decidedAt: T };
    const pending: WaitingEntry = { ...entry, id: '44444444-4444-4444-8444-444444444444', serverId: OTHER };
    it('declineEndsAt is the decision + 24 h, and null for a pending request or one with no decision time', () => {
        expect(REASK_WAIT_MS).toBe(24 * 3_600_000);
        expect(declineEndsAt(denied)).toBe(T + REASK_WAIT_MS);
        expect(declineEndsAt(pending)).toBeNull();
        expect(declineEndsAt({ ...denied, decidedAt: null })).toBeNull();
    });
    it('dropEndedDenials keeps it until that moment, then drops only it', () => {
        waitingStore.set([denied, pending]);
        waitingStore.dropEndedDenials(T + REASK_WAIT_MS - 1);
        expect(waitingStore.get().map(e => e.id)).toEqual([denied.id, pending.id]);
        waitingStore.dropEndedDenials(T + REASK_WAIT_MS);
        expect(waitingStore.get().map(e => e.id)).toEqual([pending.id]);
        waitingStore.reset();
    });
    it('SafetyHost runs it on a timer, so an app left open offers Join again', () => {
        const src = readFileSync(new URL('../../components/server/SafetyHost.tsx', import.meta.url), 'utf8');
        expect(src).toMatch(/setTimeout\(\(\) => waitingStore\.dropEndedDenials\(\)/);
    });
});

