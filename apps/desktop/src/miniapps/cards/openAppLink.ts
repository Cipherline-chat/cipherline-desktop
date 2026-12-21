/**
 * Opening an app link the member clicked (contract §9.5): the chip's Open, or the link's short text in a message
 * (AppLinkChip.tsx). Nothing here runs by itself; only a click calls it.
 */
import type { Miniapps } from '@cipherline/shared';
import { mentionsLinks } from '../mentions/host';
import { loadInstall } from '../runtime/installData';
import { openMiniapp } from './MiniappCardView';

/**
 * Opens the app only after `/installs/:id/me` says this member may use it, exactly like a card's button. False = "You
 * can't open this app" (not in a server this member has, no session, any refusal, or the app could not be shown).
 */
export async function openAppLink(link: Miniapps.AppLink, token: string | null): Promise<boolean> {
    const where = mentionsLinks()?.findApp?.(link.installId) ?? null;
    if (!where || !token) return false;
    try {
        await loadInstall(token, link.installId);
    } catch { return false; }
    return openMiniapp(where.serverId, link.installId, link.payload);
}
