/**
 * The people listed under a call in the channel list: picture with speaking ring, name, and the mute / deafen / share /
 * camera marks. Five names, then one "N more" row that opens in place.
 *
 * What re-renders when: a row is memoised on plain values, so somebody joining draws one new row and leaves the others
 * alone. Speaking reaches only the ring of that one face (SpeakingRing). The in-call marks and my ping are leaves of their
 * own (LiveMarks, MyPing), because the call reports those several times a minute.
 */
import React, { useCallback, useState, useSyncExternalStore } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { ChevronDown, ChevronUp, PhoneCall } from 'lucide-react';
import { EncryptedAvatar } from '../../EncryptedAvatar';
import { SpeakingRing } from '../../call/SpeakingRing';
import { AnnotationGrantBadge } from '../../call/AnnotationGrantBadge';
import { PingReadout } from '../../call/PingReadout';
import { PresenceRoster } from '../../call/presenceMotion';
import { HoverPlayRow } from '../HoverPlayRow';
import { ParticipantStatusIcons } from '../ParticipantStatusIcons';
import { PT_PREFIX } from '../moveDrag';
import { useCallContextSafe, useCallTelemetrySafe } from '../../../contexts/CallContext';
import { useCallStatsSafe } from '../../../contexts/callTelemetrySlices';
import { getCallMedia, subscribeCallMedia } from '../../../utils/callMediaPresence';
import { isCallParticipantSpeaking, subscribeCallParticipantSpeaking } from '../../../utils/callSpeakingStore';
import { readableNameColor } from '../../../utils/roleColor';
import { roleNameStyle } from '../../../utils/roleStyle';
import { useTheme } from '../../../theme/engine';
import { t } from '../../../i18n';
import { useCallsActions, useCallsData } from './callsListContext';
import { splitPeople } from './callsListModel';
import { TooFarRowMark } from '../../../miniapps/abilities/proximity/ui';

const NAME_COLOR = 'var(--cl-muted)';
/** "N more" opens this many at a time, so a call with a thousand people never draws a thousand rows on one click. */
const MORE_STEP = 50;

/** Drop target around a call, or an empty call channel, while a person is being dragged. `eligible` is false for the call
 *  they are already in and while nobody is dragged. */
export const MoveDropZone: React.FC<{ id: string; eligible: boolean; className?: string; children: React.ReactNode }> = ({ id, eligible, className = '', children }) => {
    const { setNodeRef, isOver } = useDroppable({ id, disabled: !eligible });
    return (
        <div ref={setNodeRef} className={`${className}${eligible ? ` cl-move-dst${isOver ? ' is-over' : ''}` : ''}` || undefined}>
            {children}
            {eligible && isOver && (
                <div className="cl-move-hint" aria-hidden>
                    <PhoneCall className="w-3.5 h-3.5" />
                    <span>{t('Move here')}</span>
                </div>
            )}
        </div>
    );
};

/** Marks of somebody in MY call: live LiveKit state. Alone in its own component, see the header. */
const LiveMarks: React.FC<{ uid: string; mediaKey: string; serverId: string }> = ({ uid, mediaKey, serverId }) => {
    const live = useCallTelemetrySafe();
    const local = useCallContextSafe();
    return (
        <ParticipantStatusIcons
            userId={uid} inThisCall mediaKey={mediaKey} serverId={serverId} iconClass="w-3.5 h-3.5"
            track={live?.participantTrackStates[uid]} meta={live?.participantMetadata[uid]}
            localMuted={local?.localMutedIds.has(uid) ?? false}
            videoHidden={local?.hiddenVideoIds.has(uid) ?? false}
            screenHidden={local?.hiddenScreenShareIds.has(uid) ?? false}
        />
    );
};

const MyPing: React.FC = () => <PingReadout stats={useCallStatsSafe()} />;

interface PersonProps {
    uid: string;
    name: string;
    avatarId: string | null;
    color: string | null;
    secondary: string | null;
    isMe: boolean;
    /** The call they are in; null for a voice channel. */
    callId: string | null;
    /** The LiveKit room a moderator's mute names. */
    roomName: string | null;
    mediaKey: string;
    inMyCall: boolean;
    /** May be dragged to another call: yourself always, others with "Manage call members". */
    draggable: boolean;
    token: string | null;
    serverId: string;
}

const isMenuKey = (e: React.KeyboardEvent) => e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10');

