import { windowOf } from '../../contexts/ViewWindowContext';
import { botOf } from '../../utils/apps/botPeople';
import React, { useCallback, useState } from 'react';
import { MicOff, Monitor, Eye, EyeOff, Users, AudioLines, VideoOff, MonitorOff, HeadphoneOff, Check, PencilOff, PenLine, Flag, PhoneOff, X, Music, Maximize, Minimize, SquareArrowOutUpRight, PictureInPicture2 , Link as LinkIcon } from 'lucide-react';
import { ResetSlider } from '../ResetSlider';
import { MAX_PER_USER_VOLUME, DEFAULT_PER_USER_VOLUME, formatPerUserVolume } from '../../utils/volumeLimits';
import { VolumeCeilingWatch } from '../moments/VolumeCeilingWatch';
import { useOpenProfile } from '../../contexts/ProfileOpenContext';
import { useCallServerCtx } from '../../contexts/CallServerCtx';
import { useReportOpen } from '../../contexts/ReportOpenContext';
import { useEscape } from '../../hooks/useEscape';
import { disconnectConfirmCopy } from '../../utils/callMemberDisconnect';
import { useEntranceMuted, setEntranceMuted } from '../../utils/entrancePrefs';
import {
    annotationStore, useAnnotationStore, selectCanRevoke, selectCanGrantAnnotation,
    selectGrantTarget, isScreenShareTrack,
} from '../../utils/annotationStore';
import { t } from '../../i18n';
import { copyUserId } from '../copyUserId';
import { useToast } from '../../contexts/ToastContext';
import { portalEventWall } from './portalEventWall';
import { popoverFitTop, POPOVER_VIEWPORT_MARGIN } from './popoverFit';
import type { FocusedStream } from '../../contexts/CallContext';
import { usePopoutRows } from './popout/usePopoutRows';
import { useAppInFront } from './popout/useAppInFront';

/**
 * PopoverMenu — the right-click / click menu on a call participant. Shared
 * by every call surface in the app: server voice channels, DM calls, group
 * calls — one component, all three contexts, opened from ParticipantCard.tsx
 * (audio-only strip / row / tile modes) and VideoTile.tsx (video grid).
 *
 * Rides the app's canonical right-click menu vocabulary (.ctxm in
 * cl-kit-ext.css — the same spring entrance, lume hover, mono eyebrow title
 * used by every other context menu in the app, see ContextMenu.tsx) instead
 * of its old bespoke bg-cl-raise box. Not built ON TOP OF ContextMenu.tsx
 * itself — this menu mixes real menu rows with a volume slider and
 * checkbox-style toggles, which doesn't fit ContextMenu's ContextMenuItem
 * union — but every row and the shell borrow its exact classes so the two
 * read as the same design system.
 *
 * Server-moderator rows use an orange variant (.ctxm-row--mod, defined
 * alongside .ctxm-row in cl-kit-ext.css) rather than the red .danger
 * variant — these are toggleable moderation controls, not destructive
 * one-shot actions, and orange was already this menu's established
 * "moderator action" tint before this redo.
 */

