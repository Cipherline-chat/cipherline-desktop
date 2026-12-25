/**
 * Where an invite can go (contract §19.4), built from what the client already holds: the channel the member is in,
 * people they can message (friends and existing direct messages), group chats, this server's channels they can post
 * in (the app's own chat last), then the channels of their other servers. Pure, so the dialog only draws it.
 */
import { isSlowmodeExempt, slowmodeSecondsOf } from '../../utils/channelModeration';
import { canViewChannel, type LinkableChannel } from '../../utils/channelRefs';
import type { MentionsLinks, ServerIconRef } from '../mentions/host';
import { canSend, cardTargets, channelHere, type CardDialog } from './postDialogState';

export type InviteSection = 'here' | 'people' | 'groups' | 'server' | 'others';
export const INVITE_SECTIONS: readonly InviteSection[] = ['here', 'people', 'groups', 'server', 'others'];
/** Rows drawn per section; past this the member types to find the rest (a list of thousands stays fast). */
export const INVITE_SECTION_CAP = 30;

export type InviteTarget = { key: string; section: InviteSection; name: string } & (
    | { kind: 'channel'; serverId: string; serverName: string; serverIcon: ServerIconRef | null; channelId: string }
    | { kind: 'app'; serverId: string; serverName: string; serverIcon: ServerIconRef | null; channelId: string }
    | { kind: 'person'; userId: string | null; conversationId: string | null; avatarId: string | null; friend: boolean }
    | { kind: 'group'; conversationId: string; avatarId: string | null }
);

export function inviteTargets(links: MentionsLinks | null, open: Pick<CardDialog, 'serverId' | 'appChannelId' | 'appName'>): InviteTarget[] {
    const { serverId } = open;
    const servers = links?.servers?.() ?? [];
    const own = servers.find(s => s.serverId === serverId);
    const serverName = own?.name ?? '';
    const serverIcon = own?.icon ?? null;
    const chans = cardTargets(links?.channels(serverId) ?? [], serverId, open.appChannelId, open.appName);
    const here = channelHere(serverId);
    const channel = (c: { id: string; name: string; app: boolean }): InviteTarget => ({
        key: `c:${c.id}`, section: c.id === here && !c.app ? 'here' : 'server', kind: c.app ? 'app' : 'channel', name: c.name, serverId, serverName, serverIcon, channelId: c.id,
    });

    // DMs and group chats only where this client can send a card into one.
    const convs = links?.sendToConversation ? links.conversations?.() ?? [] : [];
    const friends = links?.sendToConversation ? links.friends?.() ?? [] : [];
    const friendById = new Map(friends.map(f => [f.userId, f]));
    const messaged = new Set<string>();
    const people: InviteTarget[] = [];
    const groups: InviteTarget[] = [];
    for (const c of convs) {
        if (c.group) { groups.push({ key: `g:${c.id}`, section: 'groups', kind: 'group', name: c.title, conversationId: c.id, avatarId: c.avatarId ?? null }); continue; }
        const f = c.otherUserId ? friendById.get(c.otherUserId) : undefined;
        if (c.otherUserId) messaged.add(c.otherUserId);
        people.push({ key: `d:${c.id}`, section: 'people', kind: 'person', name: f?.name || c.title, userId: c.otherUserId ?? null, conversationId: c.id, avatarId: f?.avatarId ?? c.avatarId ?? null, friend: !!f });
    }
    // Friends never messaged: the conversation is made when Send is pressed.
    if (links?.ensureDm) {
        for (const f of [...friends].filter(x => !messaged.has(x.userId)).sort((a, b) => a.name.localeCompare(b.name))) {
            people.push({ key: `f:${f.userId}`, section: 'people', kind: 'person', name: f.name, userId: f.userId, conversationId: null, avatarId: f.avatarId, friend: true });
        }
    }

    const others: InviteTarget[] = [];
    for (const s of servers) {
        if (s.serverId === serverId) continue;
        const list = (links?.channels(s.serverId) ?? [])
            .filter((c: LinkableChannel) => c.server_id === s.serverId && c.kind === 'text' && canViewChannel(c) && canSend(c))
            .slice().sort((a, b) => a.position - b.position);
        for (const c of list) others.push({ key: `c:${c.channel_id}`, section: 'others', kind: 'channel', name: c.name, serverId: s.serverId, serverName: s.name, serverIcon: s.icon ?? null, channelId: c.channel_id });
    }

    const mine = chans.map(channel);
    return [...mine.filter(t => t.section === 'here'), ...people, ...groups, ...mine.filter(t => t.section === 'server'), ...others];
}

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

export interface InviteSectionRows { section: InviteSection; rows: InviteTarget[]; more: number }

/** The sections that have a match, each cut to `cap` rows. A channel also matches by its server's name. */
export function inviteSections(all: readonly InviteTarget[], query: string, cap = INVITE_SECTION_CAP): InviteSectionRows[] {
    const q = fold(query.trim().replace(/^[#@]/, ''));
    const hits = q ? all.filter(t => fold(t.name).includes(q) || ('serverName' in t && fold(t.serverName).includes(q))) : all;
    return INVITE_SECTIONS.flatMap(section => {
        const rows = hits.filter(t => t.section === section);
        return rows.length ? [{ section, rows: rows.slice(0, cap), more: Math.max(0, rows.length - cap) }] : [];
    });
}

/** Slow mode takes one message at a time from this member there: the card goes, words with it can not. */
export function oneAtATime(links: MentionsLinks | null, to: InviteTarget): boolean {
    if (to.kind !== 'channel' && to.kind !== 'app') return false;
    const c = links?.channels(to.serverId)?.find(x => x.channel_id === to.channelId);
    return slowmodeSecondsOf(c) > 0 && !isSlowmodeExempt(c?.my_permissions);
}
