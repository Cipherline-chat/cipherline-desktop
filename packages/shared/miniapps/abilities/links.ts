/** §33 Open a link, join a game. The exact game link shapes the host accepts live here, so hosts and the SDK agree. */
import { gameHostKind } from '../gamelinks';
import { s } from '../schema';
import type { AbilityContract } from './types';

export const LinksLimits = {
    LINK_URL_MAX: 2048,
    /** The game server's name, in the question. */
    LINK_NAME_MAX: 64,
    /** Questions (and remembered sites opened) per app and minute. */
    LINK_ASKS_PER_MINUTE: 4,
    /** This many "no" in a row and the app is not listened to for `LINK_QUIET_MS`. */
    LINK_REFUSALS_BEFORE_QUIET: 2,
    LINK_QUIET_MS: 5 * 60_000,
} as const;
export const LinksErrors = ['MINIAPP_LINK_REFUSED'] as const;

export type LinkWarning = 'lookalike' | 'ip' | 'port' | 'local';
const IP_HOST = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])$/i;
/**
 * What the question before a web link warns about (contract §33): an address made of numbers, a port, a name that is
 * only on a local network, and letters that can pass for others. The desktop host reads more look-alikes from its own
 * tables; this is the part every host and the stand-in agree on (held by a test in apps/desktop).
 */
export function linkWarnings(u: URL): LinkWarning[] {
    const host = u.hostname.toLowerCase().replace(/\.$/, '');
    const out: LinkWarning[] = [];
    if (host.split('.').some((l) => l.startsWith('xn--'))) out.push('lookalike');
    if (IP_HOST.test(host)) out.push('ip');
    if (u.port) out.push('port');
    if (!IP_HOST.test(host) && gameHostKind(host) !== 'public') out.push('local');
    return out;
}

/** Https, or one of the game link schemes. A game link must be one of the shapes in `../gamelinks.ts`; nothing else opens. */
export const LINK_URL_RE = /^(https|steam|minecraft|acmanager|fivem|roblox|com\.epicgames\.launcher):\/\/[^\s"'<>\\^`{|}]+$/;

export const linksContract: AbilityContract = {
    name: 'links',
    capabilities: ['links'],
    methods: {
        /**
         * `opened` false: the member said no, or no program on this computer takes the link. A shape that is not accepted
         * is MINIAPP_LINK_REFUSED. `name`: what a game server calls itself; shown in the question of a join link, beside
         * the address, never instead of it.
         */
        'ui.openLink': { needs: 'links', params: s.obj({ url: s.str({ min: 8, max: LinksLimits.LINK_URL_MAX, re: LINK_URL_RE }), name: s.str({ min: 1, max: LinksLimits.LINK_NAME_MAX }) }, ['name']), result: s.obj({ opened: s.bool }) },
    },
    events: {},
    press: ['ui.openLink'],
    person: ['ui.openLink'],
    features: ['ui.openLink', 'ui.openLink.games'],
};
