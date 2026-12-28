import { useViewWindow } from '../../contexts/ViewWindowContext';
import React from 'react';
import ReactDOM from 'react-dom';
import { Track, Participant } from 'livekit-client';
import { MicOff, Headphones, HeadphoneOff, Video, VideoOff, Monitor, MonitorOff } from 'lucide-react';
import { EncryptedAvatar } from '../EncryptedAvatar';
import { PopoverMenu, SelfStreamMenu, calcPopoverPos } from './PopoverMenu';
import { AppTag } from '../apps/AppIdentity';
import { BotPopoverMenu, useBotCard } from './BotVoice';
import { AnnotationGrantBadge } from './AnnotationGrantBadge';
import { PingReadout } from './PingReadout';
import type { CallStats } from '../../hooks/useCallStats';
import { useCallStatsSafe } from '../../contexts/callTelemetrySlices';
import { usePersistentVolume, usePersistentNsEnabled, useParticipantMetadata, useFastIsSpeaking, useParticipantTrackState, useIsMicMuted } from './VideoTile';
import { useCallPersonalization } from '../../utils/callPersonalizationStore';
import { speakingShadow } from '../../utils/callPersonalizationStyle';
import { useParticipantAudio } from '../../hooks/useParticipantAudio';
import { TooFarMark, useTooFar } from '../../miniapps/abilities/proximity/ui';
import { useDismissOnOutsideClick } from '../../hooks/useDismissOnOutsideClick';
import { useOpenProfile } from '../../contexts/ProfileOpenContext';
import { useCallServerCtx } from '../../contexts/CallServerCtx';
import { useVoiceModerationTitles } from '../../utils/serverVoiceModeration';
import { TileNamePill } from './TileCornerChrome';
import { tileCornerInsets, tileChromeSlots } from './videoRectChrome';
import { tileMetrics } from './participantTileMetrics';
import { callNameInk } from './callNameInk';
import { useTheme } from '../../theme/engine';
// Server-moderation flags are derived inline below from useParticipantMetadata
// (the LiveKit-event-subscribed source) so we don't import the string-input
// parseParticipantMetadata helper here.

export interface ParticipantCardProps {
    p: Participant;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    localParticipant: any;
    token: string;
    localAvatarUrl?: string;
    remoteAvatarUrl?: string;
    isLocalDeafened: boolean;
    compact: boolean;
    isLocalMuted: boolean;
    onToggleLocalMute: (v: boolean) => void;
    isGroup?: boolean;
    fallbackAvatars?: Record<string, string>;
    isHiddenVideo?: boolean;
    isHiddenScreenShare?: boolean;
    onHideVideoChange?: (v: boolean) => void;
    onHideScreenShareChange?: (v: boolean) => void;
    /** Size override: 'tiny' for audio-only strip, 'large' for fullscreen bottom row,
     *  'row' for voice-channel list view (horizontal avatar + name row). */
    sizeMode?: 'tiny' | 'normal' | 'large' | 'row';
    /** Hex colour from the participant's highest-priority server role, or undefined. */
    roleColor?: string;
    /** Gradient end colour of that role (secondary), or undefined for a solid name. */
    roleSecondary?: string;
    /** True if the local user has the MUTE_MEMBERS server permission and may
     *  server-mute this participant's call tracks. Never shown on self. */
    canServerMute?: boolean;
    /** Called when the moderator toggles a server-side moderation action from
     *  the popover. `trackType` extends to 'deafen' which is a participant-level
     *  flag (force-mutes mic + sets metadata.server_deafened for client honor). */
    onServerMuteTrack?: (targetUserId: string, trackType: 'audio' | 'video' | 'screenshare' | 'deafen', muted: boolean) => void;
    /** Show the local user's ping + signal bars to the right of their name.
     *  Only passed in server/voice-channel calls (noRinging mode). */
    showLocalPing?: boolean;
    /**
     * Render as a TILE that fills its parent cell, with the name in the
     * top-right corner instead of stacked underneath the avatar.
     *
     * Set by FullscreenOverlay for its grid / people cells, where this card IS
     * a tile — a `bg-cl-abyss border rounded-xl` box sitting in the same grid
     * as the VideoTiles beside it. The owner asked for the name in the tile's
     * top-right corner on BOTH a live video tile and a black camera-off one
     * (their screenshot circled the same two corners on each), and in
     * fullscreen the camera-off tile IS this component: FullscreenOverlay's
     * collection pass drops a participant whose camera is muted, unpublished
     * or locally hidden out of `stage` and into `audioOnly`, so they render
     * here rather than as a VideoTile.
     *
     * Deliberately opt-in, not the default. Everywhere else this card renders
     * (the sidebar's centred tile grid, the fullscreen strip) it is a
     * shrink-wrapped avatar+label column with no tile box of its own — there
     * are no corners to anchor to, and a pill at the "top-right" of a
     * ~50px-wide strip thumbnail would be narrower than the name it holds.
     * See the corner-chrome block below.
     */
    cornerChrome?: boolean;
}

