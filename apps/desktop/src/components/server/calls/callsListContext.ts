/**
 * What the call rows of the channel list read, and what they can do.
 *
 * ServerCallsHost (ServerContextPanel section="calls") wraps the whole channel list and provides these. Five contexts,
 * split by how often each changes, so a change reaches only the rows that draw it:
 *   live      who is in which call. Changes when somebody joins or leaves; a row picks its own channel out of it, so a join
 *             redraws one room, not fifty.
 *   data      everything else a row draws: names, colours, permissions, my own call. Hardly ever changes.
 *   actions   functions. Never changes, so a memoised row keeps its props.
 *   cooldown  seconds until a call may start again. Ticks once a second while it runs, read by one small leaf.
 *   summary   per channel: how many calls run, and whether one is mine. The LIST reads this one (folder counts, which row
 *             stays in a folded category). It keeps its identity while people come and go inside running calls.
 *
 * Speaking is in none of them (utils/callSpeakingStore, one subscription per face), nor is the in-call telemetry (mute,
 * camera, share, ping): the leaves in CallPeople.tsx read that. So talking never redraws a row, let alone the list.
 */
import { createContext, useContext } from 'react';
import type React from 'react';
import type { ChannelInfo, HuddleCallInfo } from '../../../hooks/useServers';
import type { MemberRoleDecor } from '../../../utils/roleStyle';
import type { ParsedParticipantDrag } from '../moveDrag';

/** The fields of a server member a call row draws. */
export interface CallMember { user_id: string; username: string; nickname?: string | null; avatar_url?: string | null }

/** My call's encryption, known only for a room this device holds a key for. null = say nothing. */
export type CallEncryption = 'connecting' | 'connected' | 'mixed' | null;

export interface CallsLive {
    /** Running calls per Calls channel, oldest first. A channel's array keeps its identity until ITS calls change. */
    calls: Record<string, HuddleCallInfo[]>;
    /** Who is in each (legacy) voice channel. */
    voice: Record<string, string[]>;
    /** What each call is called for this viewer (a shared game can take the title over). */
    titles: Record<string, string>;
}

export interface CallsListData {
    serverId: string;
    token: string | null;
    userId: string | null;
    myCallId: string | null;
    myVoiceChannelId: string | null;
    encryption: CallEncryption;
    members: ReadonlyMap<string, CallMember>;
    roleColors: Record<string, string | null>;
    roleDecor: Record<string, MemberRoleDecor>;
    canManage: boolean;
    canMoveMembers: boolean;
    /** A call was started a moment ago; none may start or be joined until it runs out. */
    cooling: boolean;
    canConnect: (channelId: string) => boolean;
    canStart: (channelId: string) => boolean;
    isJoinOnly: (channelId: string) => boolean;
    /** The person being dragged to another call. */
    moving: ParsedParticipantDrag | null;
    /** The call somebody was just moved into (a short pulse). */
    landedCallId: string | null;
}

/** Where a menu opens: a real right-click, or a spot (keyboard, the row's own button). */
export type MenuAt = React.MouseEvent | { clientX: number; clientY: number };

/** One person as a call row shows them. `callId` null = a voice channel. */
export interface CallPersonRef { uid: string; name: string; callId: string | null; roomName: string | null; inMyCall: boolean }

export interface CallsListActions {
    start: (ch: ChannelInfo) => void;
    join: (ch: ChannelInfo, call: HuddleCallInfo) => void;
    /** Join a voice channel, or leave it when you are in it. */
    toggleVoice: (ch: ChannelInfo) => void;
    /** Say why a call cannot be joined or started. */
    explain: (message: string) => void;
    callMenu: (at: MenuAt, ch: ChannelInfo, call: HuddleCallInfo) => void;
    openPerson: (uid: string, pos: { x: number; y: number }) => void;
    /** `row` is where the in-call volume card hangs. */
    personMenu: (at: MenuAt, row: HTMLElement, person: CallPersonRef) => void;
    /** What the channel's own right-click menu gets for a call: start or join, leave, rename. */
    channelMenuItems: (ch: ChannelInfo) => import('../../primitives/ContextMenu').ContextMenuItem[];
    /** A person's row was picked up / let go over a drop target (moveDrag ids). */
    personDragStart: (p: ParsedParticipantDrag) => void;
    personDragEnd: (p: ParsedParticipantDrag, overId: string | null) => void;
}

export interface CallSummary { live: number; people: number; mine: boolean }
export type CallSummaries = Readonly<Record<string, CallSummary>>;

export const CallsDataContext = createContext<CallsListData | null>(null);
export const CallsLiveContext = createContext<CallsLive>({ calls: {}, voice: {}, titles: {} });
export const CallsActionsContext = createContext<CallsListActions | null>(null);
export const CallsCooldownContext = createContext(0);
export const CallsSummaryContext = createContext<CallSummaries>({});

export const useCallsData = () => useContext(CallsDataContext);
export const useCallsLive = () => useContext(CallsLiveContext);
export const useCallsActions = () => useContext(CallsActionsContext);
export const useCallsCooldown = () => useContext(CallsCooldownContext);
export const useCallSummaries = () => useContext(CallsSummaryContext);
