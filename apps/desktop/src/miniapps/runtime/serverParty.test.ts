import { describe, expect, it, vi } from 'vitest';
import { parseParties } from './serverParty';
vi.mock('axios', () => ({ default: { get: vi.fn() } }));

describe('parseParties (the game badge on the server rail)', () => {
    it('takes each server with somebody playing, with names and apps', () => {
        const got = parseParties({ poll_ms: 60_000, servers: [{ server_id: 's1', count: 2, apps: ['Table Flip'], people: [{ user_id: 'u', name: 'Maya' }, { user_id: 'v', name: null }] }] });
        expect([...got.servers]).toEqual([['s1', { count: 2, names: ['Maya'], apps: ['Table Flip'] }]]);
        expect(got.pollMs).toBe(60_000);
    });

    it('leaves out anything odd, and keeps the pace inside limits', () => {
        const got = parseParties({ poll_ms: 1, servers: [null, {}, { server_id: 's', count: 0 }, { server_id: 's', count: 1.5 }, { server_id: 7, count: 1 }] });
        expect(got.servers.size).toBe(0);
        expect(got.pollMs).toBe(15_000);
        expect(parseParties(undefined)).toEqual({ servers: new Map(), pollMs: 0 });
    });
});
