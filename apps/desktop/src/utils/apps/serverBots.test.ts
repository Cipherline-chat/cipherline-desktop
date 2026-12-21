// Bot status line + bio (contract 9.5.f): the member list's bot store and the status wording.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const serverApps = vi.fn();
let usable = true;
vi.mock('./appsApi', () => ({ appsApi: { serverApps: (...a: unknown[]) => serverApps(...a) }, AppsApiError: class extends Error {} }));
vi.mock('./appsClient', () => ({ appsSession: () => ({ token: 'jwt', userId: 'u', deviceId: 'd' }), appsUsable: () => usable }));

import { ensureServerBots, invalidateServerBots, parseServerBots, peekServerBots, primeServerBots, SERVER_BOTS_TTL_MS, knownServerBotByApp } from './serverBots';
import { botStatusText } from './botStatus';

const ROW = {
    application_id: 'a1', bot_user_id: 'B1-USER', name: 'Ticketbot', verified: true, quarantined: false,
    description: 'Line one​\n\n\n\nline two', cl_status: { text: 'the queue', type: 3 },
};
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('parseServerBots', () => {
    it('keys bots by lower-cased bot user id and cleans status + bio', () => {
        const m = parseServerBots([ROW]);
        const b = m.get('b1-user')!;
        expect(b.appId).toBe('a1');
        expect(b.status).toEqual({ text: 'the queue', type: 3 });
        expect(b.bio).toBe('Line one\n\nline two'); // zero-width gone, at most one blank line
    });
    it('skips malformed rows and tolerates an old API without status or bio', () => {
        const m = parseServerBots([null, 'x', { application_id: 'a2' }, { application_id: 'a3', bot_user_id: 'b3', name: 'Old' }]);
        expect([...m.keys()]).toEqual(['b3']);
        expect(m.get('b3')!.status).toBeNull();
        expect(m.get('b3')!.bio).toBe('');
        expect(parseServerBots({ not: 'a list' }).size).toBe(0);
    });
    it('caps the bio at 400 characters', () => {
        expect(parseServerBots([{ ...ROW, description: 'x'.repeat(900) }]).get('b1-user')!.bio).toHaveLength(400);
    });
});

describe('store', () => {
    beforeEach(() => { invalidateServerBots(null); serverApps.mockReset(); usable = true; });

    it('reads once, then not again inside the 3 minute window', async () => {
        serverApps.mockResolvedValue([ROW]);
        expect(peekServerBots('s1')).toBeNull();
        expect(ensureServerBots('s1', 1_000)).toBe(true);
        expect(ensureServerBots('s1', 1_000)).toBe(false); // already loading
        await flush();
        expect(peekServerBots('s1')!.get('b1-user')!.name).toBe('Ticketbot');
        expect(ensureServerBots('s1', Date.now() + 60_000)).toBe(false);
        expect(ensureServerBots('s1', Date.now() + SERVER_BOTS_TTL_MS + 5_000)).toBe(true);
        await flush();
        expect(serverApps).toHaveBeenCalledTimes(2);
    });
    it('never reads while bots are off here', () => {
        usable = false;
        expect(ensureServerBots('s1')).toBe(false);
        expect(serverApps).not.toHaveBeenCalled();
    });
    it('keeps the last copy when a re-read fails', async () => {
        primeServerBots('s1', [ROW]);
        serverApps.mockRejectedValue(new Error('down'));
        ensureServerBots('s1', Date.now() + SERVER_BOTS_TTL_MS + 5_000);
        await flush();
        expect(peekServerBots('s1')!.size).toBe(1);
    });
    it('an install change forgets the copy so the list is read again', () => {
        primeServerBots('s1', [ROW]);
        expect(knownServerBotByApp('a1')?.botUserId).toBe('b1-user');
        invalidateServerBots('s1');
        expect(peekServerBots('s1')).toBeNull();
    });
});

describe('botStatusText', () => {
    it('words each kind like Discord, custom text as is', () => {
        expect(botStatusText({ text: 'chess', type: 0 })).toBe('Playing chess');
        expect(botStatusText({ text: 'lo-fi', type: 2 })).toBe('Listening to lo-fi');
        expect(botStatusText({ text: 'the queue', type: 3 })).toBe('Watching the queue');
        expect(botStatusText({ text: 'the finals', type: 5 })).toBe('Competing in the finals');
        expect(botStatusText({ text: 'Type /help', type: 4 })).toBe('Type /help');
    });
});
