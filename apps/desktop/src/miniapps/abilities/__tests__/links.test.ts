import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linksAbility } from '../links';
import { _resetLinkLimitsForTests } from '../links/open';
import { closeLink, currentLink } from '../links/linkState';
import { cleanName, linkTitle, readLink } from '../links/question';
import { grants } from '../grants';
import { miniappsStore } from '../../store';
import type { AbilityDeps } from '../types';

const bridge = vi.fn(async (_url: string) => ({ ok: true }) as { ok: true } | { ok: false; code: string });
let toasts: string[] = [];
const deps = (installId = 'i1', owner: object = {}) => ({
    view: { installId }, manifest: { id: 'cl.example', name: 'Race Control', capabilities: ['links'] }, owner,
    ui: { toast: (x: string) => toasts.push(x) },
}) as unknown as AbilityDeps;
const open = (d: AbilityDeps, url: string, name?: string) => linksAbility.handlers(d)['ui.openLink'](name ? { url, name } : { url }) as Promise<{ opened: boolean }>;
const yes = async (remember = false) => { const q = currentLink()!; const outcome = await q.open(); closeLink(q.id, { answer: 'yes', outcome, remember }); };
const no = () => closeLink(currentLink()!.id, { answer: 'no' });

beforeEach(() => {
    miniappsStore.reset(); _resetLinkLimitsForTests(); bridge.mockClear(); toasts = [];
    (globalThis as { window?: unknown }).window = Object.assign((globalThis as { window?: object }).window ?? {}, { electronAPI: { miniapps: { openLink: bridge } } });
});
afterEach(() => { if (currentLink()) no(); vi.useRealTimers(); });

describe('ui.openLink (contract §33)', () => {
    it('asks first, then opens the whole checked address', async () => {
        const r = open(deps(), 'https://Example.com/rules?a=1');
        expect(currentLink()).toMatchObject({ app: 'Race Control' });
        expect(bridge).not.toHaveBeenCalled();
        await yes();
        expect(await r).toEqual({ opened: true });
        expect(bridge).toHaveBeenCalledWith('https://example.com/rules?a=1');
    });

    it('a "no" opens nothing; two in a row and the app is quiet for a while', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const d = deps();
        for (let i = 0; i < 2; i++) { const r = open(d, 'https://example.com/'); no(); expect(await r).toEqual({ opened: false }); }
        await expect(open(d, 'https://example.com/')).rejects.toMatchObject({ code: 'MINIAPP_RATE_LIMITED' });
        expect(currentLink()).toBeNull();
        vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
        const r = open(d, 'https://example.com/');
        await yes();
        expect((await r).opened).toBe(true);
        expect(bridge).toHaveBeenCalledTimes(1);
    });

    it('a few a minute per app, and one question at a time', async () => {
        const d = deps();
        const first = open(d, 'https://a.example.com/');
        await expect(open(d, 'https://b.example.com/')).rejects.toMatchObject({ code: 'MINIAPP_RATE_LIMITED' });
        await yes(); await first;
        for (let i = 0; i < 2; i++) { const r = open(d, 'https://a.example.com/'); await yes(); await r; }
        await expect(open(d, 'https://a.example.com/')).rejects.toMatchObject({ code: 'MINIAPP_RATE_LIMITED' });
        const other = open(deps('i2'), 'https://a.example.com/');
        expect(currentLink()).not.toBeNull();
        no(); await other;
    });

    it('"don\'t ask again" is for this site in this app, and can be taken back', async () => {
        const d = deps();
        let r = open(d, 'https://example.com/a'); await yes(true); await r;
        expect(grants.list()).toEqual([{ installId: 'i1', what: 'links:example.com', app: 'Race Control', server: '' }]);
        r = open(d, 'https://example.com/b');
        expect(currentLink()).toBeNull();
        expect((await r).opened).toBe(true);
        for (const [install, url] of [['i1', 'https://sub.example.com/'], ['i2', 'https://example.com/']]) {
            r = open(deps(install), url);
            expect(currentLink(), url).not.toBeNull();
            no(); await r;
        }
        grants.take('i1', 'links:example.com');
        _resetLinkLimitsForTests();
        r = open(d, 'https://example.com/a');
        expect(currentLink()).not.toBeNull();
        no(); await r;
    });

    it('never remembers a warned address or a game, whatever the window answers', async () => {
        for (const url of ['https://203.0.113.9/', 'https://example.com:8443/', 'https://xn--pple-43d.com/', 'steam://run/1']) {
            _resetLinkLimitsForTests();
            const r = open(deps(), url); await yes(true); await r;
        }
        expect(grants.list()).toEqual([]);
    });

    it('refuses what it never opens, without a question', async () => {
        for (const url of ['https://u:p@example.com/', 'steam://rungameid/1', 'acmanager://install?url=https://x.example', 'https://acstuff.ru/s/q:install?url=x', 'com.epicgames.launcher://apps/x']) {
            await expect(open(deps(), url)).rejects.toMatchObject({ code: 'MINIAPP_LINK_REFUSED' });
        }
        expect(currentLink()).toBeNull();
    });

    it('a game link is rebuilt; "no program" is not a "no" and says nothing opened', async () => {
        bridge.mockResolvedValueOnce({ ok: false, code: 'no_program' });
        let r = open(deps(), 'https://acstuff.club/s/q:race/online/join?httpPort=8081&ip=203.0.113.9', 'Friday Racing');
        await yes();
        expect((await r).opened).toBe(false);
        expect(bridge).toHaveBeenCalledWith('acmanager://race/online/join?ip=203.0.113.9&httpPort=8081');
        r = open(deps(), 'steam://run/1'); await yes();
        expect((await r).opened).toBe(true);
        expect(toasts).toEqual(['Opening Steam. Nothing happening? Check that it is installed.']);
    });

    it('a closing app takes its question with it, and nothing opens', async () => {
        const owner = {};
        const r = open(deps('i1', owner), 'https://example.com/');
        linksAbility.dispose(owner);
        expect(await r).toEqual({ opened: false });
        expect(bridge).not.toHaveBeenCalled();
    });

    it('the question names the game and the server, without anything invisible from the app', () => {
        const q = readLink('acmanager://race/online/join?ip=203.0.113.9&httpPort=8081')!;
        expect(linkTitle(q, cleanName('Friday\u202e Racing\n"x"'))).toBe('Join “Friday Racing x” in Assetto Corsa?');
        expect(linkTitle(q, '')).toBe('Join a server in Assetto Corsa?');
        expect(readLink('https://10.0.0.2/')).toMatchObject({ warnings: ['ip'] });
        expect(readLink('https://nas.local/')).toMatchObject({ warnings: ['local'] });
    });

    it('announced only with the capability and a bridge', () => {
        expect(linksAbility.features(deps())).toEqual(['ui.openLink', 'ui.openLink.games']);
        expect(linksAbility.features({ ...deps(), manifest: { capabilities: [] } } as unknown as AbilityDeps)).toEqual([]);
    });
});
