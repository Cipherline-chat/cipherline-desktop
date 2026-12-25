/**
 * Opening an app link the member clicked (contract §9.5): the chip's Open, or the link's short text in a message
 * (AppLinkChip.tsx). Nothing here runs by itself; only a click calls it.
 */
import type { Miniapps } from '@cipherline/shared';
import { mentionsLinks } from '../mentions/host';
import { loadInstall } from '../runtime/installData';
import { openMiniapp } from './openMiniapp';
import { joinAndOpenRoom, roomInviteOf, roomWhyText } from './roomStore';

/**
 * Opens the app only after `/installs/:id/me` says this member may use it, exactly like a card's button. False = "You
 * can't open this app" (not in a server this member has, no session, any refusal, or the app could not be shown).
 */
export async function openAppLink(link: Miniapps.AppLink, token: string | null, onRoomRefused?: (why: string) => void): Promise<boolean> {
    const where = mentionsLinks()?.findApp?.(link.installId) ?? null;
    if (!where || !token) return false;
    // A room's link (§19.4): join it, then open the app there. The app is given no payload.
    const invite = roomInviteOf(link.payload);
    if (invite) {
        const why = await joinAndOpenRoom({ token, installId: link.installId, serverId: where.serverId, ...invite });
        if (!why) return true;
        if (!onRoomRefused) return false;
        onRoomRefused(roomWhyText(why));
        return true;
    }
    try {
        await loadInstall(token, link.installId);
    } catch { return false; }
    return openMiniapp(where.serverId, link.installId, link.payload);
}
