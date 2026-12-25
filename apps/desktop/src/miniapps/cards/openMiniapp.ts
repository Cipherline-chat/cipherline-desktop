/**
 * Opening an app from something in a chat (a card, a link, a notification). Opening needs the app channel, which
 * Dashboard knows: it registers `registerMiniappNavigator` through MiniappsRoot.
 */
import { miniappsStore } from '../store';
import { cardMoved } from './cardPress';

type Navigator = (serverId: string, installId: string) => boolean;
let navigator: Navigator | null = null;
export function registerMiniappNavigator(n: Navigator | null): void { navigator = n; }
let opened = 0;
/** How often something in a chat was opened: whoever waits to open something later sees that the member moved on. */
export const timesOpened = (): number => opened;
/** Opens an app like a card button does: the payload waits for the app, the app's server and channel are shown. */
export function openMiniapp(serverId: string, installId: string, payload: string | null, sessionId: string | null = null): boolean {
    opened++;
    miniappsStore.requestOpen(installId, sessionId, payload);
    cardMoved();
    if (navigator?.(serverId, installId)) return true;
    miniappsStore.takeQueuedOpen(installId);
    return false;
}
