/**
 * The one open invite dialog behind `chat.postCard`, `session.invite` and `rooms.invite` (contract §9.5, §19.4).
 * State only; the dialog is InviteDialog.tsx. The request is answered `{}` as soon as the dialog is open: what the member then does (post into
 * a channel, copy the link, close) is never reported to the app.
 */
import { Permissions, hasPermission, isAdministrator } from '@cipherline/shared';
import { MiniappError, type MiniappCardContent } from '../contract';
import type { CardPage } from '../web/webController';
import { canViewChannel, type LinkableChannel } from '../../utils/channelRefs';

export interface CardDialog {
    serverId: string;
    /** The app's own channel: offered first. */
    appChannelId: string;
    appName: string;
    /** The card as it will be posted (the client message id is made at Post). */
    card: Omit<MiniappCardContent, 'type'> & { type: 'miniapp_card' };
    /** The app link for Copy link, or null when the payload cannot be one (not a JSON object). */
    link: string | null;
    owner: object;
    /** §27: the card is about a listed website. The picture is already being taken; the member may leave it out. */
    page?: CardPage;
}

let current: CardDialog | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

/** Opens the dialog. Rejects (MINIAPP_RATE_LIMITED) while another one is open. */
export function openCardDialog(d: CardDialog): Promise<void> {
    if (current) return Promise.reject(new MiniappError('MINIAPP_RATE_LIMITED', 'a card dialog is already open'));
    current = d;
    emit();
    return Promise.resolve();
}
export const subscribeCardDialog = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const currentCardDialog = (): CardDialog | null => current;
export function closeCardDialog(): void { if (current) { current = null; emit(); } }
/** The app's view closed: its dialog goes with it (nothing is posted for an app that is gone). */
export function dropCardDialogOf(owner: object): void { if (current?.owner === owner) closeCardDialog(); }

/** Whether this member may post in a channel they can see (as far as the client knows; the server decides). */
export const canSend = (c: Pick<LinkableChannel, 'my_permissions'>): boolean => {
    if (c.my_permissions === undefined || c.my_permissions === null) return true;
    let p: bigint;
    try { p = BigInt(c.my_permissions); } catch { return false; }
    return isAdministrator(p) || (hasPermission(p, Permissions.VIEW_CHANNEL) && hasPermission(p, Permissions.SEND_MESSAGES));
};

/** The text channel the member last clicked in each server: "the channel you're in" (owner 2026-12-20). */
const lastChannel = new Map<string, string>();
export function rememberChannel(serverId: string, channelId: string): void { lastChannel.set(serverId, channelId); }
export const channelHere = (serverId: string): string | null => lastChannel.get(serverId) ?? null;

/**
 * Where a card may go: the channel the member is in first (owner 2026-12-20: an invite must land where people see it),
 * then this server's other text channels the member can see and write in, and the app's own chat last (a text app
 * fills the chat pane, so nobody reads that chat).
 */
export function cardTargets(all: readonly LinkableChannel[], serverId: string, appChannelId: string, appName: string): Array<{ id: string; name: string; app: boolean }> {
    const own = all.find(c => c.channel_id === appChannelId);
    const rest = all
        .filter(c => c.server_id === serverId && c.kind === 'text' && c.channel_id !== appChannelId && canViewChannel(c) && canSend(c))
        .slice().sort((a, b) => a.position - b.position)
        .map(c => ({ id: c.channel_id, name: c.name, app: false }));
    const here = lastChannel.get(serverId);
    const i = rest.findIndex(c => c.id === here);
    if (i > 0) rest.unshift(...rest.splice(i, 1));
    // The app's own chat is a choice only where the app has one (contract §2.1).
    return own && !(own as { miniapp_chat?: unknown }).miniapp_chat ? rest : [...rest, { id: appChannelId, name: own?.name || appName, app: true }];
}
