/**
 * happeningNow — the rows of the "Happening now" block at the top of a
 * server's channel list: one row per live call. The channel list passes
 * `serverId`, so it lists ONLY the open server's calls (owner 2026-12-13: a
 * call in another server must never show at the top of this one). Without
 * `serverId` it lists every server you can see (the phone apps' list,
 * cipherline-native core/cl-ffi/src/srv_calls.rs `happening_now`).
 *
 * Built from the same two WS-driven maps the Home deck's "Happening now" tile
 * and the server rail badge use (`voiceParticipants`, `huddleCalls`); both are
 * already filtered by the server to channels the viewer can see, so a call
 * you cannot see is simply absent (see utils/serverCallPresence.ts). A call
 * whose channel or server is not in the given lists is dropped (fail closed),
 * the same rule as the Home tile.
 *
 * "Am I in it" uses utils/homeActiveCalls.isLocalCallRow (voice by CHANNEL id,
 * a Calls-channel call by CALL id), the join gate utils/voiceJoinGate, and the
 * ordering utils/homeCallsList (mine first, then friends, size, recency).
 */
import type { ChannelInfo, HuddleCallInfo, ServerInfo } from '../hooks/useServers';
import { isLocalCallRow, type HomeCallRow, type LocalCallSession } from './homeActiveCalls';
import { canJoinVoice } from './voiceJoinGate';
import type { RankableCall } from './homeCallsList';
import type { CallTitleOf } from './callNaming';

export type HappeningNowAction = 'return' | 'join' | 'full' | 'none';

export interface HappeningNowCall extends RankableCall {
    key: string;
    /** The call's title as its card shows it (a Calls channel can host several), or the voice channel's name. */
    name: string;
    /** The name the server has: what a join is given, never a game title. */
    storedName: string;
    participantIds: string[];
    startedAt: number | null;
    row: HomeCallRow;
    channel: ChannelInfo;
    serverId: string;
    serverName: string;
    /** What the row's button does: Return (your call), Join, Full (disabled), or no button
     *  (you may see the call but not CONNECT to it). */
    action: HappeningNowAction;
}

/** Full = the channel has a member limit and the call has reached it. Never "full" for your own call. */
export function isCallFull(channel: Pick<ChannelInfo, 'member_limit'>, participants: number): boolean {
    const limit = channel.member_limit;
    return typeof limit === 'number' && limit > 0 && participants >= limit;
}

export function happeningNowAction(mine: boolean, full: boolean, canJoin: boolean): HappeningNowAction {
    if (mine) return 'return';
    if (!canJoin) return 'none';
    return full ? 'full' : 'join';
}

export function buildHappeningNow(input: {
    voiceParticipants: Readonly<Record<string, readonly string[]>>;
    huddleCalls: Readonly<Record<string, readonly HuddleCallInfo[]>>;
    channels: readonly ChannelInfo[];
    servers: readonly Pick<ServerInfo, 'server_id' | 'name'>[];
    session: LocalCallSession | null | undefined;
    /** Only this server's calls (the open server's channel list). */
    serverId?: string | null;
    callTitle?: CallTitleOf;
}): HappeningNowCall[] {
    const byId = new Map(input.channels.map(c => [c.channel_id, c]));
    const serverById = new Map(input.servers.map(s => [s.server_id, s]));
    const out: HappeningNowCall[] = [];

    const push = (channel: ChannelInfo | undefined, make: (channel: ChannelInfo, server: Pick<ServerInfo, 'server_id' | 'name'>) => Omit<HappeningNowCall, 'action' | 'channel' | 'serverId' | 'serverName'>) => {
        if (!channel) return;
        if (input.serverId && channel.server_id !== input.serverId) return;
        const server = serverById.get(channel.server_id);
        if (!server) return;
        const base = make(channel, server);
        const mine = isLocalCallRow(base.row, input.session);
        out.push({
            ...base,
            channel,
            serverId: server.server_id,
            serverName: server.name,
            action: happeningNowAction(mine, isCallFull(channel, base.participantIds.length), canJoinVoice(channel)),
        });
    };

    for (const [channelId, uids] of Object.entries(input.voiceParticipants)) {
        if (!uids || uids.length === 0) continue;
        const channel = byId.get(channelId);
        if (channel && channel.kind !== 'voice') continue;
        push(channel, (ch) => ({
            key: `voice-${channelId}`, name: ch.name, storedName: ch.name, participantIds: [...uids], startedAt: null,
            row: { kind: 'voice', channelId },
        }));
    }
    for (const [huddleId, calls] of Object.entries(input.huddleCalls)) {
        for (const c of calls ?? []) {
            if (c.participants.length === 0) continue;
            const started = Date.parse(c.spawned_at);
            push(byId.get(huddleId), (ch) => ({
                key: `huddle-${c.call_id}`, storedName: c.name || ch.name, participantIds: [...c.participants],
                name: input.callTitle?.(ch, c.name || ch.name, c.participants) ?? (c.name || ch.name),
                startedAt: Number.isFinite(started) ? started : null,
                row: { kind: 'huddle', callId: c.call_id, channelId: huddleId },
            }));
        }
    }
    return out;
}
