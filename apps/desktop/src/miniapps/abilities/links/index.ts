/** The `links` ability on this host (contract §33): `ui.openLink`. */
import { mentionsLinks } from '../../mentions/host';
import type { DesktopAbility } from '../types';
import { dropLinkOf } from './linkState';
import { linkBridge, openAppLinkForMember } from './open';

export { openAppLinkForMember } from './open';

export const linksAbility: DesktopAbility = {
    name: 'links',
    methods: ['ui.openLink'],
    features: (d) => (d.manifest.capabilities.includes('links') && linkBridge() ? ['ui.openLink', 'ui.openLink.games'] : []),
    handlers: (d) => ({
        'ui.openLink': async (p) => ({
            opened: await openAppLinkForMember({
                url: p.url as string, name: p.name, owner: d.owner, installId: d.view.installId, appId: d.manifest.id, app: d.manifest.name,
                serverName: mentionsLinks()?.findApp?.(d.view.installId)?.serverName ?? '',
                toast: (text) => d.ui.toast(text),
            }),
        }),
    }),
    dispose: (owner) => dropLinkOf(owner),
};