export const ParticipantCard = ({
    p, localParticipant, token, localAvatarUrl, remoteAvatarUrl, isLocalDeafened, compact, isLocalMuted: isLocalMutedProp, onToggleLocalMute, isGroup, fallbackAvatars,
    isHiddenVideo, isHiddenScreenShare, onHideVideoChange, onHideScreenShareChange, sizeMode, roleColor, roleSecondary,
    canServerMute, onServerMuteTrack, showLocalPing = false, cornerChrome = false,
}: ParticipantCardProps) => {
    const isSpeaking = useFastIsSpeaking(p);
    // A voice bot is a card like a member's (with the BOT tag); its mute is the bot mute.
    const bot = useBotCard(p);
    const isLocalMuted = bot ? bot.muted : isLocalMutedProp;
    const isLocal = p.identity === localParticipant?.identity;
    // Never show the raw user_id (p.identity is the user_id). If the LiveKit
    // token wasn't issued with a display name, fall through to "Unknown" —
    // typically this only happens for unauthenticated/agent participants.
    const displayName = p.name || 'Unknown';
    const meta = useParticipantMetadata(p);
    // Drives the hidden-track badge gating below — re-renders this component
    // when the participant publishes/unpublishes/mutes/unmutes their tracks
    // so the badges stop showing the moment the underlying track goes away.
    const { hasActiveCamera, hasActiveScreenShare } = useParticipantTrackState(p);
    // Stats only — the full telemetry context also changes on every speaking
    // transition in the call, which re-rendered every card for nothing.
    const callStats = useCallStatsSafe();
    let metaAvatar = meta?.avatar_url;
    if (!metaAvatar && fallbackAvatars) metaAvatar = fallbackAvatars[p.identity];

    const avatarToUse = metaAvatar || (isLocal ? localAvatarUrl : (isGroup ? undefined : remoteAvatarUrl));

    const [showPopover, setShowPopover] = React.useState(false);
    const [popoverPos, setPopoverPos] = React.useState({ top: 0, left: 0 });
    const [volume, setVolume] = usePersistentVolume(p.identity, 'mic');
    const [nsEnabled, setNsEnabled] = usePersistentNsEnabled(p.identity);
    const popoverRef = React.useRef<HTMLDivElement>(null);
    const buttonRef = React.useRef<HTMLButtonElement>(null);
    const view = useViewWindow();

    // Audio management
    useParticipantAudio(p, localParticipant?.identity, {
        volume,
        isLocalMuted,
        isLocalDeafened,
        nsEnabled,
    });

    // Apps: proximity has turned this person down to nothing (miniapps/abilities/proximity). Their camera tile
    // says the same (VideoTile); a screen share is never touched.
    const tooFar = useTooFar(p.identity) && !isLocal && !bot;

    // Server-moderation flags derived from the reactive `meta` object above
    // (useParticipantMetadata subscribes to ParticipantMetadataChanged, so
    // toggling any server-mute flag re-renders this component automatically).
    // Local self-deafen OR server-deafen both put the user into "deafened"
    // visual state.
    const modMeta = {
        serverMutedAudio:       meta?.server_muted_audio === true,
        serverMutedVideo:       meta?.server_muted_video === true,
        serverMutedScreenShare: meta?.server_muted_screenshare === true,
        serverDeafened:         meta?.server_deafened === true,
    };
    // SELF deafen only. A moderator's server deafen is a separate red badge and does
    // not silence or dim this person: they can still talk (mute is what stops that).
    const isDeafened = meta?.deafened === true;
    // useIsMicMuted subscribes to TrackMuted / TrackUnmuted events on p so the
    // icon updates immediately on mute toggle without waiting for a parent
    // re-render from useParticipants(). Reading p.isMicrophoneEnabled inline
    // during a forced re-render can be stale because the property is a live
    // getter on a mutable object and React batches updates.
    const isMuted = useIsMicMuted(p);

    const openProfile = useOpenProfile();
    const callServerCtx = useCallServerCtx();
    const modTitles = useVoiceModerationTitles(callServerCtx?.serverId, p.identity);

    const handleToggle = (e?: React.MouseEvent) => {
        // Clicking your own tile opens your profile (consistent with every
        // other avatar in the app). Clicking someone else's toggles their
        // volume/mute popover.
        if (isLocal) {
            if (openProfile) {
                const roleCtx = callServerCtx ? {
                    roleIds: [], roles: [],
                    serverId: callServerCtx.serverId,
                    canSetNickname: callServerCtx.canChangeOwnNick,
                } : undefined;
                openProfile(p.identity, e ? { x: e.clientX, y: e.clientY } : undefined, roleCtx);
            }
            return;
        }
        if (!buttonRef.current) return;
        setPopoverPos(calcPopoverPos(buttonRef.current.getBoundingClientRect(), view));
        setShowPopover(v => !v);
    };

    // You hid your own screen share, so it has no tile left to right-click: this
    // card is where the way back lives. Only then; otherwise a right-click on your
    // own card opens your profile, as it always has.
    const canRestoreOwnShare = isLocal && !!isHiddenScreenShare && hasActiveScreenShare && !!onHideScreenShareChange;

    const handleContextMenu = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        window.dispatchEvent(new Event('close-all-popovers'));
        if (canRestoreOwnShare) {
            setPopoverPos({
                left: Math.max(16, Math.min(e.clientX, view.innerWidth - 216)),
                top: Math.max(16, Math.min(e.clientY, view.innerHeight - 96)),
            });
            setShowPopover(true);
            return;
        }
        handleToggle(e);
    };

    // Outside-click close — see VideoTile / useDismissOnOutsideClick for why
    // the click is consumed (so closing doesn't fire the participant card's
    // toggle behind it).
    useDismissOnOutsideClick(popoverRef, showPopover, () => setShowPopover(false));
    React.useEffect(() => {
        if (!showPopover) return;
        const closePopover = () => setShowPopover(false);
        window.addEventListener('close-all-popovers', closePopover);
        return () => window.removeEventListener('close-all-popovers', closePopover);
    }, [showPopover]);

    const botMenu = bot && showPopover && !isLocal && ReactDOM.createPortal(
        <BotPopoverMenu bot={bot} volume={volume} onVolumeChange={setVolume} popoverRef={popoverRef} style={popoverPos} onClose={() => setShowPopover(false)} />,
        view.document.body,
    );
    const ownShareMenu = showPopover && canRestoreOwnShare && ReactDOM.createPortal(
        <SelfStreamMenu
            displayName={displayName}
            ownShare="show"
            onHideOwnShareChange={onHideScreenShareChange}
            popoverRef={popoverRef}
            style={popoverPos}
            onClose={() => setShowPopover(false)}
        />,
        view.document.body,
    );

    // ── Row mode (voice-channel list) ────────────────────────────────────────
    if (sizeMode === 'row') {
        const speaking = isSpeaking && !isLocalMuted && !isMuted && !isLocalDeafened && !isDeafened;
        const silenced = isMuted || isDeafened || isLocalMuted || isLocalDeafened;
        return (
            <ParticipantRowShell
                isBot={!!bot}
                userId={p.identity}
                displayName={displayName}
                avatarId={avatarToUse}
                token={token}
                speaking={speaking}
                silenced={silenced || tooFar}
                roleColor={roleColor}
                roleSecondary={roleSecondary}
                onClick={(e) => handleToggle(e)}
                onContextMenu={handleContextMenu}
                avatarRef={buttonRef as unknown as React.Ref<HTMLDivElement>}
                badges={<>
                    {tooFar && <TooFarMark compact />}
                    {/* Ping + signal bars — local user only, server calls only */}
                    {showLocalPing && isLocal && <LocalPingReadout stats={callStats} />}
                    {/* Server-moderation badges — saturated red so they're
                        immediately distinguishable from self-mute / local-mute
                        (white/grey) and local-deafen (also red but for the local
                        user only). Each badge has a title for hover-explain. */}
                    {modMeta.serverMutedAudio && (
                        <span title={modTitles.muted} className="inline-flex"><MicOff className="w-3.5 h-3.5 text-red-500" /></span>
                    )}
                    {modMeta.serverDeafened && (
                        <span title={modTitles.deafened} className="inline-flex"><HeadphoneOff className="w-3.5 h-3.5 text-red-500" /></span>
                    )}
                    {modMeta.serverMutedVideo && (
                        <VideoOff className="w-3.5 h-3.5 text-red-500" />
                    )}
                    {modMeta.serverMutedScreenShare && (
                        <MonitorOff className="w-3.5 h-3.5 text-red-500" />
                    )}
                    {/* Active screenshare indicator */}
                    {hasActiveScreenShare && !modMeta.serverMutedScreenShare && (
                        isHiddenScreenShare
                            ? <MonitorOff className="w-3.5 h-3.5 text-pure-white/30" />
                            : <Monitor className="w-3.5 h-3.5 text-pure-white/50" />
                    )}
                    {/* Active camera indicator */}
                    {hasActiveCamera && !modMeta.serverMutedVideo && (
                        isHiddenVideo
                            ? <VideoOff className="w-3.5 h-3.5 text-pure-white/30" />
                            : <Video className="w-3.5 h-3.5 text-pure-white/50" />
                    )}
                    {/* Skip the regular deafen/mute icons when server-muted —
                        the red server badge above already conveys the muted state. */}
                    {isDeafened && (
                        <Headphones className="w-3.5 h-3.5 text-red-400" />
                    )}
                    {isMuted && !modMeta.serverMutedAudio && (
                        <MicOff className="w-3.5 h-3.5 text-red-400" />
                    )}
                    {!isMuted && !isDeafened && isLocalMuted && (
                        <MicOff className="w-3.5 h-3.5 text-pure-white/30" />
                    )}
                    {isLocalDeafened && isLocal && !isDeafened && (
                        <Headphones className="w-3.5 h-3.5 text-pure-white/30" />
                    )}
                </>}
            >
                {ownShareMenu}
                {botMenu}
                {showPopover && !isLocal && !bot && ReactDOM.createPortal(
                    <PopoverMenu
                        displayName={displayName}
                        volume={volume}
                        isLocalMuted={isLocalMuted}
                        hasVideo={p.getTrackPublication(Track.Source.Camera) !== undefined}
                        isVideoHidden={isHiddenVideo}
                        hasScreenShare={p.getTrackPublication(Track.Source.ScreenShare) !== undefined}
                        isScreenShareHidden={isHiddenScreenShare}
                        onVolumeChange={setVolume}
                        onMuteChange={onToggleLocalMute}
                        nsEnabled={nsEnabled}
                        onNsEnabledChange={setNsEnabled}
                        onHideVideoChange={onHideVideoChange}
                        onHideScreenShareChange={onHideScreenShareChange}
                        popoverRef={popoverRef}
                        onClose={() => setShowPopover(false)}
                        style={popoverPos}
                        userId={p.identity}
                        onViewProfile={() => setShowPopover(false)}
                        localIdentity={localParticipant?.identity}
                        onRevokeAnnotation={() => setShowPopover(false)}
                        canServerMute={canServerMute}
                        serverMutedAudio={modMeta.serverMutedAudio}
                        serverMutedVideo={modMeta.serverMutedVideo}
                        serverMutedScreenShare={modMeta.serverMutedScreenShare}
                        serverDeafened={modMeta.serverDeafened}
                        onServerMuteAudio={onServerMuteTrack ? (m) => { onServerMuteTrack(p.identity, 'audio', m); setShowPopover(false); } : undefined}
                        onServerMuteVideo={onServerMuteTrack ? (m) => { onServerMuteTrack(p.identity, 'video', m); setShowPopover(false); } : undefined}
                        onServerMuteScreenShare={onServerMuteTrack ? (m) => { onServerMuteTrack(p.identity, 'screenshare', m); setShowPopover(false); } : undefined}
                        onServerDeafen={onServerMuteTrack ? (d) => { onServerMuteTrack(p.identity, 'deafen', d); setShowPopover(false); } : undefined}
                    />,
                    view.document.body
                )}
            </ParticipantRowShell>
        );
    }

    // ── Tile mode (compact / normal / large) ─────────────────────────────────
    const { badgeSize, badgeIconSize } = tileMetrics(sizeMode, compact);

    return (
        <ParticipantTileShell
            isBot={!!bot}
            userId={p.identity}
            displayName={displayName}
            avatarId={avatarToUse}
            token={token}
            sizeMode={sizeMode}
            compact={compact}
            cornerChrome={cornerChrome}
            roleColor={roleColor}
            roleSecondary={roleSecondary}
            speaking={isSpeaking && !isLocalMuted && !isMuted && !isLocalDeafened && !isDeafened}
            dimmed={isMuted || isDeafened || isLocalMuted || isLocalDeafened || tooFar}
            onClick={(e) => handleToggle(e)}
            onContextMenu={handleContextMenu}
            buttonRef={buttonRef}
            badges={<>
                    {isHiddenScreenShare && hasActiveScreenShare && (
                        <div className={`bg-cl-raise rounded-full ${badgeSize} border-[2px] border-[color:var(--cl-abyss)] shadow-md z-[1]`}>
                            <MonitorOff className={`${badgeIconSize} text-[darkgray]`} />
                        </div>
                    )}
                    {isHiddenVideo && hasActiveCamera && (
                        <div className={`bg-cl-raise rounded-full ${badgeSize} border-[2px] border-[color:var(--cl-abyss)] shadow-md z-[2] -ml-2`}>
                            <VideoOff className={`${badgeIconSize} text-[darkgray]`} />
                        </div>
                    )}
                    {isDeafened ? (
                        <div className={`bg-red-500 rounded-full ${badgeSize} border-[2px] border-[color:var(--cl-abyss)] shadow-md z-[3] -ml-2`}>
                            <Headphones className={`${badgeIconSize} text-pure-white`} />
                        </div>
                    ) : isMuted ? (
                        <div className={`bg-red-500 rounded-full ${badgeSize} border-[2px] border-[color:var(--cl-abyss)] shadow-md z-[3] -ml-2`}>
                            <MicOff className={`${badgeIconSize} text-pure-white`} />
                        </div>
                    ) : isLocalMuted ? (
                        <div className={`bg-cl-raise rounded-full ${badgeSize} border-[2px] border-[color:var(--cl-abyss)] shadow-md z-[3] -ml-2`}>
                            <MicOff className={`${badgeIconSize} text-[darkgray]`} />
                        </div>
                    ) : null}
            </>}
        >
            {tooFar && <TooFarMark compact />}
            {ownShareMenu}
            {botMenu}
            {showPopover && !isLocal && !bot && ReactDOM.createPortal(
                <PopoverMenu
                    displayName={displayName}
                    volume={volume}
                    isLocalMuted={isLocalMuted}
                    hasVideo={p.getTrackPublication(Track.Source.Camera) !== undefined}
                    isVideoHidden={isHiddenVideo}
                    hasScreenShare={p.getTrackPublication(Track.Source.ScreenShare) !== undefined}
                    isScreenShareHidden={isHiddenScreenShare}
                    onVolumeChange={setVolume}
                    onMuteChange={onToggleLocalMute}
                    nsEnabled={nsEnabled}
                    onNsEnabledChange={setNsEnabled}
                    onHideVideoChange={onHideVideoChange}
                    onHideScreenShareChange={onHideScreenShareChange}
                    popoverRef={popoverRef}
                    onClose={() => setShowPopover(false)}
                    style={popoverPos}
                    userId={p.identity}
                    onViewProfile={() => setShowPopover(false)}
                    localIdentity={localParticipant?.identity}
                    onRevokeAnnotation={() => setShowPopover(false)}
                    canServerMute={canServerMute}
                    isMicActive={!isMuted}
                    isCamActive={hasActiveCamera}
                    isSsActive={hasActiveScreenShare}
                    onServerMuteAudio={onServerMuteTrack ? (m) => { onServerMuteTrack(p.identity, 'audio', m); setShowPopover(false); } : undefined}
                    onServerMuteVideo={onServerMuteTrack ? (m) => { onServerMuteTrack(p.identity, 'video', m); setShowPopover(false); } : undefined}
                    onServerMuteScreenShare={onServerMuteTrack ? (m) => { onServerMuteTrack(p.identity, 'screenshare', m); setShowPopover(false); } : undefined}
                />,
                view.document.body
            )}
        </ParticipantTileShell>
    );
};

