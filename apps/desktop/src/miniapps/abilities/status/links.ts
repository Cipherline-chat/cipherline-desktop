/**
 * §38 join by game link. The shapes and the question before a link opens belong to `links` (§33): a status offers a game
 * link only, and the person who presses Join gets the same window as for an app's own link.
 */
import { openAppLinkForMember } from '../links/open';
import { readLink } from '../links/question';

export interface JoinFrom { installId: string; appId: string; app: string }

export interface StatusLinks {
    /** True for a link Cipherline would open from a status (a game link of the fixed list). */
    accepts(url: string): boolean;
    /** Ask the member in the link window, then open. Rejects when it could not be asked. */
    open(url: string, from: JoinFrom): Promise<void>;
}

/** The Join button stands for one person's press: one owner for its window. */
const owner = {};
const real: StatusLinks = {
    accepts: (url) => readLink(url)?.kind === 'game',
    open: async (url, from) => {
        await openAppLinkForMember({ url, owner, ...from, serverName: '', toast: () => undefined });
    },
};

let links: StatusLinks = real;
/** Tests only; `null` puts the real one back. */
export function setStatusLinks(l: StatusLinks | null): void { links = l ?? real; }
export const statusLinks = (): StatusLinks => links;