const CallPersonRow = React.memo<PersonProps>(({ uid, name, avatarId, color, secondary, isMe, callId, roomName, mediaKey, inMyCall, draggable, token, serverId }) => {
    const actions = useCallsActions();
    useTheme(); // role colours are fitted to the theme's background
    const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `${PT_PREFIX}${callId ?? 'voice'}:${uid}`, disabled: !draggable || !callId });
    const canDrag = draggable && !!callId;
    const { onPointerDown, onKeyDown: dragKey, ...restListeners } = (canDrag ? listeners ?? {} : {}) as Record<string, (e: unknown) => void>;
    const ns = secondary ? roleNameStyle(color, secondary, NAME_COLOR) : null;
    const person = { uid, name, callId, roomName, inMyCall };
    const openAt = (el: HTMLElement) => { const r = el.getBoundingClientRect(); actions?.openPerson(uid, { x: r.right, y: r.top }); };
    return (
        <div
            ref={setNodeRef}
            {...(canDrag ? attributes : {})}
            {...restListeners}
            role="button"
            tabIndex={0}
            data-call-person={uid}
            className={`cl-callrow-personwrap${canDrag ? ' cl-move-src touch-none select-none' : ''}${isDragging ? ' is-dragging' : ''}`}
            // The channel around this row is draggable too: a pointer that goes down on a person must pick up the person.
            onPointerDown={(e) => { e.stopPropagation(); onPointerDown?.(e); }}
            onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || (e.key === ' ' && !canDrag)) { e.preventDefault(); openAt(e.currentTarget); }
                else if (isMenuKey(e)) {
                    e.preventDefault();
                    const r = e.currentTarget.getBoundingClientRect();
                    actions?.personMenu({ clientX: r.left + 24, clientY: r.bottom }, e.currentTarget, person);
                } else dragKey?.(e);
            }}
        >
            <HoverPlayRow
                className="cl-callrow-person"
                onClick={(e) => { e.stopPropagation(); actions?.openPerson(uid, { x: e.clientX, y: e.clientY }); }}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); actions?.personMenu(e, e.currentTarget as HTMLElement, person); }}
            >
                {(playing) => (<>
                    <SpeakingRing uid={uid} className="cl-callrow-face" glow={4} glowAlpha={0.5}>
                        {(speaking) => (
                            <EncryptedAvatar attachmentId={avatarId} userId={uid} token={token} fallbackSize={9} bypassFriendGate playing={playing} speaking={speaking} className="w-full h-full object-cover" />
                        )}
                    </SpeakingRing>
                    <span className={`cl-callrow-pname ${ns?.className ?? ''}`} style={ns ? ns.style : { color: readableNameColor(color) ?? NAME_COLOR }} title={name}>
                        {isMe ? <><span className="cl-callrow-wide">{t('{displayName} (you)', { displayName: name })}</span><span className="cl-callrow-slim">{name}</span></> : name}
                    </span>
                    <AnnotationGrantBadge identity={uid} size={12} />
                    {inMyCall && <TooFarRowMark identity={uid} />}
                    {isMe && inMyCall && <MyPing />}
                    {inMyCall
                        ? <LiveMarks uid={uid} mediaKey={mediaKey} serverId={serverId} />
                        : <ParticipantStatusIcons userId={uid} inThisCall={false} mediaKey={mediaKey} iconClass="w-3.5 h-3.5" serverId={serverId} />}
                </>)}
            </HoverPlayRow>
        </div>
    );
});
CallPersonRow.displayName = 'CallPersonRow';

/** The first of `ids` who is talking right now, else null. Only that answer changing re-renders the caller. */
function useSpeakerAmong(ids: readonly string[]): string | null {
    const key = ids.join(',');
    const sub = useCallback((l: () => void) => {
        const offs = key ? key.split(',').map(id => subscribeCallParticipantSpeaking(id, l)) : [];
        return () => offs.forEach(off => off());
    }, [key]);
    const get = () => (key ? key.split(',').find(isCallParticipantSpeaking) ?? null : null);
    return useSyncExternalStore(sub, get, () => null);
}

