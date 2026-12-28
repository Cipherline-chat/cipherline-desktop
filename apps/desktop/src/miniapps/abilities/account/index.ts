/** §36 linked accounts: Cipherline's own question, and what the app may hear afterwards. */
import { Miniapps } from '@cipherline/shared';
import type { AccountView } from '../../api';
import { MiniappError } from '../../contract';
import type { AbilityDeps, DesktopAbility } from '../types';
import { ABILITY_WORDS_VERSION } from '../words';
import { askAccount, dropAccountAsks } from './sheetState';

/** What the app is told. A yes to older words counts as none, so the new question is asked. */
export function frameState(v: AccountView): { state: AccountView['state']; id?: string; hidden?: boolean } {
    if (v.state !== 'allowed') return { state: v.state };
    if ((v.words ?? 0) < ABILITY_WORDS_VERSION) return { state: 'not_allowed' };
    return { state: 'allowed', hidden: v.hidden === true, ...(v.id && !v.hidden ? { id: v.id } : {}) };
}

function providerOf(d: AbilityDeps, p: Record<string, unknown>): Miniapps.AccountProvider {
    const provider = p.provider as Miniapps.AccountProvider;
    if (!Miniapps.accountProviders(d.manifest).includes(provider)) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'this app does not ask for that account', 'no_capability');
    return provider;
}

export const accountAbility: DesktopAbility = {
    name: 'account',
    methods: ['account.status', 'account.request', 'account.unlink'],
    features: (d) => (d.me.capabilities?.includes('account.link') && Array.isArray(d.me.abilities_off)
        ? ['account.link', ...Miniapps.accountProviders(d.manifest).map((p) => `account.${p}`)]
        : []),
    handlers: (d) => {
        const view = (provider: Miniapps.AccountProvider) => d.api.accountStatus(d.token, d.view.installId, provider);
        return {
            'account.status': async (p) => frameState(await view(providerOf(d, p))),
            'account.request': async (p) => {
                const provider = providerOf(d, p);
                const before = await view(provider);
                const known = frameState(before);
                if (known.state === 'allowed' || known.state === 'unavailable') return known;
                const answer = await askAccount(d.owner, {
                    installId: d.view.installId, appId: d.manifest.id, app: d.manifest.name, provider, needs: before.needs,
                    linked: before.state !== 'not_linked',
                    recheck: async () => (await view(provider)).state !== 'not_linked',
                });
                if (!answer.share) return frameState(await view(provider));
                await d.api.giveMemberYes(d.token, d.view.installId, `account.${provider}`, { words: ABILITY_WORDS_VERSION, hidden: answer.hidden, gives: before.needs });
                return frameState(await view(provider));
            },
            'account.unlink': async (p) => {
                await d.api.withdrawMemberYes(d.token, d.view.installId, `account.${providerOf(d, p)}`);
                return {};
            },
        };
    },
    // The server says that this member's answer changed (given, taken back, Steam unlinked), here or on another device.
    onPush: async (push) => (push.what === 'changed' && Miniapps.isAccountProvider(push.data.provider)
        ? [['account.changed', { provider: push.data.provider }]]
        : []),
    dispose: (owner) => dropAccountAsks(owner),
};
