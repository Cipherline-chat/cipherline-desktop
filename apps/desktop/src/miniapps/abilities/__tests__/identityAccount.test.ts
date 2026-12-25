import { afterEach, describe, expect, it, vi } from 'vitest';
import { yesWords, ABILITY_WORDS_VERSION } from '../words';
import { accountAbility, frameState } from '../account';
import { answerAccount, currentAccountAsk } from '../account/sheetState';
import { identityAbility, NOT_OPEN_RETRY_MS } from '../identity';
import type { AbilityDeps } from '../types';

const manifest = { id: 'cl.a', name: 'Race', kind: 'connected', domains: ['app.example.com'], account: { providers: ['steam', 'minecraft'] } };
function deps(api: Record<string, unknown>, caps = ['identity', 'account.link']) {
    return { token: 't', view: { installId: 'i1' }, manifest, me: { capabilities: caps, abilities_off: [] }, owner: {}, api, emit: vi.fn() } as unknown as AbilityDeps;
}
afterEach(() => { vi.useRealTimers(); });

describe('§35 identity on the desktop', () => {
    it('refuses a website that is not the app’s without asking the server', async () => {
        const identityToken = vi.fn();
        await expect(identityAbility.handlers(deps({ identityToken }))['identity.token']({ for: 'evil.example.org' })).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        expect(identityToken).not.toHaveBeenCalled();
    });

    it('asks once more when the server has not yet heard that the app is open, and only then', async () => {
        vi.useFakeTimers();
        const identityToken = vi.fn()
            .mockRejectedValueOnce({ code: 'MINIAPP_APP_NOT_OPEN' })
            .mockResolvedValue({ jwt: 'a.b.c', expires_ms: 1 });
        const out = identityAbility.handlers(deps({ identityToken }))['identity.token']({ for: 'app.example.com' });
        await vi.advanceTimersByTimeAsync(NOT_OPEN_RETRY_MS);
        await expect(out).resolves.toEqual({ jwt: 'a.b.c', expires_ms: 1 });
        const refused = vi.fn().mockRejectedValue({ code: 'MINIAPP_SITE_NOT_APPROVED' });
        await expect(identityAbility.handlers(deps({ identityToken: refused }))['identity.token']({ for: 'app.example.com' })).rejects.toMatchObject({ code: 'MINIAPP_SITE_NOT_APPROVED' });
        expect(refused).toHaveBeenCalledTimes(1);
    });
});

describe('§36 account on the desktop', () => {
    it('tells the app no id while hidden, and nothing for a yes to older words', () => {
        expect(frameState({ state: 'allowed', needs: 1, words: ABILITY_WORDS_VERSION, hidden: true, id: '1' })).toEqual({ state: 'allowed', hidden: true });
        expect(frameState({ state: 'allowed', needs: 1, words: ABILITY_WORDS_VERSION - 1, id: '1' })).toEqual({ state: 'not_allowed' });
        expect(frameState({ state: 'not_linked', needs: 1 })).toEqual({ state: 'not_linked' });
    });

    it('saves only what the member answered in Cipherline’s window, and nothing on "Not now"', async () => {
        const state = { given: false };
        const accountStatus = vi.fn(async () => (state.given ? { state: 'allowed', needs: 2, words: ABILITY_WORDS_VERSION, hidden: false } : { state: 'not_allowed', needs: 2 }));
        const giveMemberYes = vi.fn(async () => { state.given = true; });
        const d = deps({ accountStatus, giveMemberYes });
        const request = () => accountAbility.handlers(d)['account.request']({ provider: 'steam' });
        const answer = async (a: Parameters<typeof answerAccount>[1]) => {
            await vi.waitFor(() => expect(currentAccountAsk()).toBeTruthy());
            answerAccount(currentAccountAsk()!.id, a);
        };
        let out = request();
        await answer({ share: false });
        await expect(out).resolves.toEqual({ state: 'not_allowed' });
        expect(giveMemberYes).not.toHaveBeenCalled();
        out = request();
        await answer({ share: true, hidden: false });
        await expect(out).resolves.toEqual({ state: 'allowed', hidden: false });
        expect(giveMemberYes).toHaveBeenCalledWith('t', 'i1', 'account.steam', { words: ABILITY_WORDS_VERSION, hidden: false, gives: 2 });
    });

    it('refuses a provider the app does not list, takes a yes back, and passes a change on to the app', async () => {
        const withdrawMemberYes = vi.fn(async () => ({}));
        const h = accountAbility.handlers(deps({ withdrawMemberYes }));
        await expect(h['account.unlink']({ provider: 'github' })).rejects.toMatchObject({ code: 'MINIAPP_NOT_ALLOWED' });
        await h['account.unlink']({ provider: 'minecraft' });
        expect(withdrawMemberYes).toHaveBeenCalledWith('t', 'i1', 'account.minecraft');
        await expect(accountAbility.onPush!({ what: 'changed', data: { provider: 'steam' } } as never, deps({}))).resolves.toEqual([['account.changed', { provider: 'steam' }]]);
    });

    it('Connections has plain words for every account line', () => {
        expect(yesWords('account.steam')).toBe('See your Steam ID');
        expect(yesWords('account.minecraft')).toBe('Know which Minecraft player you are');
        expect(yesWords('account.other')).toBe('Know which player you are');
    });
});
