// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { loadServerApps, loadServerAppsCatalog, miniappsApi, MiniappsApiError } from './api';
import { errText, withdrawnText } from './ui/appErrText';
import { miniappsStore } from './store';

const manifest = (name: string, capabilities: string[], actions: unknown[] = []) => ({ name, description: '', platforms: ['desktop'], capabilities, actions });
const release = (id: string, m: unknown) => ({ release_id: id, app_id: 'a', version: '0.1.3', bundle_hash: '', manifest: m });
const row = (over: object = {}) => ({ install_id: 'i', channel_id: 'c', app_id: 'a', name: 'Pocket', release_id: 'old', pending_release_id: 'new', capabilities: ['storage'], settings: {}, storage_cap_bytes: null, stored_bytes: 0, created_at: '', ...over });

function fake(installs: unknown[], releaseError = 410) {
    vi.spyOn(miniappsApi, 'catalog').mockResolvedValue({ apps: [{ app_id: 'a', release_id: 'new' }] } as never);
    vi.spyOn(miniappsApi, 'installs').mockResolvedValue({ installs } as never);
    vi.spyOn(miniappsApi, 'grants').mockResolvedValue({ grants: {} } as never);
    vi.spyOn(miniappsApi, 'release').mockImplementation(async (_t, id) => {
        if (id === 'old') throw new MiniappsApiError('MINIAPP_DISABLED', releaseError, null);
        return release(id, manifest('Pocket', ['storage', 'identity'], [{ id: 'x', risky: true }])) as never;
    });
}

afterEach(() => vi.restoreAllMocks());

describe('a version the maker took back', () => {
    it('does not stop the page, and the waiting version still lists what it adds', async () => {
        fake([row()]);
        const { catalog, installs } = await loadServerApps('t', 's');
        expect(catalog).toHaveLength(1);
        expect(installs[0]).toMatchObject({ withdrawn: true, version: '' });
        expect(installs[0].pending).toMatchObject({ added_capabilities: ['identity'], added_risky_actions: ['x'] });
    });

    it('still shows the app by name with nothing newer to read', async () => {
        fake([row({ app_id: 'gone', pending_release_id: null })]);
        const { installs } = await loadServerApps('t', 's');
        expect(installs[0].manifest.name).toBe('Pocket');
        expect(installs[0].pending).toBeNull();
    });

    it('leaves a catalog entry out instead of failing Discover', async () => {
        fake([]);
        vi.mocked(miniappsApi.catalog).mockResolvedValue({ apps: [{ app_id: 'a', release_id: 'old' }] } as never);
        expect(await loadServerAppsCatalog('t')).toEqual([]);
    });

    it('other errors still fail, so Try again works', async () => {
        fake([row()], 500);
        await expect(loadServerApps('t', 's')).rejects.toBeInstanceOf(MiniappsApiError);
    });

    it('says the maker took it back, not that Cipherline turned the app off', () => {
        const words = 'The maker took this version back. A server admin can approve the new one.';
        expect(errText(new MiniappsApiError('MINIAPP_DISABLED', 410, null, 'version_withdrawn'))).toBe(words);
        expect(withdrawnText()).toBe(words);
        expect(errText(new MiniappsApiError('MINIAPP_DISABLED', 410))).toBe('Cipherline turned this app off.');
    });

    it('closes an open app with the right reason', () => {
        const stopped = (releaseId: string | null) => {
            miniappsStore.open({ installId: 'i1', channelId: 'c', serverId: 's', appId: 'a1', releaseId: 'r1', sessionId: 'i1', layout: 'center', name: 'A' } as never);
            miniappsStore.disableApp('a1', releaseId);
            const why = miniappsStore.get().views.i1?.stopped;
            miniappsStore.dropView('i1');
            return why;
        };
        expect(stopped('r1')).toBe('withdrawn');
        expect(stopped(null)).toBe('disabled');
    });
});