export interface PopoverMenuProps {
    displayName: string;
    volume: number;
    screenShareVolume?: number;
    isLocalMuted: boolean;
    hasVideo?: boolean;
    isVideoHidden?: boolean;
    hasScreenShare?: boolean;
    isScreenShareHidden?: boolean;
    isScreenShare?: boolean;
    onVolumeChange: (v: number) => void;
    onScreenShareVolumeChange?: (v: number) => void;
    onMuteChange: (v: boolean) => void;
    isScreenShareMuted?: boolean;
    onScreenShareMuteChange?: (v: boolean) => void;
    nsEnabled?: boolean;
    onNsEnabledChange?: (v: boolean) => void;
    onHideVideoChange?: (v: boolean) => void;
    onHideScreenShareChange?: (v: boolean) => void;
    streamRes?: string;
    popoverRef: React.Ref<HTMLDivElement>;
    style: React.CSSProperties;
    /** LiveKit participant identity, used as user_id for the "View Profile" action. */
    userId?: string;
    /** Called when the user picks "View Profile" — typically closes the popover. */
    onViewProfile?: () => void;
    /**
     * The LOCAL user's LiveKit identity. Supplying it (alongside `userId`)
     * enables the annotation row — the right-click way to hand out or take
     * back an annotation grant, asked for because the only other route was
     * the grant list buried in the streamer's own focused tile.
     *
     * Exactly one of two rows appears, and only when it would actually do
     * something: "Stop Annotating" when `userId` holds a grant on a surface
     * the local user owns, "Allow Annotating" when they hold none and the
     * local user is publishing a surface to grant on. Neither can act on a
     * stranger's share — a grant list is authoritative from its owner alone
     * (annotationTransport's `grant.list` owner check), so every other client
     * would ignore it.
     */
    localIdentity?: string;
    /** Called after an annotation grant is revoked — typically closes the popover. */
    onRevokeAnnotation?: () => void;
    /** Current track-active state, tile-mode callers only — not currently
     *  read by this menu, kept so callers can pass their already-derived
     *  state without a type error. */
    isMicActive?: boolean;
    isCamActive?: boolean;
    isSsActive?: boolean;
    /** Server-mute controls — only rendered for moderators (MODERATE_CALL_MEDIA) on non-self popovers. */
    canServerMute?: boolean;
    /** Server-moderation state, read from participant metadata. Each item is the
     *  current "moderated" state — checkbox checked when true. Toggling fires
     *  the matching onServerMuteX(!current) callback. */
    serverMutedAudio?: boolean;
    serverMutedVideo?: boolean;
    serverMutedScreenShare?: boolean;
    serverDeafened?: boolean;
    onServerMuteAudio?: (muted: boolean) => void;
    onServerMuteVideo?: (muted: boolean) => void;
    onServerMuteScreenShare?: (muted: boolean) => void;
    onServerDeafen?: (deafened: boolean) => void;
    /**
     * TASK 2: dismiss the popover. Optional only so a caller that somehow
     * cannot offer one degrades to "no Escape handling" rather than a type
     * error — every current caller passes it (mounting = open for this
     * component, same as ContextMenu/SubMenu, so the layer is unconditional).
     */
    onClose?: () => void;
    /**
     * Fullscreen's "this one video fills the whole screen". Only FullscreenOverlay
     * passes these, so the row exists nowhere else.
     */
    isFilled?: boolean;
    onToggleFill?: () => void;
    /** The video this menu is on: adds "Pop Out". */
    stream?: FocusedStream;
}

/** Plain action row — matches ContextMenu.tsx's MenuRow markup exactly
 *  (.ctxm-row, .ci icon slot, .clabel) so hover/focus styling is identical. */
export const ActionRow: React.FC<{
    icon: React.ReactNode;
    label: string;
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
    /** Red `.danger` variant (cl-kit-ext.css) — for rows that take something
     *  away rather than toggle it. */
    danger?: boolean;
}> = ({ icon, label, onClick, danger }) => (
    <button type="button" role="menuitem" className={`ctxm-row${danger ? ' danger' : ''}`} onClick={onClick}>
        <span className="ci" aria-hidden="true">{icon}</span>
        <span className="clabel">{label}</span>
    </button>
);

/** The fullscreen fill row, the same on someone else's tile and your own. */
const FillRow: React.FC<{ isFilled?: boolean; onToggle: () => void }> = ({ isFilled, onToggle }) => (
    <ActionRow
        icon={isFilled ? <Minimize size={15} /> : <Maximize size={15} />}
        label={isFilled ? t('Exit Fill Screen') : t('Fill Entire Screen')}
        onClick={onToggle}
    />
);

