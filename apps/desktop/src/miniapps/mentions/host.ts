/**
 * Host side of mentions in app text (contract §9.6). Everything here runs in the renderer, outside the frame:
 *
 *  - `resolve`: tokens in, labels out, looked up on THIS device from what the member can already see (their own channel
 *    list, the roster). A channel they cannot view, a deleted one, a stranger to the app channel: all the same
 *    "unavailable" answer, so an app cannot probe what exists.
 *  - `candidates`: what the host picker offers (the channels this member may view; the people who can view the app
 *    channel, as the per-app ids the app already knows). The app never receives these lists, only the one pick.
 *  - `open`: a channel opens like a click in the channel list (a Calls channel is revealed, never joined); a member
 *    opens their profile card.
 *
 * Dashboard owns the channel list and navigation, so it registers them through MiniappsRoot (`registerMentionsLinks`).
 */
import { Miniapps } from '@cipherline/shared';
import { MiniappError, type AppUserId } from '../contract';
import { linkableChannels, UNAVAILABLE_CHANNEL_LABEL, type LinkableChannel } from '../../utils/channelRefs';
import { t } from '../../i18n';

export interface MentionsLinks {
    /** Every channel the client holds for `serverId` (the list is already limited to what the member can view). */
    channels: (serverId: string) => readonly LinkableChannel[];
    openChannel: (serverId: string, channelId: string) => boolean;
    openProfile: (userId: string) => void;
    /** App links (contract §9.5): where an install's app channel is, among the servers this member has loaded. */
    findApp?: (installId: string) => { serverId: string; serverName: string; channelId: string; appId: string; name: string; platforms?: unknown } | null;
    /** The apps installed in `serverId` whose channels this member can see. */
    apps?: (serverId: string) => ReadonlyArray<{ installId: string; appId: string; name: string }>;
    /** The invite dialog's DMs and group chats (owner 2026-12-20: "send it anywhere"), newest first. */
    conversations?: () => ReadonlyArray<{ id: string; title: string; group: boolean; otherUserId?: string | null; avatarId?: string | null }>;
    /** Accepted friends: who the invite dialog offers, and whose pictures an app may be given (contract §20.3). */
    friends?: () => ReadonlyArray<{ userId: string; name: string; avatarId: string | null }>;
    /** The DM with a friend, opened on the server if there is none yet; null when it can't be (not friends any more). */
    ensureDm?: (userId: string) => Promise<string | null>;
    /** The servers this member has loaded, for the channels of other servers. */
    servers?: () => ReadonlyArray<{ serverId: string; name: string; icon?: ServerIconRef | null }>;
    /** Sends an app card into a DM or group chat on the normal E2EE path and shows it in the thread. */
    sendToConversation?: (conversationId: string, content: Record<string, unknown> & { client_msg_id: string; type: string }) => Promise<boolean>;
    /** A fresh invite code for `serverId`, or null when the API refuses (the member may not make invites). */
    makeInvite?: (serverId: string) => Promise<string | null>;
    /** Calls of `serverId` this member could be in, for `call.join` (contract §9.3): running ones, and rooms where one can be started. */
    calls?: (serverId: string) => CallChoice[];
}
/** A server's icon as the client holds it (the icon is public by design: its key travels with the server). */
export interface ServerIconRef { attachmentId: string; keyB64: string; nonceB64: string }
export interface CallChoice { key: string; name: string; people: string[]; live: boolean; go: () => void }
let links: MentionsLinks | null = null;
export function registerMentionsLinks(l: MentionsLinks | null): void { links = l; }
/** What Dashboard registered (the card dialog's "Post in" list and the app-link chip read it too). */
export const mentionsLinks = (): MentionsLinks | null => links;

export interface ResolvedMention { ref: string; kind: Miniapps.MentionKind; label: string; available: boolean }
export interface MentionChoice { ref: string; kind: Miniapps.MentionKind; label: string }
export interface PickerCandidates { channels: Array<{ token: string; label: string; icon?: string | null }>; members: Array<{ token: string; label: string }> }

