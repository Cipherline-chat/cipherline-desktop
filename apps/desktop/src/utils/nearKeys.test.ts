import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportKeysRecord, installKeysRecord, KEYS_RECORD_ID, NEAR_KEYS_INSTALLED_EVENT } from './nearKeys';

const CH = '622108d3-0000-4000-8000-000000000001';
const KEYS = { [CH]: { '1': { keyHex: 'ab'.repeat(32), rotatesAt: '2026-12-27T00:00:00.000Z' } } };

describe('own-device transfer channel keys', () => {
    let api: Record<string, ReturnType<typeof vi.fn>>;
    beforeEach(() => {
        api = {
            exportAllChannelKeys: vi.fn(async () => KEYS),
            installTransferredChannelKeys: vi.fn(async () => ({ installed: 1, channels: [CH] })),
        };
        (globalThis as unknown as { window: unknown }).window = Object.assign(new EventTarget(), { electronAPI: api });
    });
    afterEach(() => { delete (globalThis as { window?: unknown }).window; });

    it('names the record keys:v1 and sends nothing when there is nothing to send', async () => {
        expect(KEYS_RECORD_ID).toBe('keys:v1');
        expect(await exportKeysRecord('u1')).toEqual({ v: 1, userId: 'u1', channels: KEYS });
        api.exportAllChannelKeys.mockResolvedValueOnce({});
        expect(await exportKeysRecord('u1')).toBeNull();
    });

    it('installs a record for this account, tells the app which channels gained keys', async () => {
        const seen: string[][] = [];
        (window as unknown as EventTarget).addEventListener(NEAR_KEYS_INSTALLED_EVENT, e => seen.push((e as CustomEvent<{ channels: string[] }>).detail.channels));
        expect(await installKeysRecord('u1', { v: 1, userId: 'u1', channels: KEYS })).toBe(1);
        expect(api.installTransferredChannelKeys).toHaveBeenCalledWith(KEYS);
        expect(seen).toEqual([[CH]]);
    });

    it('refuses another account, another version and junk without touching the key store', async () => {
        expect(await installKeysRecord('u1', { v: 1, userId: 'someone-else', channels: KEYS })).toBe(0);
        expect(await installKeysRecord('u1', { v: 2, userId: 'u1', channels: KEYS })).toBe(0);
        expect(await installKeysRecord('u1', null)).toBe(0);
        expect(await installKeysRecord('u1', 'x')).toBe(0);
        expect(api.installTransferredChannelKeys).not.toHaveBeenCalled();
    });

    it('a failing key store never breaks the transfer', async () => {
        api.installTransferredChannelKeys.mockRejectedValueOnce(new Error('disk'));
        expect(await installKeysRecord('u1', { v: 1, userId: 'u1', channels: KEYS })).toBe(0);
    });
});
