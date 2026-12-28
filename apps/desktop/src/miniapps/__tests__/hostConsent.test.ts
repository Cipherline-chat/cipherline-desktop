import { beforeEach, describe, expect, it, vi } from 'vitest';
import { miniappsStore } from '../store';
import { downloadAllowed, downloadArgs, downloadHost } from '../ui/hostConsentRules';
import { allowDownload } from '../ui/hostConsent';
import { warmApp } from '../runtime/warm';
import { setMiniappsHostForTests, type MiniappsPlatformHost } from '../host';
import { loadInstall, type InstallData } from '../runtime/installData';

vi.mock('../runtime/installData', () => ({ loadInstall: vi.fn() }));

const data = (host_url: string | null | undefined) => ({
    me: { release_id: 'r', app_id: 'dev.app', trust: null },
    release: { release_id: 'r', host_url, manifest: { name: 'App', platforms: ['desktop'] } },
}) as unknown as InstallData;

beforeEach(() => { miniappsStore.reset(); });

describe('the download question', () => {
    it('a release Cipherline serves needs none', async () => {
        for (const d of [data(undefined), data(null)]) {
            expect(downloadHost(d.release)).toBeNull();
            expect(downloadAllowed('i', d.release)).toBe(true);
            expect(downloadArgs('i', d)).toEqual({ install_id: 'i' });
            await expect(allowDownload('i', d, new AbortController().signal)).resolves.toBe(true);
        }
    });
    it('the yes is per install and hostname, and only then does the host get the name', () => {
        const d = data('https://Apps.Example.org./x');
        expect(downloadHost(d.release)).toBe('apps.example.org');
        expect(downloadArgs('i', d)).toEqual({ install_id: 'i' });
        miniappsStore.giveConsent('i', 'host:apps.example.org');
        expect(downloadArgs('i', d)).toEqual({ install_id: 'i', approved_host: 'apps.example.org' });
        expect(downloadAllowed('j', d.release)).toBe(false);
        expect(downloadAllowed('i', data('https://other.example.org').release)).toBe(false);
    });
    it('leaving before answering downloads nothing and remembers nothing', async () => {
        const gone = new AbortController();
        const d = data('https://apps.example.org');
        const ask = allowDownload('i', d, gone.signal);
        gone.abort();
        await expect(ask).resolves.toBe(false);
        expect(downloadAllowed('i', d.release)).toBe(false);
    });
    it('warming fetches nothing from a maker before the yes', async () => {
        const warm = vi.fn(async (_req: unknown) => {});
        setMiniappsHostForTests({ warm } as unknown as MiniappsPlatformHost);
        vi.mocked(loadInstall).mockResolvedValue(data('https://apps.example.org'));
        warmApp('t', 'i');
        await new Promise((r) => setTimeout(r, 0));
        expect(warm).not.toHaveBeenCalled();
        miniappsStore.giveConsent('i', 'host:apps.example.org');
        warmApp('t', 'i');
        await new Promise((r) => setTimeout(r, 0));
        expect(warm).toHaveBeenCalledWith({ release_id: 'r', token: 't', trust: { install_id: 'i', approved_host: 'apps.example.org' } });
        setMiniappsHostForTests(null);
    });
});
