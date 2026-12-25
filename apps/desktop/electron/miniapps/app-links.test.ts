import { describe, expect, it, vi } from 'vitest';
import { createAppLinkOpener } from './app-links';

const make = (handler = 'Steam') => {
    const openExternal = vi.fn(async () => {});
    let t = 0;
    const open = createAppLinkOpener({ openExternal, handlerName: () => handler, now: () => t });
    return { open, openExternal, later: (ms: number) => { t += ms; } };
};

describe('app links in the main process (contract §33)', () => {
    it('opens the rebuilt address, never the text it was given', async () => {
        const { open, openExternal } = make();
        await open('https://acstuff.club/s/q:race/online/join?httpPort=8081&ip=203.0.113.9');
        await open('https://Example.com/a b');
        expect(openExternal.mock.calls).toEqual([['acmanager://race/online/join?ip=203.0.113.9&httpPort=8081'], ['https://example.com/a%20b']]);
    });

    it('refuses everything else, whatever the page says', async () => {
        const { open, openExternal } = make();
        for (const u of ['http://example.com/', 'mailto:a@example.com', 'file:///etc/passwd', 'ms-settings:x', 'https://u:p@example.com/', 'steam://rungameid/1',
            'steam://run/1//-x', 'acmanager://install?url=https://x.example', 'https://acstuff.ru/s/q:install?url=x',
            'https://acstuff.club/%73/q:install?url=x', 'https://acstuff.club\\s\\q:install?url=x', 'https://%61cstuff.ru/s/x', 42, undefined, '']) {
            expect(await open(u), String(u)).toEqual({ ok: false, code: 'refused' });
        }
        expect(openExternal).not.toHaveBeenCalled();
    });

    it('says so when no program takes the link, and does not ask that of a web page', async () => {
        const { open, openExternal } = make('');
        expect(await open('steam://run/1')).toEqual({ ok: false, code: 'no_program' });
        expect(openExternal).not.toHaveBeenCalled();
        expect(await open('https://example.com/')).toEqual({ ok: true });
    });

    it('a failing system call is an answer, not a throw; an asker that fails is not a "no"', async () => {
        const open = createAppLinkOpener({ openExternal: async () => { throw new Error('x'); }, handlerName: () => { throw new Error('x'); } });
        expect(await open('steam://run/1')).toEqual({ ok: false, code: 'no_program' });
        expect(await open('https://example.com/')).toEqual({ ok: false, code: 'failed' });
    });

    it('stops after a dozen a minute', async () => {
        const { open, later } = make();
        for (let i = 0; i < 12; i++) expect((await open('steam://run/1')).ok).toBe(true);
        expect(await open('steam://run/1')).toEqual({ ok: false, code: 'busy' });
        later(61_000);
        expect((await open('steam://run/1')).ok).toBe(true);
    });
});
