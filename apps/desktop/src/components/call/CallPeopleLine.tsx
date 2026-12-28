import React from 'react';
import ReactDOM from 'react-dom';
import { Track, type Participant } from 'livekit-client';
import { Headphones, MicOff } from 'lucide-react';
import { EncryptedAvatar } from '../EncryptedAvatar';
import { PopoverMenu, calcPopoverPos } from './PopoverMenu';
import { BotPopoverMenu, useBotCard } from './BotVoice';
import { usePersistentVolume, usePersistentNsEnabled, useParticipantMetadata, useIsMicMuted } from './VideoTile';
import { useDismissOnOutsideClick } from '../../hooks/useDismissOnOutsideClick';
import { useContextMenu } from '../../hooks/useContextMenu';
import { useOpenProfile } from '../../contexts/ProfileOpenContext';
import { useCallServerCtx } from '../../contexts/CallServerCtx';
import { useCallPersonalization } from '../../utils/callPersonalizationStore';
import { speakingShadow } from '../../utils/callPersonalizationStyle';
import { isCallParticipantSpeaking, subscribeCallParticipantSpeaking, useIsCallParticipantSpeaking } from '../../utils/callSpeakingStore';
import { peopleInLine } from '../../utils/peopleInLine';
import { t } from '../../i18n';

/** What a person's menu needs from the call (the same as call/ParticipantCard gets). */
export interface PersonMenuProps {
    localMutedParticipantIds: Set<string>;
    onToggleLocalMute: (identity: string, muted: boolean) => void;
    hiddenVideoIds: Set<string>;
    hiddenScreenShareIds: Set<string>;
    onHideVideoChange: (identity: string, hide: boolean) => void;
    onHideScreenShareChange: (identity: string, hide: boolean) => void;
    canServerMute?: boolean;
    onServerMuteTrack?: (targetUserId: string, trackType: 'audio' | 'video' | 'screenshare' | 'deafen', muted: boolean) => void;
}

interface LineProps extends PersonMenuProps {
    /** Everybody in the call without a camera tile, this member first. */
    people: Participant[];
    /** Who talked last comes first; used when not everybody fits. */
    promote: (list: Participant[]) => Participant[];
    localIdentity: string | undefined;
    token: string;
    localAvatarUrl?: string;
    remoteAvatarUrl?: string;
    isGroup?: boolean;
    fallbackAvatars?: Record<string, string>;
    /** No video above it: the line has the room to itself, and says the names when they all fit. */
    alone: boolean;
    ringingElement?: React.ReactNode;
}

type At = { top: number; left: number };