// ── Presentational shells ────────────────────────────────────────────────────
// The markup of a participant row / tile with every live input already
// resolved. ParticipantCard renders through these, and so does the instant-join
// placeholder (call/JoiningCallView.tsx) before the LiveKit room exists — the
// same components, so the user's entry is pixel-identical before and after the
// room connects and nothing moves at the handover. Keep ALL markup here; a
// class added to ParticipantCard's own JSX instead would split the two.

/** The local user's ping + signal bars ("—" until the first stats sample). */
export const LocalPingReadout = ({ stats }: { stats: CallStats | null | undefined }) => <PingReadout stats={stats} />;

export interface ParticipantRowShellProps {
    userId: string;
    displayName: string;
    avatarId: string | null | undefined;
    token: string;
    speaking: boolean;
    silenced: boolean;
    roleColor?: string;
    roleSecondary?: string;
    onClick?: (e: React.MouseEvent) => void;
    onContextMenu?: (e: React.MouseEvent) => void;
    avatarRef?: React.Ref<HTMLDivElement>;
    /** Status badges, right of the name. */
    /** A voice bot: the BOT tag beside the name. */
    isBot?: boolean;
    /** Beside the name: the BOT tag for a bot, an app's own for an app. */
    tag?: React.ReactNode;
    /** Drawn instead of a member's picture (an app in the call). */
    avatar?: React.ReactNode;
    badges?: React.ReactNode;
    /** Portaled extras (the popover). */
    children?: React.ReactNode;
}

