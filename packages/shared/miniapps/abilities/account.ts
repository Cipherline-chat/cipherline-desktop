/**
 * §36 Linked accounts. Two kinds of provider:
 *  - `steam`: proven by Cipherline (Steam's own sign-in).
 *  - every other (`minecraft`): proven by the install's own helper. Cipherline stores only the member's yes for that
 *    provider in that install, never the outside name or id.
 */
import { s } from '../schema';
import { isPlainObject, refuseUnknownFields, type AbilityContract } from './types';

export const ACCOUNT_PROVIDERS = ['steam', 'minecraft'] as const;
export type AccountProvider = typeof ACCOUNT_PROVIDERS[number];
export const isAccountProvider = (v: unknown): v is AccountProvider => (ACCOUNT_PROVIDERS as readonly unknown[]).includes(v);

/**
 * Least by default: an app learns only THAT the member said yes. The Steam ID itself goes to
 *  - the app (its frame and its identity pass) only when the manifest says `account: { steam_id: true }`, and
 *  - the helper of that install only when the app has `helper` (a helper tells players apart by it).
 * The yes stores which of the two it was given for, so an update that asks for more asks the member again.
 */
export const ACCOUNT_GIVES = { APP: 1, HELPER: 2 } as const;

/** Which providers this app may ask about: `account.providers` in its manifest; `steam` when it names none. */
export function accountProviders(manifest: unknown): AccountProvider[] {
    const a = (manifest as { account?: unknown } | null | undefined)?.account;
    const list = isPlainObject(a) && Array.isArray(a.providers) ? a.providers.filter(isAccountProvider) : [];
    return list.length ? list : ['steam'];
}

/** What a yes for `provider` would give now; 0 = only that the member said yes. */
export function accountNeeds(capabilities: readonly unknown[], manifest: unknown, provider: AccountProvider): number {
    const helper = capabilities.includes('helper') ? ACCOUNT_GIVES.HELPER : 0;
    if (provider !== 'steam') return helper;
    const a = (manifest as { account?: unknown } | null | undefined)?.account;
    return (isPlainObject(a) && a.steam_id === true ? ACCOUNT_GIVES.APP : 0) | helper;
}

export const AccountLimits = {} as const;
export const AccountErrors = [] as const;

const provider = s.str({ oneOf: ACCOUNT_PROVIDERS });
/** SteamID64. */
const accountId = s.str({ re: /^7656119[0-9]{10}$/ });
/** `not_linked`: no Steam account on this Cipherline account. `not_allowed`: not (or no longer) said yes to for this app. */
const state = s.str({ oneOf: ['allowed', 'not_allowed', 'not_linked', 'unavailable'] });
/** `hidden`: the member's "Don't show me": the app and its helper must not show them. */
const answer = s.obj({ state, id: accountId, hidden: s.bool }, ['id', 'hidden']);

export const accountContract: AbilityContract = {
    name: 'account',
    capabilities: ['account.link'],
    methods: {
        /** `id` only with `allowed`, only for Steam, only for an app that asked for it, and never with "Don't show me". */
        'account.status': { needs: 'account.link', params: s.obj({ provider }), result: answer },
        /** Cipherline asks the member (and, for Steam, helps them link first when there is nothing to give). */
        'account.request': { needs: 'account.link', params: s.obj({ provider }), result: answer },
        /** Takes back this app's yes. A linked Steam account itself stays. */
        'account.unlink': { needs: 'account.link', params: s.obj({ provider }), result: s.empty },
    },
    events: { 'account.changed': s.obj({ provider }) },
    press: ['account.request'],
    person: ['account.request'],
    features: ['account.link', 'account.steam', 'account.minecraft'],
    manifestFields: ['account'],
    checkManifest: ({ manifest, caps, errs }) => {
        const a = manifest.account;
        if (a === undefined) return;
        if (!caps.includes('account.link')) errs.push('account: needs the capability "account.link"');
        if (!isPlainObject(a)) { errs.push('account: must be an object'); return; }
        refuseUnknownFields(a, ['providers', 'steam_id'], 'account', errs);
        if (a.steam_id !== undefined && typeof a.steam_id !== 'boolean') errs.push('account.steam_id: true or false');
        if (a.providers === undefined) return;
        const p = a.providers;
        if (!Array.isArray(p) || p.length < 1 || new Set(p).size !== p.length || !p.every(isAccountProvider)) {
            errs.push(`account.providers: a list of ${ACCOUNT_PROVIDERS.join(', ')}`);
        } else if (p.some((x) => x !== 'steam') && !caps.includes('helper')) {
            errs.push('account.providers: only a helper can prove an account other than Steam, so "helper" is needed');
        }
    },
};