/** "Pop Out", and the floating video's way back once it was hidden for this call. */
const PopoutRows: React.FC<{ stream?: FocusedStream; onClose?: () => void }> = ({ stream, onClose }) => {
    const { popOut, floatAgain } = usePopoutRows(stream);
    return (
        <>
            {popOut && <ActionRow icon={<SquareArrowOutUpRight size={15} />} label={t('Pop Out')} onClick={() => { popOut(); onClose?.(); }} />}
            {floatAgain && <ActionRow icon={<PictureInPicture2 size={15} />} label={t('Show Floating Video')} onClick={() => { floatAgain(); onClose?.(); }} />}
        </>
    );
};

/** Checkbox row — the menuitemcheckbox pattern from ContextMenu.tsx's
 *  MenuRow, reused here for local toggles (Mute, Noise Suppression,
 *  Mute Stream). `mod` tints it orange for the server-moderator block. */
export const CheckRow: React.FC<{
    icon: React.ReactNode;
    label: string;
    checked: boolean;
    onChange: (v: boolean) => void;
    mod?: boolean;
}> = ({ icon, label, checked, onChange, mod }) => (
    <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={checked}
        className={`ctxm-row${mod ? ' ctxm-row--mod' : ''}`}
        onClick={() => onChange(!checked)}
    >
        <span className="ci" aria-hidden="true">{icon}</span>
        <span className="clabel">{label}</span>
        <span className={`ctxm-chk${checked ? ' on' : ''}`} aria-hidden="true">
            {checked && <Check size={11} strokeWidth={3} />}
        </span>
    </button>
);

/** "Disconnect" with an inline confirm: the first click swaps the row for the
 *  question; nothing is sent until the second. Escape / Cancel backs out. */
export const DisconnectRow: React.FC<{
    displayName: string;
    onConfirm: () => void;
}> = ({ displayName, onConfirm }) => {
    const [asking, setAsking] = React.useState(false);
    const copy = disconnectConfirmCopy(displayName);
    if (!asking) {
        return <ActionRow danger icon={<PhoneOff size={15} />} label={t('Disconnect')} onClick={() => setAsking(true)} />;
    }
    return (
        <div role="group" aria-label={copy.message}>
            <div role="alert" className="px-3 py-1.5 text-[12px] leading-snug text-white/70">{copy.message}</div>
            <ActionRow danger icon={<PhoneOff size={15} />} label={copy.confirmLabel} onClick={onConfirm} />
            <ActionRow icon={<X size={15} />} label={t('Cancel')} onClick={() => setAsking(false)} />
        </div>
    );
};

/**
 * One per-participant volume row: label, live percent readout, slider. The
 * stored value is a linear multiplier (0..2, 1 = 100%), but ClSlider's bubble
 * rounds to an integer by default, so on this scale it always read 0/1/2 and
 * looked frozen at "1". The readout is also kept in LOCAL state: the slider
 * paints straight onto the DOM during a drag and the menu's `value` prop is a
 * snapshot that need not re-render, so a prop-derived label never moved.
 */