/** Row mode (voice-channel / huddle list). */
export const ParticipantRowShell = ({ userId, displayName, avatarId, token, speaking, silenced, roleColor, roleSecondary, onClick, onContextMenu, avatarRef, isBot, tag = isBot ? <AppTag kind="app" /> : null, avatar, badges, children }: ParticipantRowShellProps) => {
    // Their ring colour + a faint wash of their profile theme (call personalization).
    const { ring_color } = useCallPersonalization(userId);
    const theme = useTheme();
    const ns = callNameInk(roleColor, roleSecondary, theme, 'row', silenced);
    return (
    <div
        className="flex items-center gap-2.5 px-2 py-1.5 hover:bg-pure-white/[0.04] transition-colors w-full relative cursor-pointer"
        onClick={onClick}
        onContextMenu={onContextMenu}
    >
        {/* Avatar — clean, no badge overlay */}
        <div
            ref={avatarRef}
            className={`w-8 h-8 rounded-full overflow-hidden bg-cl-surface shrink-0
                ${speaking ? 'scale-105' : 'ring-1 ring-pure-white/10'}`}
            style={speaking ? { boxShadow: speakingShadow(ring_color, { glow: 12, alpha: 0.35 }) } : undefined}
        >
            {avatar ?? <EncryptedAvatar
                attachmentId={avatarId}
                userId={userId}
                token={token}
                className={`w-full h-full object-cover ${silenced ? 'opacity-50' : ''}`}
                fallbackSize={13}
                disableClickProfile
                bypassFriendGate
                speaking={speaking}
            />}
        </div>

        {/* Name — dimmed when silenced, role colour otherwise */}
        <span
            className={`${tag ? 'min-w-0' : 'flex-1'} text-[13px] font-medium truncate transition-colors ${ns.className ?? ''}`}
            style={ns.style}
        >
            {displayName}
        </span>
        {tag && <>{tag}<span className="flex-1" /></>}
        <AnnotationGrantBadge identity={userId} size={12} />

        {/* All status badges — horizontal row on the right of the name.
            Order: [local ping] → server-moderation flags (red) → screenshare → camera → audio (deafen → mute → local-mute). */}
        <div className="flex items-center gap-1.5 shrink-0">
            {badges}
        </div>

        {children}
    </div>
    );
};

