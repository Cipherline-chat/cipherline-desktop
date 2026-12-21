import { beforeEach, describe, expect, it, vi } from 'vitest';

const { probe, catalog } = vi.hoisted(() => ({ probe: vi.fn(), catalog: vi.fn() }));
vi.mock('../api', async () => {
    class MiniappsApiError extends Error {
        readonly code: string; readonly status: number | null;
        constructor(code: string, status: number | null) { super(code); this.code = code; this.status = status; }
    }
    return { MiniappsApiError, miniappsApi: { probe, catalog } };
});

import { ensureMiniappsUsable, peekMiniappsUsable, refreshMiniappsUsable, resetMiniappsUsable, usableFromProbe } from '../usable';
import { MiniappsApiError } from '../api';

beforeEach(() => { resetMiniappsUsable(); probe.mockReset(); catalog.mockReset(); });

describe('miniapps usable (independent of the bot platform)', () => {
    it('maps the probe answer; can_install defaults to yes when enabled', () => {
        expect(usableFromProbe({ enabled: true })).toEqual({ enabled: true, canInstall: true });
        expect(usableFromProbe({ enabled: true, can_install: false })).toEqual({ enabled: true, canInstall: false });
        expect(usableFromProbe({ enabled: false, can_install: true })).toEqual({ enabled: false, canInstall: false });
        expect(usableFromProbe(null)).toEqual({ enabled: false, canInstall: false });
    });

    it('asks /miniapps/me once per token and caches the answer', async () => {
        probe.mockResolvedValue({ enabled: true, can_install: true });
        await ensureMiniappsUsable('t1'); await ensureMiniappsUsable('t1');
        expect(probe).toHaveBeenCalledTimes(1);
        expect(peekMiniappsUsable()).toEqual({ enabled: true, canInstall: true });
        probe.mockResolvedValue({ enabled: false });
        await ensureMiniappsUsable('t2');
        expect(peekMiniappsUsable()).toEqual({ enabled: false, canInstall: false });
    });

    it('never calls the bot platform route', async () => {
        probe.mockResolvedValue({ enabled: true });
        await ensureMiniappsUsable('t1');
        expect(catalog).not.toHaveBeenCalled();
    });

    it('an API without the probe (404) is asked for the catalog: an answer means on, 404 means off', async () => {
        probe.mockRejectedValue(new MiniappsApiError('MINIAPPS_NOT_AVAILABLE', 404));
        catalog.mockResolvedValueOnce({ apps: [] });
        await ensureMiniappsUsable('t1');
        expect(peekMiniappsUsable()).toEqual({ enabled: true, canInstall: true });
        resetMiniappsUsable();
        catalog.mockRejectedValueOnce(new MiniappsApiError('MINIAPPS_NOT_AVAILABLE', 404));
        await ensureMiniappsUsable('t1');
        expect(peekMiniappsUsable()).toEqual({ enabled: false, canInstall: false });
    });

    it('a network failure is not cached, so the next mount asks again', async () => {
        probe.mockRejectedValueOnce(new MiniappsApiError('OFFLINE', null));
        await ensureMiniappsUsable('t1');
        expect(peekMiniappsUsable()).toBeNull();
        probe.mockResolvedValueOnce({ enabled: true });
        await ensureMiniappsUsable('t1');
        expect(peekMiniappsUsable()).toEqual({ enabled: true, canInstall: true });
    });
});

describe('refreshMiniappsUsable (the admin apps switch moved)', () => {
    it('flips the cached answer without clearing it first, and keeps the old one when the ask fails', async () => {
        probe.mockResolvedValue({ enabled: false });
        await ensureMiniappsUsable('t1');
        expect(peekMiniappsUsable()?.enabled).toBe(false);
        probe.mockResolvedValue({ enabled: true, can_install: true });
        await refreshMiniappsUsable('t1');
        expect(peekMiniappsUsable()).toEqual({ enabled: true, canInstall: true });
        probe.mockRejectedValue(new Error('offline'));
        await refreshMiniappsUsable('t1');
        expect(peekMiniappsUsable()?.enabled).toBe(true);
        probe.mockRejectedValue(new MiniappsApiError('MINIAPPS_NOT_AVAILABLE', 404));
        catalog.mockRejectedValue(new MiniappsApiError('MINIAPPS_NOT_AVAILABLE', 404));
        await refreshMiniappsUsable('t1');
        expect(peekMiniappsUsable()?.enabled).toBe(false);
    });
});
