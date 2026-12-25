/**
 * Somebody pressed "Join Server" on an app card from a server they were not in: once they are in, they land in what the card was about
 * (the party, the game, the form), not in the server's first channel looking for it. Forgotten after five minutes (a
 * server may have a check at the door: its rules, a puzzle), or when they press another card. Nothing is stored and nobody is told.
 */
import { mentionsLinks } from '../mentions/host';
import { openMiniapp, timesOpened } from './openMiniapp';
import { joinAndOpenRoom, roomInviteOf } from './roomStore';
import { miniappsSessionToken } from './sendCard';

export interface AfterJoin { installId: string; payload: string | null; sessionId: string | null }

const EVERY_MS = 400;
export const AFTER_JOIN_MS = 300_000;
let timer: ReturnType<typeof setInterval> | null = null;

export function forgetAfterJoin(): void { if (timer) { clearInterval(timer); timer = null; } }

/** Opens what the card was about; false = not yet (the server's channels are still on their way). */
async function openWant(serverId: string, want: AfterJoin): Promise<boolean> {
    const room = roomInviteOf(want.payload);
    if (!room) return openMiniapp(serverId, want.installId, want.payload, want.sessionId);
    // A room is joined with its invite, like the card's own button does; an app is never handed the invite.
    const why = await joinAndOpenRoom({ token: miniappsSessionToken() ?? '', installId: want.installId, serverId, ...room });
    if (why === null) return true;
    // Full or closed meanwhile: the app opens there anyway and says so on its way to the lobby.
    return why !== 'failed' && openMiniapp(serverId, want.installId, null, room.room);
}

export function openAfterJoin(want: AfterJoin, deps = { find: (id: string) => mentionsLinks()?.findApp?.(id) ?? null, open: openWant }): void {
    forgetAfterJoin();
    const until = Date.now() + AFTER_JOIN_MS;
    let before = timesOpened();
    let busy = false;
    let tries = 0;
    let next = 0;
    const mine = timer = setInterval(() => {
        if (busy || Date.now() < next) return;
        // The member opened something else meanwhile: that is where they want to be.
        if (Date.now() > until || timesOpened() !== before) { forgetAfterJoin(); return; }
        const at = deps.find(want.installId);
        if (!at) return;
        busy = true;
        // The server can be listed a moment before its channels are: keep trying until the app really opened.
        void deps.open(at.serverId, want).catch(() => false).then((done) => {
            if (done && timer === mine) forgetAfterJoin();
            before = timesOpened(); // an attempt of our own is not the member moving on
            next = Date.now() + Math.min(8000, EVERY_MS * 2 ** tries++);
            busy = false;
        });
    }, EVERY_MS);
}