export interface ParticipantTileShellProps {
    userId: string;
    displayName: string;
    avatarId: string | null | undefined;
    token: string;
    sizeMode?: ParticipantCardProps['sizeMode'];
    compact: boolean;
    cornerChrome?: boolean;
    roleColor?: string;
    roleSecondary?: string;
    speaking: boolean;
    dimmed: boolean;
    onClick?: (e: React.MouseEvent) => void;
    onContextMenu?: (e: React.MouseEvent) => void;
    buttonRef?: React.Ref<HTMLButtonElement>;
    /** Badges in the avatar's bottom-right stack. */
    /** A voice bot: the BOT tag beside the name. */
    isBot?: boolean;
    badges?: React.ReactNode;
    /** Portaled extras (the popover). */
    children?: React.ReactNode;
}

/** Tile mode (compact / normal / large; corner chrome for fullscreen cells). */
export const ParticipantTileShell = ({ userId, displayName, avatarId, token, sizeMode, compact, cornerChrome = false, roleColor, roleSecondary, speaking, dimmed, onClick, onContextMenu, buttonRef, isBot, badges, children }: ParticipantTileShellProps) => {
    const { effectiveCompact, effectiveLarge, size, nameTrunc, nameSize } = tileMetrics(sizeMode, compact);
    const { ring_color } = useCallPersonalization(userId);
    const theme = useTheme();
    const ns = callNameInk(roleColor, roleSecondary, theme, cornerChrome ? 'corner' : 'card');

    // ── Corner chrome (fullscreen grid / people cells only) ──────────────────
    //
    // This card has no picture and never will — `contentRect()` would return
    // null for it — so its insets are the tile's own corners, which is exactly
    // what `tileCornerInsets()` means and exactly the fallback
    // videoRectChrome.ts documents for "a tile that has no picture to ride".
    // It is the SAME gutter VideoTile's chrome uses (CHROME_GUTTER_PX), pulled
    // from that module rather than retyped here, so a camera-off card and the
    // live video tile next to it in the same grid line their names up.
    //
    // There is no top-LEFT cluster to render: the annotation tool exists only
    // on a surface you can draw on, and there is no video here. The one piece
    // of annotation state a card carries — AnnotationGrantBadge, "this person
    // may draw" — rides in the name pill, the same place VideoTile keeps it.
    //
    // The corner comes from `tileChromeSlots(true)` — hard TRUE, not a context
    // read, because `cornerChrome` is set in exactly one place in the app and
    // that place is FullscreenOverlay's grid/people cells (grep it). So this
    // card is only ever a fullscreen tile, and the fullscreen row of the table
    // is the only one that can apply to it. Derived from the table rather than
    // written as the literal 'top-right' so that if the fullscreen row ever
    // moves, this moves with it instead of silently disagreeing with the video
    // tile beside it in the same grid.
    const cornerInsets = tileCornerInsets();
    const nameCorner = tileChromeSlots(true).name;
    const nameRow = (
        <>
            <span className={`truncate min-w-0 ${cornerChrome ? 'max-w-full' : nameTrunc} ${ns.className ?? ''}`} style={ns.style}>
                {displayName}
            </span>
            {isBot && <AppTag kind="app" />}
            <AnnotationGrantBadge identity={userId} size={effectiveCompact ? 9 : 11} />
        </>
    );

    return (
        <div
            className={cornerChrome
            // Fills the cell so the pill's corners ARE the tile's corners, and
            // so `chromeMaxWidthCss`'s `100%` resolves to the tile's width
            // rather than to a shrink-wrapped column's.
            ? 'relative w-full h-full flex flex-col items-center justify-center'
            : `flex flex-col items-center ${effectiveCompact ? 'gap-0.5' : 'gap-2'} relative`}>
            <div className="relative">
                {/* Plain button (not ClButton): ClButton's icon variant pins its inner
                    .cap to a fixed 46px circle, which left the avatar floating in the
                    middle of larger tiles. A bare button lets the avatar fill edge-to-edge.
                    No transition on the speaking change (call CPU, 2026-12-12): see speakingShadow. */}
                <button
                    type="button"
                    ref={buttonRef}
                    onClick={onClick}
                    onContextMenu={onContextMenu}
                    className={`${size} p-0 border-none rounded-full overflow-hidden bg-cl-surface cursor-pointer
                        ${speaking
                            ? 'scale-105'
                            : 'ring-1 ring-pure-white/10 hover:ring-pure-white/30'}`}
                    style={speaking ? { boxShadow: speakingShadow(ring_color, { glow: 20, alpha: 0.3 }) } : undefined}
                >
                    <EncryptedAvatar
                        attachmentId={avatarId}
                        userId={userId}
                        token={token}
                        className={`w-full h-full object-cover ${dimmed ? 'opacity-50' : ''}`}
                        fallbackSize={effectiveCompact ? 14 : effectiveLarge ? 28 : 32}
                        disableClickProfile
                        bypassFriendGate
                        speaking={speaking}
                    />
                </button>

                {/* Status badges. Hide-state badges are GATED on the underlying
                    track actually existing right now — the hide preference is
                    sticky (user's choice) but a badge claiming "video is hidden"
                    is misleading once the publisher has turned their camera off.
                    Same for screenshare. When they re-enable the source, the
                    sticky preference takes effect again and the badge returns. */}
                <div className="absolute bottom-0 right-[-4px] flex items-center justify-end z-10 pointer-events-none gap-[-2px]">
                    {badges}
                </div>
            </div>

            {/* The name. In corner-chrome mode it moves to the tile's TOP-RIGHT
                corner (owner request, and the shared shell every other tile
                type uses); otherwise it keeps its place directly under the
                avatar, which is the only sensible spot for a card with no tile
                box around it.

                Either way the name pill and its annotation badge share one flex
                ROW — a bare sibling badge would land under the name instead of
                beside it. */}
            {cornerChrome ? (
                <TileNamePill insets={cornerInsets} corner={nameCorner} large={effectiveLarge} className={`${nameSize} font-semibold`}>
                    {nameRow}
                </TileNamePill>
            ) : (
                <div className={`flex items-center gap-1 ${nameSize} font-semibold px-2 py-0.5 rounded-full bg-pure-white/5 max-w-full`}>
                    {nameRow}
                </div>
            )}

            {children}
        </div>
    );
};