/** Volume, mute, hide, moderation: the menu of the person's row, for somebody in the line. */
const PersonMenu: React.FC<PersonMenuProps & { p: Participant; at: At; localIdentity: string | undefined; onClose: () => void }> = ({ p, at, localIdentity, onClose, ...c }) => {
    const id = p.identity;
    const ref = React.useRef<HTMLDivElement>(null);
    const bot = useBotCard(p);
    const meta = useParticipantMetadata(p);
    const [volume, setVolume] = usePersistentVolume(id, 'mic');
    const [nsEnabled, setNsEnabled] = usePersistentNsEnabled(id);
    useDismissOnOutsideClick(ref, true, onClose);
    React.useEffect(() => {
        window.addEventListener('close-all-popovers', onClose);
        return () => window.removeEventListener('close-all-popovers', onClose);
    }, [onClose]);
    const moderate = (kind: 'audio' | 'video' | 'screenshare' | 'deafen') => (c.onServerMuteTrack ? (on: boolean) => { c.onServerMuteTrack!(id, kind, on); onClose(); } : undefined);
    return ReactDOM.createPortal(bot
        ? <BotPopoverMenu bot={bot} volume={volume} onVolumeChange={setVolume} popoverRef={ref} style={at} onClose={onClose} />
        : (
            <PopoverMenu
                displayName={p.name || t('Unknown')}
                volume={volume}
                isLocalMuted={c.localMutedParticipantIds.has(id)}
                hasVideo={p.getTrackPublication(Track.Source.Camera) !== undefined}
                isVideoHidden={c.hiddenVideoIds.has(id)}
                hasScreenShare={p.getTrackPublication(Track.Source.ScreenShare) !== undefined}
                isScreenShareHidden={c.hiddenScreenShareIds.has(id)}
                onVolumeChange={setVolume}
                onMuteChange={(v) => c.onToggleLocalMute(id, v)}
                nsEnabled={nsEnabled}
                onNsEnabledChange={setNsEnabled}
                onHideVideoChange={(v) => c.onHideVideoChange(id, v)}
                onHideScreenShareChange={(v) => c.onHideScreenShareChange(id, v)}
                popoverRef={ref}
                onClose={onClose}
                style={at}
                userId={id}
                onViewProfile={onClose}
                localIdentity={localIdentity}
                onRevokeAnnotation={onClose}
                canServerMute={c.canServerMute}
                serverMutedAudio={meta?.server_muted_audio === true}
                serverMutedVideo={meta?.server_muted_video === true}
                serverMutedScreenShare={meta?.server_muted_screenshare === true}
                serverDeafened={meta?.server_deafened === true}
                onServerMuteAudio={moderate('audio')}
                onServerMuteVideo={moderate('video')}
                onServerMuteScreenShare={moderate('screenshare')}
                onServerDeafen={moderate('deafen')}
            />
        ), document.body);
};

/** Who of `ids` is talking (the first of them), or null. */
function useOneSpeaking(ids: readonly string[]): string | null {
    const key = ids.join('\n');
    const sub = React.useCallback((l: () => void) => {
        const off = key ? key.split('\n').map(id => subscribeCallParticipantSpeaking(id, l)) : [];
        return () => off.forEach(f => f());
    }, [key]);
    return React.useSyncExternalStore(sub, () => ids.find(isCallParticipantSpeaking) ?? null, () => null);
}

const Person: React.FC<{
    p: Participant; self: boolean; locallyMuted: boolean; avatarId?: string; token: string; named: boolean;
    onOpen: (e: React.MouseEvent<HTMLButtonElement>) => void;
}> = ({ p, self, locallyMuted, avatarId, token, named, onOpen }) => {
    const bot = useBotCard(p);
    const meta = useParticipantMetadata(p);
    const micOff = useIsMicMuted(p);
    const { ring_color } = useCallPersonalization(p.identity);
    const deafened = meta?.deafened === true || meta?.server_deafened === true;
    const muted = micOff || meta?.server_muted_audio === true;
    const quiet = bot ? bot.muted : locallyMuted;
    const talks = useIsCallParticipantSpeaking(p.identity) && !muted && !quiet;
    const name = bot?.name ?? (p.name || t('Unknown'));
    const who = self ? t('{displayName} (you)', { displayName: name }) : name;
    const label = deafened ? t('{name}, deafened', { name: who }) : muted ? t('{name}, muted', { name: who }) : quiet ? t('{name}, muted for you', { name: who }) : who;
    return (
        <button type="button" className="cl-peopleline-person" title={label} aria-label={label} aria-haspopup={self ? 'dialog' : 'menu'} onClick={onOpen} onContextMenu={onOpen}>
            <span className="cl-peopleline-face" data-talks={talks ? '' : undefined} style={talks ? { boxShadow: speakingShadow(ring_color, { glow: 6, alpha: 0.5 }) } : undefined}>
                <EncryptedAvatar attachmentId={avatarId ?? null} userId={p.identity} token={token} fallbackSize={13} bypassFriendGate speaking={talks} className="w-full h-full object-cover" />
            </span>
            {(deafened || muted || quiet) && (
                <span className={`cl-peopleline-mark${deafened || muted ? ' bg-red-500 text-pure-white' : ''}`} data-soft={!deafened && !muted ? '' : undefined} aria-hidden="true">{deafened ? <Headphones size={9} /> : <MicOff size={9} />}</span>
            )}
            {named && <span className="cl-peopleline-name" aria-hidden="true">{name}</span>}
        </button>
    );
};