/** "12 more": two faces and the count. Whoever talks in there shows their face with the ring, so a voice always has one. */
const MoreRow: React.FC<{ rest: readonly string[]; avatarOf: (id: string) => string | null; token: string | null; inMyCall: boolean; onOpen: () => void }> = ({ rest, avatarOf, token, inMyCall, onOpen }) => {
    const speaker = useSpeakerAmong(inMyCall ? rest : []);
    const faces = speaker ? [speaker, ...rest.filter(id => id !== speaker).slice(0, 1)] : rest.slice(0, 2);
    return (
        <button
            type="button"
            className="cl-callrow-person cl-callrow-more"
            data-testid="call-people-more"
            aria-label={t('Show {count, plural, one {# more person} other {# more people}} in this call', { count: rest.length })}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); onOpen(); }}
        >
            <span className="cl-callrow-pair" aria-hidden="true">
                {faces.map(id => (
                    <SpeakingRing key={id} uid={id} className="cl-callrow-face" glow={4} glowAlpha={0.5}>
                        <EncryptedAvatar attachmentId={avatarOf(id)} userId={id} token={token} fallbackSize={9} bypassFriendGate className="w-full h-full object-cover" />
                    </SpeakingRing>
                ))}
            </span>
            <span className="cl-callrow-pname">{t('{count} more', { count: rest.length })}</span>
            <ChevronDown size={14} aria-hidden="true" />
        </button>
    );
};

/** Who has a camera or a share on in this call, as one string: the list is re-ordered only when that set changes. */
function useOnAir(mediaKey: string, ids: readonly string[]): (id: string) => boolean {
    const sub = useCallback((l: () => void) => subscribeCallMedia(mediaKey, l), [mediaKey]);
    const sig = useSyncExternalStore(sub, () => ids.filter(id => { const m = getCallMedia(mediaKey, id); return m.camera || m.screen_share; }).join(','), () => '');
    return (id) => sig.length > 0 && sig.split(',').includes(id);
}

export const CallPeople: React.FC<{
    ids: readonly string[];
    callId: string | null;
    roomName: string | null;
    mediaKey: string;
    inMyCall: boolean;
}> = ({ ids, callId, roomName, mediaKey, inMyCall }) => {
    const data = useCallsData();
    const [steps, setSteps] = useState(0);
    const onAir = useOnAir(mediaKey, ids);
    if (!data) return null;
    const folded = splitPeople(ids, data.userId, onAir, false);
    const shown = steps ? [...folded.shown, ...folded.rest.slice(0, steps * MORE_STEP)] : folded.shown;
    const rest = steps ? folded.rest.slice(steps * MORE_STEP) : folded.rest;
    const avatarOf = (id: string) => data.members.get(id)?.avatar_url ?? null;
    return (
        <>
            {/* A new key per step: opening "N more" just shows the rows; only real joins and leaves are animated. */}
            <PresenceRoster
                key={steps}
                ids={shown}
                rowClassName="w-full"
                renderRow={(uid) => {
                    const m = data.members.get(uid);
                    const isMe = uid === data.userId;
                    return (
                        <CallPersonRow
                            uid={uid} name={m?.nickname || m?.username || t('Unknown User')} avatarId={m?.avatar_url ?? null}
                            color={data.roleColors[uid] ?? null} secondary={data.roleDecor[uid]?.secondary ?? null}
                            isMe={isMe} callId={callId} roomName={roomName} mediaKey={mediaKey} inMyCall={inMyCall}
                            draggable={isMe || data.canMoveMembers} token={data.token} serverId={data.serverId}
                        />
                    );
                }}
            />
            {rest.length > 0 && <MoreRow rest={rest} avatarOf={avatarOf} token={data.token} inMyCall={inMyCall} onOpen={() => setSteps(s => s + 1)} />}
            {steps > 0 && rest.length === 0 && folded.rest.length > 0 && (
                <button type="button" className="cl-callrow-person cl-callrow-more" data-testid="call-people-less" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); setSteps(0); }}>
                    <span className="cl-callrow-pname">{t('Show less')}</span>
                    <ChevronUp size={14} aria-hidden="true" />
                </button>
            )}
        </>
    );
};

/** The person under the pointer while they are dragged to another call (drawn by the list's drag overlay). */
export const MovingPersonChip: React.FC = () => {
    const data = useCallsData();
    useTheme();
    const uid = data?.moving?.userId;
    if (!data || !uid) return null;
    const m = data.members.get(uid);
    const color = data.roleColors[uid] ?? null, secondary = data.roleDecor[uid]?.secondary ?? null;
    const ns = secondary ? roleNameStyle(color, secondary, 'var(--cl-text)') : null;
    return (
        <div className="cl-move-chip">
            <div className="cl-move-chip-av">
                <EncryptedAvatar attachmentId={m?.avatar_url ?? null} userId={uid} token={data.token} fallbackSize={13} bypassFriendGate disableClickProfile className="w-full h-full object-cover" />
            </div>
            <span className={`cl-move-chip-name ${ns?.className ?? ''}`} style={ns ? ns.style : { color: readableNameColor(color) ?? 'var(--cl-text)' }}>
                {m?.nickname || m?.username || t('Unknown User')}
            </span>
        </div>
    );
};
