/** A bot DM alerts and counts like a member's DM, and its read cursor reaches the server. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
    listDms: vi.fn(async (): Promise<unknown[]> => []),
    publicProfile: vi.fn(async () => ({ name: 'Helper', bot: { id: 'b0000000-0000-4000-8000-000000000000' } })),
    readDm: vi.fn(async () => ({ ok: true })),
}));
vi.mock('./appsApi', () => ({ AppsApiError: class extends Error { code = 'ERROR'; }, appsApi: api }));
vi.mock('./appsClient', () => ({
    appsSession: () => ({ token: 't', userId: 'u', deviceId: 'd' }),
    appsUsable: () => true,
    appsAccess: () => ({ dm: true }),
    botDevices: async () => [],
    bridge: () => ({ certifiedDeviceKeys: async () => ({ keys: {} }) }),
    subscribeApps: () => () => undefined,
    settleAnswered: () => undefined,
}));
vi.mock('../secureLocalStore', () => ({ secureLocalStore: { getItem: () => null, setItem: () => undefined } }));

import { appDmThread, handleAppDmEvent, markAppDmRead, refreshAppDms, resetAppDms, setAppDmArrivalHandler } from './appDms';

const APP = 'a0000000-0000-4000-8000-000000000000';
const DM = 'c0000000-0000-4000-8000-000000000000';
const event = (id: string) => ({ application_id: APP, channel_id: DM, id, direction: 'to_user', sender_device_id: 'e0000000-0000-4000-8000-000000000000', envelope_b64: 'eA==', created_at: '2026-12-28T00:00:00.000Z' });

beforeEach(() => { vi.useFakeTimers(); api.readDm.mockClear(); });
afterEach(() => { setAppDmArrivalHandler(null); resetAppDms(); vi.useRealTimers(); });

describe('bot DM arrival', () => {
    it('asks the alert handler and counts only when it says so', async () => {
        const seen = vi.fn(() => true);
        setAppDmArrivalHandler(seen);
        await handleAppDmEvent(event('10000000-0000-4000-8000-000000000000'), null);
        expect(seen).toHaveBeenCalledTimes(1);
        expect(appDmThread(APP)!.unread).toBe(1);
        setAppDmArrivalHandler(() => false); // muted, or already being read
        await handleAppDmEvent(event('20000000-0000-4000-8000-000000000000'), null);
        expect(appDmThread(APP)!.unread).toBe(1);
    });

    it('takes the unread count the server kept', async () => {
        api.listDms.mockResolvedValueOnce([{ id: DM, application_id: APP, unread_count: 3 }]);
        await refreshAppDms();
        expect(appDmThread(APP)!.unread).toBe(3);
    });

    it('sends the read cursor once for a burst', async () => {
        api.listDms.mockResolvedValueOnce([{ id: DM, application_id: APP, unread_count: 2 }]);
        await refreshAppDms();
        markAppDmRead(APP);
        markAppDmRead(APP);
        await vi.advanceTimersByTimeAsync(1100);
        expect(api.readDm).toHaveBeenCalledTimes(1);
        expect(api.readDm).toHaveBeenCalledWith('t', DM, 'd');
    });
});