/**
 * The people in the call who are not on camera, as one line of pictures: where a chat window leaves too little room for the
 * list of them (hooks/useTileFit). Only pictures and menus: their sound stays with the cards and rows of the usual list,
 * which are still there under it, so going to and fro between the two never interrupts anybody.
 */
export const CallPeopleLine: React.FC<LineProps> = ({ people, promote, localIdentity, token, localAvatarUrl, remoteAvatarUrl, isGroup, fallbackAvatars, alone, ringingElement, ...menu }) => {
    const [width, setWidth] = React.useState(0);
    const [open, setOpen] = React.useState<{ id: string; at: At } | null>(null);
    const more = useContextMenu();
    const openProfile = useOpenProfile();
    const server = useCallServerCtx();
    const box = React.useCallback((el: HTMLDivElement | null) => {
        if (!el) return;
        const ro = new ResizeObserver(() => setWidth(el.clientWidth));
        ro.observe(el);
        setWidth(el.clientWidth);
        return () => ro.disconnect();
    }, []);
    const { shown, hidden, named } = peopleInLine(people, width, alone && !ringingElement, promote);
    const hiddenTalks = useOneSpeaking(hidden.map(p => p.identity));
    const { ring_color } = useCallPersonalization(hiddenTalks ?? '');
    const nameOf = (p: Participant) => p.name || t('Unknown');
    const show = (p: Participant, rect: DOMRect) => {
        if (p.identity === localIdentity) {
            openProfile?.(p.identity, { x: rect.left, y: rect.bottom }, server ? { roleIds: [], roles: [], serverId: server.serverId, canSetNickname: server.canChangeOwnNick } : undefined);
            return;
        }
        window.dispatchEvent(new Event('close-all-popovers'));
        setOpen({ id: p.identity, at: calcPopoverPos(rect) });
    };
    const opened = open && people.find(p => p.identity === open.id);
    const close = React.useCallback(() => setOpen(null), []);
    if (!people.length && !ringingElement) return null;
    return (
        <div className="cl-peopleline" ref={box} role="group" aria-label={alone ? t('People in the call') : t('In the call without video')} data-named={named ? '' : undefined}>
            {shown.map(p => (
                <Person
                    key={p.identity}
                    p={p}
                    self={p.identity === localIdentity}
                    locallyMuted={menu.localMutedParticipantIds.has(p.identity)}
                    avatarId={(p.identity === localIdentity ? localAvatarUrl : undefined) ?? fallbackAvatars?.[p.identity] ?? (isGroup ? undefined : remoteAvatarUrl)}
                    token={token}
                    named={named}
                    onOpen={(e) => { e.preventDefault(); e.stopPropagation(); show(p, e.currentTarget.getBoundingClientRect()); }}
                />
            ))}
            {hidden.length > 0 && (
                <button
                    type="button"
                    className="cl-peopleline-person cl-peopleline-more"
                    title={hidden.map(nameOf).join(', ')}
                    aria-label={t('{count} more in the call: {names}', { count: hidden.length, names: hidden.map(nameOf).join(', ') })}
                    aria-haspopup="menu"
                    onClick={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        more.open({ clientX: rect.left, clientY: rect.bottom + 6 }, hidden.map(p => ({ label: nameOf(p), onSelect: () => show(p, rect) })), t('In the call'));
                    }}
                >
                    <span className="cl-peopleline-face" data-talks={hiddenTalks ? '' : undefined} style={hiddenTalks ? { boxShadow: speakingShadow(ring_color, { glow: 6, alpha: 0.5 }) } : undefined}>{`+${hidden.length}`}</span>
                </button>
            )}
            {ringingElement}
            {more.menu}
            {opened && open && <PersonMenu key={open.id} p={opened} at={open.at} localIdentity={localIdentity} onClose={close} {...menu} />}
        </div>
    );
};