const clip = (s: string) => Array.from(s).slice(0, 60).join('');
/** What an unresolvable member shows as (one label for "gone", "not here" and "cannot see"). */
export const UNAVAILABLE_MEMBER_LABEL = () => t('Someone');

export interface MentionsDeps {
    serverId: string;
    /** app user id → account id, for people who can view the app channel only (the API enforces that). */
    toUserIds: (ids: AppUserId[]) => Promise<Map<AppUserId, string>>;
    toAppUserIds: (userIds: string[]) => Promise<Map<string, AppUserId>>;
    memberName: (userId: string) => string | null;
    rosterIds: () => string[];
    /** Opens the host picker; null = cancelled. Rejects with MINIAPP_BUSY-style error if one is already open. */
    pickFromHost: (c: PickerCandidates, kinds: readonly Miniapps.MentionKind[]) => Promise<MentionChoice | null>;
}

export function createMentionHandlers(d: MentionsDeps): Record<string, (p: Record<string, unknown>) => Promise<unknown>> {
    const visibleChannels = () => linkableChannels(links?.channels(d.serverId), d.serverId);
    const channelLabel = (id: string): { label: string; available: boolean } => {
        const c = visibleChannels().find((x) => x.channel_id.toLowerCase() === id);
        return c ? { label: clip(c.name), available: true } : { label: UNAVAILABLE_CHANNEL_LABEL, available: false };
    };

    return {
        'mentions.resolve': async (p) => {
            const tokens = [...new Set(p.tokens as string[])];
            const memberIds = tokens.filter((x) => Miniapps.mentionKindOf(x) === 'member').map((x) => Miniapps.mentionIdOf(x) as AppUserId);
            const map = memberIds.length ? await d.toUserIds(memberIds) : new Map<AppUserId, string>();
            return tokens.map((token): ResolvedMention => {
                const kind = Miniapps.mentionKindOf(token) as Miniapps.MentionKind;
                const id = Miniapps.mentionIdOf(token) as string;
                const ref = token;
                if (kind === 'channel') return { ref, kind, ...channelLabel(id) };
                const name = d.memberName(map.get(id as AppUserId) ?? '');
                return name ? { ref, kind, label: clip(name), available: true } : { ref, kind, label: UNAVAILABLE_MEMBER_LABEL(), available: false };
            });
        },
        'mentions.pick': async (p) => {
            const kinds = [...new Set(p.kinds as Miniapps.MentionKind[])];
            const candidates: PickerCandidates = { channels: [], members: [] };
            if (kinds.includes('channel')) {
                candidates.channels = visibleChannels()
                    .slice().sort((a, b) => a.position - b.position)
                    .map((c) => ({ token: Miniapps.channelToken(c.channel_id), label: clip(c.name), icon: c.icon_emoji ?? null }));
            }
            if (kinds.includes('member')) {
                const map = await d.toAppUserIds(d.rosterIds().slice(0, 1000));
                candidates.members = [...map.entries()]
                    .map(([uid, appId]) => ({ token: Miniapps.memberToken(appId), label: clip(d.memberName(uid) ?? '') }))
                    .filter((m) => m.label)
                    .sort((a, b) => a.label.localeCompare(b.label));
            }
            return d.pickFromHost(candidates, kinds);
        },
        'mentions.open': async (p) => {
            const token = p.token as string;
            const kind = Miniapps.mentionKindOf(token);
            const id = Miniapps.mentionIdOf(token);
            if (!kind || !id) throw new MiniappError('MINIAPP_BAD_REQUEST', 'not a mention');
            if (kind === 'channel') {
                if (!channelLabel(id).available || !links?.openChannel(d.serverId, id)) throw new MiniappError('MINIAPP_NOT_FOUND', 'that channel is not available');
                return undefined;
            }
            const userId = (await d.toUserIds([id as AppUserId])).get(id as AppUserId);
            if (!userId || !links) throw new MiniappError('MINIAPP_NOT_FOUND', 'that person is not available');
            links.openProfile(userId);
            return undefined;
        },
    };
}
