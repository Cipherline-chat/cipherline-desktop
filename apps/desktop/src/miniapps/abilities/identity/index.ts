/**
 * §35 proof of who is asking: the host asks the API for a short pass and hands it to the app. The API decides
 * everything (rights, the site, the five minutes); this only refuses early what could never pass. Nothing is kept.
 */
import { Miniapps } from '@cipherline/shared';
import { MiniappError } from '../../contract';
import type { DesktopAbility } from '../types';

/** The API learns that an app is open over the socket; an app that asks in its first second can be ahead of that. */
export const NOT_OPEN_RETRY_MS = 1_500;

export const identityAbility: DesktopAbility = {
    name: 'identity',
    methods: ['identity.token'],
    // An API without this part says nothing about abilities at all.
    features: (d) => (d.me.capabilities?.includes('identity') && d.manifest.kind === 'connected' && Array.isArray(d.me.abilities_off) ? ['identity.token'] : []),
    handlers: (d) => ({
        'identity.token': async (p) => {
            const host = p.for as string;
            if (d.manifest.kind !== 'connected' || !(d.manifest.domains ?? []).some((x) => Miniapps.appDomainMatches(host, x))) {
                throw new MiniappError('MINIAPP_NOT_ALLOWED', 'that is not one of this app\'s approved websites', 'not_here');
            }
            const ask = () => d.api.identityToken(d.token, d.view.installId, host);
            try {
                return await ask();
            } catch (e) {
                // By its code, not the class: nothing of `api` is loaded here.
                if ((e as { code?: string })?.code !== 'MINIAPP_APP_NOT_OPEN') throw e;
                await new Promise((r) => setTimeout(r, NOT_OPEN_RETRY_MS));
                return ask();
            }
        },
    }),
    dispose: () => {},
};