export const PerUserVolumeSlider = ({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) => {
    const [live, setLive] = useState(value);
    // Follow the prop when the parent hands in a new one (adjust-state-on-prop-change, no effect).
    const [seen, setSeen] = useState(value);
    if (seen !== value) { setSeen(value); setLive(value); }
    const handle = (v: number) => { setLive(v); onChange(v); };
    return (
        <>
            <div className="flex justify-between items-center text-[10px]">
                <span className="text-cl-faint">{label}</span>
                <span className="text-cl-lume-text font-semibold">{formatPerUserVolume(live)}</span>
            </div>
            <VolumeCeilingWatch>
                <ResetSlider min={0} max={MAX_PER_USER_VOLUME} step={0.05} value={value} resetValue={DEFAULT_PER_USER_VOLUME} onChangeValue={handle} formatLabel={formatPerUserVolume} />
            </VolumeCeilingWatch>
        </>
    );
};


/**
 * Keeps the menu inside the window. `calcPopoverPos` assumes ~320 px, but the menu grows (volume sliders, the
 * server-mute rows, hide video / screen, annotation, report, disconnect): a row near the bottom of a short window
 * put the lower rows below the edge with nothing to scroll (report 53fc93f1, 2026-12-12). Measure the real height
 * once it is mounted, move it up to fit, and let it scroll when it is taller than the window.
 */
function useFitInViewport(external: React.Ref<HTMLDivElement>): React.RefCallback<HTMLDivElement> {
    return useCallback((el: HTMLDivElement | null) => {
        if (typeof external === 'function') external(el);
        else if (external) (external as React.MutableRefObject<HTMLDivElement | null>).current = el;
        if (!el) return;
        const top = parseFloat(el.style.top);
        if (!Number.isFinite(top)) return;
        const next = popoverFitTop(top, el.offsetHeight, windowOf(el).innerHeight);
        if (next !== top) el.style.top = `${next}px`;
    }, [external]);
}

/** The inline style that makes the menu scroll instead of leaving the window. */
const FIT_STYLE: React.CSSProperties = {
    maxHeight: `calc(100vh - ${2 * POPOVER_VIEWPORT_MARGIN}px)`, overflowY: 'auto', overscrollBehavior: 'contain',
};

export const PopoverMenu = ({
    displayName, volume, screenShareVolume,
    isLocalMuted, isScreenShare, hasVideo, isVideoHidden, hasScreenShare, isScreenShareHidden,
    onVolumeChange, onScreenShareVolumeChange, onMuteChange, isScreenShareMuted, onScreenShareMuteChange,
    nsEnabled, onNsEnabledChange, onHideVideoChange, onHideScreenShareChange,
    streamRes,
    popoverRef, style, userId, onViewProfile,
    localIdentity, onRevokeAnnotation,
    canServerMute,
    serverMutedAudio = false, serverMutedVideo = false, serverMutedScreenShare = false, serverDeafened = false,
    onServerMuteAudio, onServerMuteVideo, onServerMuteScreenShare, onServerDeafen,
    onClose,
    isFilled, onToggleFill, stream,
}: PopoverMenuProps) => {
    useEscape(() => onClose?.(), !!onClose);
    const fitRef = useFitInViewport(popoverRef);
    const openProfile = useOpenProfile();
    const callServerCtx = useCallServerCtx();
    const openReport = useReportOpen();
    const toast = useToast();
    const appInFront = useAppInFront();
    const canViewProfile = !!userId && !!openProfile && !botOf(userId);
    // Per-person switch for THEIR entrance sound (listener side, this device only).
    const entranceMuted = useEntranceMuted(userId);
    // No isSelf check needed: every caller of this menu (ParticipantCard,
    // VideoTile, ScreenShareGate, FloatingHuddleCard,
    // ServerContextPanel's HuddleParticipantPopover) already gates it to
    // remote participants only before ever rendering it.
    const canReport = !!userId && !!openReport;
    const canDisconnect = !!userId && !!callServerCtx?.canManageCallMembers && !!callServerCtx.disconnectMember;
    // Live: if the streamer revokes from somewhere else (or the peer leaves,
    // dropping their tracks) while this menu is open, the row disappears.
    const canRevokeAnnotation = useAnnotationStore(selectCanRevoke(localIdentity ?? '', userId ?? ''));
    // The inverse: offer access to someone who never asked. Needs a LIVE
    // surface of ours to grant on, which is why it reads ownedSurfaces rather
    // than inferring one from the grant map.
    const canGrantAnnotation = useAnnotationStore(selectCanGrantAnnotation(localIdentity ?? '', userId ?? ''));
    const grantTarget = useAnnotationStore(selectGrantTarget(localIdentity ?? ''));
    return (
        <div className="cl-kit" {...portalEventWall}>
            <div
                ref={fitRef}
                role="menu"
                aria-orientation="vertical"
                className="ctxm"
                style={{ ...style, ...FIT_STYLE, position: 'fixed', width: 200, maxWidth: '90vw', zIndex: 9999 }}
                onContextMenu={e => e.preventDefault()}
            >
                <div className="ctxm-title" aria-hidden="true">{displayName}</div>

                {streamRes && (
                    <div className="flex items-center justify-between px-[11px] py-1 mb-1 text-[10px]">
                        <span className="text-cl-faint">{t('Resolution')}</span>
                        <span className="ctxm-acc">{streamRes}</span>
                    </div>
                )}

                {/* Mic volume — 0..2 (max 200%, utils/volumeLimits.ts). The
                    perceptual gain curve in useParticipantAudio.ts converts slider
                    value → linear gain via x^1.5, so 200% lands at ≈+9 dB. */}
                <div className="flex flex-col gap-1 px-[11px] mb-2.5">
                    <PerUserVolumeSlider label={t('Volume')} value={volume} onChange={onVolumeChange} />
                </div>

                {/* Screenshare audio volume — same 200% ceiling. */}
                {isScreenShare && onScreenShareVolumeChange && (
                    <div className="flex flex-col gap-1 px-[11px] mb-2.5 pt-2 border-t border-white/5">
                        <PerUserVolumeSlider label={t('Screen Audio')} value={screenShareVolume ?? DEFAULT_PER_USER_VOLUME} onChange={onScreenShareVolumeChange} />
                    </div>
                )}

                <div className="ctxm-sep" />

                {onToggleFill && <FillRow isFilled={isFilled} onToggle={onToggleFill} />}
                <PopoutRows stream={stream} onClose={onClose} />

                <CheckRow icon={<MicOff size={15} />} label={t('Mute')} checked={isLocalMuted} onChange={onMuteChange} />

                {onNsEnabledChange !== undefined && (
                    <CheckRow icon={<AudioLines size={15} />} label={t('Noise Suppression')} checked={nsEnabled ?? false} onChange={onNsEnabledChange} />
                )}

                {userId && (
                    <CheckRow icon={<Music size={15} />} label={t('Mute Entrance Sound')} checked={entranceMuted} onChange={v => setEntranceMuted(userId, v)} />
                )}

                {isScreenShare && onScreenShareMuteChange !== undefined && (
                    <CheckRow icon={<Monitor size={15} />} label={t('Mute Stream')} checked={isScreenShareMuted ?? false} onChange={onScreenShareMuteChange} />
                )}

                {hasVideo && onHideVideoChange && (
                    <ActionRow
                        icon={isVideoHidden ? <Eye size={15} /> : <EyeOff size={15} />}
                        label={isVideoHidden ? t('Show Video') : t('Hide Video')}
                        onClick={() => onHideVideoChange(!isVideoHidden)}
                    />
                )}

                {hasScreenShare && onHideScreenShareChange && (
                    <ActionRow
                        icon={isScreenShareHidden ? <Monitor size={15} /> : <EyeOff size={15} />}
                        label={isScreenShareHidden ? t('Show Screen Share') : t('Hide Screen Share')}
                        onClick={() => onHideScreenShareChange(!isScreenShareHidden)}
                    />
                )}

                {canViewProfile && (
                    <ActionRow
                        icon={<Users size={15} />}
                        label={t('View Profile')}
                        onClick={(e) => {
                            // Anchor the popover at the View-Profile button's own click point —
                            // it's inside the participant popover, which was itself positioned
                            // near the original click, so this feels contiguous.
                            const roleCtx = callServerCtx ? {
                                roleIds: [], roles: [],
                                serverId: callServerCtx.serverId,
                                canSetNickname: callServerCtx.canManageNick,
                            } : undefined;
                            appInFront();
                            openProfile!(userId!, { x: e.clientX, y: e.clientY }, roleCtx);
                            onViewProfile?.();
                        }}
                    />
                )}

                {/* Annotation access, both directions. Exactly one of these
                    two rows can ever be showing: "Stop" needs them to hold a
                    grant on a surface we own, "Allow" needs them to hold none
                    AND us to be publishing something to grant on. Two one-shot
                    actions rather than one checkbox, because they are not
                    symmetric — a revoke clears every surface we own (a name is
                    not scoped to a surface), while a grant lands on ONE.

                    Granting from here is the streamer offering access to
                    someone who never asked — the "just let them draw" case.
                    It is still per-owner-per-surface: there is deliberately no
                    room-wide "anyone may draw" anywhere in this feature. */}
                {canRevokeAnnotation && (
                    <ActionRow
                        danger
                        icon={<PencilOff size={15} />}
                        label={t('Stop Annotating')}
                        onClick={() => {
                            annotationStore.revokeAllFrom(localIdentity!, userId!);
                            onRevokeAnnotation?.();
                        }}
                    />
                )}
                {canGrantAnnotation && (
                    <ActionRow
                        icon={<PenLine size={15} />}
                        label={grantTarget && isScreenShareTrack(grantTarget) ? t('Allow Annotating on Screen') : t('Allow Annotating')}
                        onClick={() => {
                            annotationStore.grantOnOwnedSurface(localIdentity!, userId!);
                            onRevokeAnnotation?.();
                        }}
                    />
                )}

                {/* ── Server moderator controls ──────────────────────────────────
                    Single-checkbox model: each row is a toggle that reflects the
                    current server-moderation state from the participant metadata.
                    Label stays constant ("Server Mute", "Disable Video", etc.) —
                    the box being filled is what tells the moderator the action
                    is currently applied. Orange (.ctxm-row--mod), not red
                    (.danger) — these toggle on/off, they don't destroy anything. */}
                {canServerMute && (
                    <>
                        <div className="ctxm-sep" />
                        {onServerMuteAudio && (
                            <CheckRow mod icon={<MicOff size={15} />} label={t('Server Mute')} checked={serverMutedAudio} onChange={onServerMuteAudio} />
                        )}
                        {onServerDeafen && (
                            <CheckRow mod icon={<HeadphoneOff size={15} />} label={t('Server Deafen')} checked={serverDeafened} onChange={onServerDeafen} />
                        )}
                        {onServerMuteVideo && (
                            <CheckRow mod icon={<VideoOff size={15} />} label={t('Disable Video')} checked={serverMutedVideo} onChange={onServerMuteVideo} />
                        )}
                        {onServerMuteScreenShare && (
                            <CheckRow mod icon={<MonitorOff size={15} />} label={t('Disable Screen Share')} checked={serverMutedScreenShare} onChange={onServerMuteScreenShare} />
                        )}
                    </>
                )}

                {/* ── Disconnect (MANAGE_CALL_MEMBERS) ─────────────────────────────
                    Sits with the other moderator actions, above Report. Shown only
                    when the viewer may (the call-server context says so) - never
                    on yourself, since every caller of this menu is a remote
                    participant. Asks inline first. */}
                {canDisconnect && (
                    <>
                        <div className="ctxm-sep" />
                        <DisconnectRow
                            displayName={displayName}
                            onConfirm={() => { void callServerCtx!.disconnectMember!(userId!); onClose?.(); }}
                        />
                    </>
                )}

                {userId && (
                    <ActionRow
                        icon={<LinkIcon size={15} />}
                        label={t('Copy User ID')}
                        onClick={() => { copyUserId(userId, (message) => toast.push({ kind: 'error', message })); onClose?.(); }}
                    />
                )}

                {/* Report — last and danger-styled, matching every other
                    report entry point in the app (buildMemberMenu, the
                    friends-list rows, ProfileModal's 3-dot menu). This is
                    the one place a call PARTICIPANT (as opposed to a member
                    list row or a message) can be reported, so it needs to
                    live here rather than assuming the reporter can back out
                    to a member list that may not even apply (DM/group calls
                    have none). */}
                {canReport && (
                    <>
                        <div className="ctxm-sep" />
                        <ActionRow
                            danger
                            icon={<Flag size={15} />}
                            label={t('Report User')}
                            onClick={() => {
                                // Every popover/tile in the call tree already
                                // listens for this to self-close (cross-tile
                                // coordination — see VideoTile.tsx) — reuse it
                                // here instead of adding a dedicated onReport
                                // prop just to dismiss this one.
                                window.dispatchEvent(new Event('close-all-popovers'));
                                appInFront();
                                openReport!(userId!, displayName);
                            }}
                        />
                    </>
                )}
            </div>
        </div>
    );
};

/**
 * The same menu on YOUR OWN stream or card, where almost nothing in PopoverMenu
 * means anything: there is no volume to set on yourself, no one to report, no
 * grant to hand out. A separate shell rather than a flag threading through that
 * component, whose rows all assume a remote participant (see `canReport` above).
 *
 * Everything here is local to this client. "Hide" takes your preview off your own
 * screen and nothing else: the share keeps going out exactly as it was.
 */
export const SelfStreamMenu = ({ displayName, streamRes, ownShare, onHideOwnShareChange, isFilled, onToggleFill, stream, popoverRef, style, onClose }: {
    displayName: string;
    streamRes?: string;
    /** What the share row should offer, or null for no row. */
    ownShare: 'hide' | 'show' | null;
    onHideOwnShareChange?: (hide: boolean) => void;
    isFilled?: boolean;
    onToggleFill?: () => void;
    stream?: FocusedStream;
    popoverRef: React.Ref<HTMLDivElement>;
    style: React.CSSProperties;
    onClose: () => void;
}) => {
    useEscape(onClose);
    const fitRef = useFitInViewport(popoverRef);
    return (
        <div className="cl-kit" {...portalEventWall}>
            <div
                ref={fitRef}
                role="menu"
                aria-orientation="vertical"
                className="ctxm"
                style={{ ...style, ...FIT_STYLE, position: 'fixed', width: 200, maxWidth: '90vw', zIndex: 9999 }}
                onContextMenu={e => e.preventDefault()}
            >
                <div className="ctxm-title" aria-hidden="true">{displayName}</div>
                {streamRes && (
                    <div className="flex items-center justify-between px-[11px] py-1 mb-1 text-[10px]">
                        <span className="text-cl-faint">{t('Resolution')}</span>
                        <span className="ctxm-acc">{streamRes}</span>
                    </div>
                )}
                {onToggleFill && <FillRow isFilled={isFilled} onToggle={() => { onToggleFill(); onClose(); }} />}
                <PopoutRows stream={stream} onClose={onClose} />
                {ownShare && onHideOwnShareChange && (
                    <ActionRow
                        icon={ownShare === 'hide' ? <EyeOff size={15} /> : <Monitor size={15} />}
                        label={ownShare === 'hide' ? t('Hide Screen Share') : t('Show Screen Share')}
                        onClick={() => { onHideOwnShareChange(ownShare === 'hide'); onClose(); }}
                    />
                )}
            </div>
        </div>
    );
};

// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export; splitting the file would only affect dev Fast Refresh, not runtime behaviour
export function calcPopoverPos(rect: DOMRect, view: Pick<Window, 'innerWidth' | 'innerHeight'> = window): { top: number; left: number } {
    const popoverWidth = 200;
    // Conservative max-height matching the modal's content (volume slider +
    // up to ~6 menu rows = ~300 px on the densest popovers). If the actual
    // popover is shorter we just leave a bit of bottom margin — fine.
    const popoverMaxHeight = 320;
    const VIEWPORT_MARGIN = 16;

    const maxLeft = view.innerWidth - popoverWidth - VIEWPORT_MARGIN;
    const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left - (popoverWidth / 2) + (rect.width / 2), maxLeft));

    // Vertical: prefer placing BELOW the avatar (rect.bottom + 8). If that
    // would push off the bottom edge of the window — common in narrow/short
    // windows where avatars live near the bottom of the call panel — flip
    // ABOVE instead. As a last resort (popover taller than the entire
    // viewport) clamp to the top of the screen.
    let top = rect.bottom + 8;
    if (top + popoverMaxHeight > view.innerHeight - VIEWPORT_MARGIN) {
        // Try flipping above
        const flipped = rect.top - popoverMaxHeight - 8;
        top = flipped >= VIEWPORT_MARGIN
            ? flipped
            : Math.max(VIEWPORT_MARGIN, view.innerHeight - popoverMaxHeight - VIEWPORT_MARGIN);
    }
    return { top, left };
}
