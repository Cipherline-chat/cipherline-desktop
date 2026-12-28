import { useSpeakerPromotion } from '../hooks/useSpeakerPromotion';
import { useServerRoster } from '../hooks/useServerRoster';
import { buildMemberRoleSecondary } from '../utils/roleStyle';
import { ListeningOnlyPill } from './modstate/ListeningOnly';
import { useListeningOnlyUntil } from '../hooks/useListeningOnlyUntil';
import { useEchoDetection } from '../hooks/useEchoDetection';
import { ECHO_PROMPT_COPY } from '../utils/echoPrompt';
import { applyPromotion as applyPromotionShared } from '../utils/overflowPriority';
import React from 'react';
import { setOwnCallMedia, OWN_MEDIA_OFF } from '../utils/keysBeats';
import ReactDOM from 'react-dom';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import { PresenceMotion } from './call/presenceMotion';
import { presenceExitContext, CALL_EASE_ENTER, CALL_EASE_EXIT, CALL_EASE_GLIDE, CALL_GLIDE_S } from './call/presenceVariants';
import { callPresenceTracker, presenceNow } from '../utils/callPresenceLifecycle';
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion';
import { useLocalParticipant, useRoomContext } from '@livekit/components-react';
import { useCallRoster } from '../hooks/useCallParticipants';
import { useTileFit, SMALL_TILE_PX, TILE_FIT_GAP_PX } from '../hooks/useTileFit';
import { isAuxCallIdentity, realRemoteCount } from '../utils/shareAudioHelper';
import { BotVoiceStrip } from './call/BotVoice';
import { useMiniappCallSound } from '../miniapps/callsound';
import { AppSoundNotice } from '../miniapps/callsound/AppSoundNotice';
import { ProximityNotice, useProximityCall } from '../miniapps/abilities/proximity/ui';
import { selfCallIntent, deriveSelfIntent } from '../utils/selfCallIntent';
import { setLocalServerDeafened } from '../utils/localServerDeafen';
import { Track, RoomEvent, ParticipantEvent, TrackEvent, RemoteParticipant, RemoteTrackPublication, LocalAudioTrack, LocalVideoTrack, ConnectionState } from 'livekit-client';
import { PCM_RING_WORKLET_SOURCE } from '../utils/pcmRingWorkletSource';
import { Mic, WifiOff, VideoOff, PenOff } from 'lucide-react';
import { ClButton } from './cl';
import * as voiceProcessorManager from '../utils/voiceProcessorManager';
import { liveProcessorSettingsKey } from '../utils/voiceChain';
import { getCallStereo, micPublishBitrate, wantsStereoMic } from '../utils/planMedia';
import { switchCallStereo } from '../utils/micStereoSwitch';
import { CipherlineCameraProcessor, isCameraProcessingNeeded } from '../utils/cameraProcessor';
import type { VoiceSettingsHook } from '../hooks/useVoiceSettings';

import type { ScreenShareOptions } from './ScreenSharePickerModal';
import {
    resolveSSResolution,
    computeSSBitrate,
    senderCaptureSize,
    applyScreenShareSenderParams,
    asScreenShareCodec,
    buildScreenSharePublishOptions,
    decideScreenShareCodec,
    crashStruckShareDecision,
    probeHardwareEncoders,
    retuneScreenShareInPlace,
    captureFrameRateFor,
    captureBoxFor,
    installH264HighPreference,
    watchH264HighStart,
    markH264HighFailed,
    hasH264HighFailed,
    markH264CbSoftware,
    hasH264CbSoftware,
    SCREEN_SHARE_AUDIO_CAPTURE,
    type SenderCreatedSource,
    type ScreenShareCodec,
} from '../utils/screenShare';
import { clampShareFpsFor, maxShareFpsFor, shareHasLowerLayer, noteShareEncoder } from '../utils/screenShare';
import { noteShareEncoderForGpuLoss } from '../utils/gpuRecovery';
import { rendererCrashStruck } from '../utils/rendererCrashStrike';
import { refreshHevcKillSwitch, startHevcKillSwitchPoll } from '../utils/hevcKillSwitch';
import {
    EncoderOverloadWatch, suggestSetting, suggestionInputs, resolveOption, shortOption, sizeChange, overloadEventDetail, overloadNoteDetail, settingKey,
    type OverloadVerdict,
} from '../utils/shareEncoderOverload';
import { KeepAliveGate, engageKeepAlive, supportsKeepAlive, keepAlivePlatformOk, keepAliveDisabled, type KeepAliveHandle } from '../utils/shareKeepAlive';
import { starveNotice, fullscreenClassInFront } from '../utils/shareStarveNotice';
import { secureLocalStore } from '../utils/secureLocalStore';
import { GameStarveWatch, gameInFront, planStarveOffer, starveEventDetail, type StarveVerdict, type BoostState } from '../utils/shareGameStarve';
import { getGamingVideoSnapshot, loadGamingVideoMode, setGamingVideoMode, gamingVideoRestartCopy } from '../utils/gamingVideoMode';
import { canOffer as canOfferGamingBoost, answerOffer as answerGamingBoostOffer, readOfferState as readGamingBoostOffer, writeOfferState as writeGamingBoostOffer } from '../utils/gamingVideoOffer';
import { ShareTxRing, TxRingGate, shareFpsDip } from '../utils/shareSecondRing';
import { logShareTxRing } from '../utils/shareFreezeLog';
import { ShareSoftwareGuard, softwareShareNotice, type ShareSoftwareContext, type EncoderSampleStats } from '../utils/shareSoftwareGuard';
import { getScreenShareCodecPref, getAllowHevc, getShareLowLayerEnabled } from '../utils/streamDiagnosticsPrefs';
import {
    startCamera, applyCameraTier, retuneCamera, republishCamera, watchHardwareCamera, chooseCameraCodec,
    asCameraParticipant, asCameraTrack, recoverStalledCamera, handleCameraDrift, isCameraRepublishing, asCameraCodec, getCameraPublishState,
    type StartCameraOptions, type CameraDriftGate,
} from '../utils/cameraPublish';
import { describeCameraPreviewError } from '../utils/cameraPreview';
import { warnIfMacMediaBlocked } from '../utils/macMediaPermission';
import { EncoderStallDetector, encoderStallSample, ENCODER_STALL_SAMPLE_MS } from '../utils/cameraEncoderStall';
import { markPickerRequested, prefetchDesktopSources } from '../utils/desktopSourceCache';
import { CameraLayeringPolicy, initialLayering, type CameraCodec } from '../utils/cameraQuality';
import {
    HEVC_ATTR, HevcPolicy, formatDecodeCaps, hevcCapableCount, hevcSwitchReason, liveShareWantsHevc, remoteCapsAtTick, roomHevcState, shareWantsHevc, probeHevcDecode, probeHevcEncode,
    hasHevcFailed, markHevcFailed, hasHevcGpuLost, hasHevcRemotePaused, hasHevcCrashStruck, parseDecodeCaps, type HevcMode,
} from '../utils/hevcNegotiation';
import { registerChromiumToNative, registerNativeShareRecovery, nativeStandInPrefersHigh, recoverNativeShareStarved, nativeShareHeldOff } from '../utils/nativeShareRecovery';
import { swapShareCodec, type ShareParticipantLike } from '../utils/shareRepublish';
import { CAPTURE_RETRY_DELAYS_MS } from '../utils/shareCaptureRetry';
import {
    windowFallbackEligible, runWindowFallbackLadder, safeWindowCapture, planMonitorCrop, windowCaptureFailedText,
    parseWindowGeometry, regionMoved, captureEndedError, MONITOR_CROP_NOTICE, CROP_FOLLOW_INTERVAL_MS,
    type MonitorCropPlan, type WindowGeometry,
} from '../utils/windowShareFallback';
import { noteUserCameraAction, noteDeliberateShareChange, noteShareCaptureFailed, registerShareRestarter } from '../utils/mediaSelfStop';
import { nativeEndIsOwn, parseShareCaptureNotice, shareCaptureNoticeText } from '../utils/shareCaptureNotice';
import { shareAudioUnavailableReason, windowAudioUnresolvedNotice } from '../utils/sharePlatformSupport';
import { shareAudioEventDetail, type ShareAudioInput } from '../utils/shareAudioEvent';
import { installShareLowLayerControl, type ShareTrackLike } from '../utils/shareLowLayer';
import { ShareBackgroundProbe, subscribeWindowBackground, isWindowBackground, readShareFpsSnapshot, ratesBetween, type ShareFpsSnapshot } from '../utils/shareBackgroundProbe';
import { SHARE_IDLE_ATTR, planWindowStarve, windowStarveEventDetails, WINDOW_STARVE_SHARER_TEXT, WINDOW_STARVE_ACTION_LABEL } from '../utils/windowShareStarve';
import { chooseQuickShareSource, pickGameWindow } from '../utils/quickShareTarget';
import { mintCaptureGrant, continueCaptureGrant, grantTokenFor, type CaptureGrant, type PendingShare } from '../utils/captureGrant';
import { createCropPipeline, supportsCropPipeline, type CropPipeline } from '../utils/shareCrop';
import { startHdrSharePipeline, parseHdrProbe, fitOutputSize, type HdrSharePipeline } from '../utils/hdrSharePipeline';
import { startNativeSharePipeline, startFailureLatchesNative, type NativeSharePipeline } from '../utils/nativeSharePipeline';
import { ladderNoticeText } from '../utils/nativeShareLadder';
import { overlayFactsFromPortal } from '../utils/screenChoiceMemory';
import { decideShareBackend } from '../utils/nativeShareSelect';
import { mergeFpsCeiling, chromiumPathFpsCap, capFrameRate } from '../utils/linuxShareDefaults';
import { nativeShareLikely } from '../utils/linuxShareCaps';
import { nativeShareBitrate } from '../utils/nativeShareAutoBitrate';
import { nextNativeShareProven, nextNativeShareExplicitlyOff, primeNextNativeShareDefault, forgetNextNativeShareAnswer, getNativeShareEnabled, getNextNativeShareEnabled, getNativeShareRestoreToken, setNativeShareRestoreToken, nativeRestoreTokenFor } from '../utils/nativeSharePrefs';
import { e2eeWorkerOf } from '../utils/e2eeSenderCodec';
import { setNativeShareLive } from '../utils/nativeShareLive';
import { sliceRect, cropRectFor, layoutChoices, aspectOf, isUltrawide, type CropLayout, type RegionLayout, type ShareLayout } from '../utils/shareLayout';
import { planEncode } from '../utils/shareEncoderLimits';
import {
    retuneLiveShare, applyLiveSelection, applyQualityAfterSwap, qualityEventDetails, resolutionChangeNeedsFresh, liveFrameUnchanged, sourceSwapNeedsFresh,
    isAudioOnlyChange, audioPlusQualityNeedsFresh,
    type LiveShareApplier,
} from '../utils/shareLiveRetune';
import { portalRetuneTouchesCapture, type CaptureAsk } from '../utils/portalCapturePlan';
import { cameraShareCapPlan, applyCameraShareCap } from '../utils/cameraShareCap';
import { publishScreenShareSettled, settleCaptureSize, settleEventDetails, fmtSize, waitForFirstFrameSize, type SettledCapture } from '../utils/shareFirstFrame';
import { shareRepublishSignal, announceShareSwap, type RepublishRun } from '../utils/shareRepublishSignal';
import { probeShareSource } from '../utils/shareSourceProbe';
import {
    captureViaPortal, captureHandshakeMs, shouldProbeNewSource, cancelStopsSwap, canReuseLiveCapture,
    shouldAcquireBeforeTeardown, canReuseCropCapture, portalCaptureRequest, readCaptureCeiling, portalRestoreListed,
    PORTAL_FIRST_FRAME_WAIT, portalChooserClosedError,
} from '../utils/sharePlatformSupport';
import { newPortalSourceId, isPortalSourceId } from '../utils/portalSource';
import { useShareHoldIds } from '../hooks/useShareHold';
import { sharePublications } from '../utils/shareHold';
import {
    ShareStatsSampler, ShareEncoderWatchdog, decideStallAction, stallToastCopy, type EncoderStall,
    diagnoseNoFrames, decideCaptureStallAction, captureStallNotice, type NoFramesDiagnosis, type StatsLike as ShareStatsLike,
} from '../utils/shareHealth';
import { ShareCodecDriftWatch, CodecDriftWatch, codecDriftNotice, DRIFT_REPUBLISH_COOLDOWN_MS, driftRepublishAllowed, sentEncoderKey } from '../utils/shareCodecDrift';
import {
    softwareHoldBudget, planSoftwareHold, isHardwareShareCodec, causeForHevcSwitch, softwareHoldNotice,
    shareQualityEvent, logShareQuality, type ShareFallbackCause,
} from '../utils/shareQualityPlan';
import { noteLinuxHwEncodeFailure } from '../utils/linuxHwEncode';
import { fetchForegroundDiag, foregroundLogFields, type ForegroundDiag } from '../utils/foregroundInfo';
import { logCallEvent } from '../utils/callEventLog';
import { AloneGuard, aloneLeaveMinutes, getAloneLeaveSetting, readAlonePresence, subscribeAlonePresence, useAloneLeaveSetting } from '../utils/aloneLeave';
import { AloneUpstream, pauseAudioUpstream, resumeAudioUpstream, type UpstreamRoomLike } from '../utils/aloneUpstream';
import { getCameraQualityTier, getCameraCodecPref, subscribeCameraQualityPrefs, useIncomingVideoMode } from '../utils/cameraQualityPrefs';
import { chooseDecodedSet, decodeCapFor } from '../utils/remoteVideoQuality';
import { parseMainDiagnostics, parseCaptureTiming, setScreenShareSession, updateScreenShareSession, getScreenShareSession, subscribeScreenShareSession } from '../utils/screenShareDiagnostics';
import { resolveShareRef, claimShareOnce } from '../utils/shareRef';
import { shouldAutoFocusWatchedShare } from '../utils/shareAutoFocus';
import { CaptureBoundWatch, captureBoundNotice, shareKindOf } from '../utils/shareCaptureBound';
import { getInputIdleMs } from '../utils/inputRecency';
import { capKbpsFromEncodings, readShareNetSnapshot } from '../utils/shareNetStats';
import { ShareCeilingGovernor, applyShareCeiling } from '../utils/shareCeilingGovernor';
import { ShareCollapseWatch } from '../utils/shareCollapseWatch';
import { installShareStartBitrate, rearmShareFloor, readUplinkHintKbps, recordUplinkSample, shareStartKbps, type StartBitrateParticipant } from '../utils/shareStartBitrate';
import { ShareStartTracker, describeShareStartError, type ShareStartOutcome } from '../utils/screenShareStartState';

/** The subset of RTCOutboundRtpStreamStats used for screenshare frame-rate
 *  diagnostics. All optional — several are non-standard-but-widely-implemented
 *  and none are guaranteed to be populated on a given sample. */
interface ScreenShareSendStats {
    type?: string;
    kind?: string;
    framesPerSecond?: number;
    frameWidth?: number;
    frameHeight?: number;
    qualityLimitationReason?: string;
    encoderImplementation?: string;
}
import { ShareNotice } from './ShareNotice';
import { AloneLeaveDialog } from './call/AloneLeaveDialog';
import { ShareOverloadOffer, type ShareOverloadOfferProps } from './call/ShareOverloadOffer';
import { acquireCallOfferSlot, releaseCallOfferSlot, callOfferSlotHolder } from '../utils/performanceOffer';
import axios from 'axios';
import { apiUrl } from '../utils/apiPath';
import { EncryptedAvatar } from './EncryptedAvatar';
import { CallEncryptionIndicator, type CallEncryptionIndicatorMode } from './server/CallEncryptionIndicator';
import { ScreenSharePickerModal } from './lazyScreens';
import { VideoTile, subscribeFastSpeaking } from './call/VideoTile';
import { AloneEcho } from './call/AloneEcho';
import { ParticipantCard } from './call/ParticipantCard';
import { CallAppCards } from './call/CallAppCards';
import { ScreenShareGate } from './call/ScreenShareGate';
import { withoutIdentity, focusAfterStopWatching, unsubscribeShareTracks } from '../utils/stopWatchingScreenshare';
import { scheduleWatchPrune, pruneToActive, activeIdSet, WATCH_PRUNE_GRACE_MS } from '../utils/shareWatchPrune';
import { AudioOnlyStrip } from './call/AudioOnlyStrip';
import { CallPeopleLine } from './call/CallPeopleLine';
import { ControlBar } from './call/ControlBar';
import { FocusedStreamBanner } from './call/FocusedStreamBanner';
import { CallPopout, CallPopoutNote } from './call/popout/CallPopout';
import { InBothWindows } from './call/popout/InBothWindows';
import { callPopout, useCallPopout } from './call/popout/popoutController';
import { TalkingVideo } from './call/pip/TalkingVideo';
import { callVideoPlace } from '../utils/callPlacement';
import { FullscreenOverlay } from './call/FullscreenOverlay';
import { CallViewOverride, useCallContextSafe } from '../contexts/CallContext';
import { useCallTelemetrySettersSafe } from '../contexts/callTelemetrySlices';
import { useCallStats } from '../hooks/useCallStats';
import { useLocalPublicationSid } from '../hooks/useLocalPublicationSid';
import { Permissions } from '@cipherline/shared';
import { annotationStore } from '../utils/annotationStore';
import { useDesktopAnnotationOverlay } from '../hooks/useDesktopAnnotationOverlay';
import { isDesktopOverlayCaptured, onDesktopOverlayCapturedChange, getOverlayStatus, onOverlayStatusChange, answerScreenChoice, forgetScreenAnswer } from '../utils/desktopAnnotationOverlay';
import { capturedAttributePatch, overlayStateAttributePatch } from '../utils/annotationOverlayCapture';
import { ScreenChoiceDialog } from './call/ScreenChoiceDialog';
import { useSharerOverlayNote } from '../hooks/useSharerOverlayNote';
import { useLinuxShareIntroTrigger, useGpuShareIntroTrigger } from '../utils/linuxShareIntro';
import { useQueuedCallOfferSlot } from '../hooks/useCallNoticeLayer';
import { parseParticipantMetadata, type ParticipantMeta } from '../utils/participantMetadata';
import {
    writeWatchedShares,
    reduceViewerCues,
    initialViewerCueState,
} from '../utils/screenShareViewers';
import { useScreenShareViewers } from './call/useScreenShareViewers';
import {
    UNPROCESSED_TRACK_SETTINGS,
    hasRealDeviceInfo,
    micCaptureConstraints,
    resolveEchoCancellation,
    resolveMicDeviceId,
} from '../utils/audioInput';
import { DEFAULT_CAMERA_ID, pickCameraDeviceId, resolveCameraDeviceId } from '../utils/cameraInput';
import {
    shouldUseExactConstraint,
    buildSwitchOutcome,
    formatDeviceSwitchLog,
    describeSwitchFailure,
    readCaptureDeviceId,
    type DeviceSwitchOutcome,
} from '../utils/deviceSwitch';
import {
    createMicDeviceSync,
    readCaptureTrack,
    setRoomEchoCancellation,
    type MicDeviceSync,
    type MicTrackLike,
    type RawCaptureTrackLike,
} from '../utils/micDeviceSync';
import { logMicCapture } from '../utils/voiceDiagLog';
import { useNotificationPrefs } from '../contexts/NotificationContext';
import { playSound } from '../utils/notificationSounds';
import { LocalScreenShareTile } from './call/LocalScreenShareTile';
import { useToast } from '../contexts/ToastContext';
import {
    callMediaCarry, decideCarriedMedia, carryStoppedToast, canPublishSource, stopCapture,
    PROTO_SOURCE_CAMERA, PROTO_SOURCE_SCREEN_SHARE, type LiveMediaSnapshot,
} from '../utils/callMediaCarry';
import { reapplyOutputDevice, setOutputDeviceFallbackHandler } from '../utils/audioOutput';
import type { DeviceHint } from '../utils/deviceResolve';
import { SilenceWatchdog, type SilenceWatchdogState } from '../utils/audioSilenceWatchdog';
import { readOutboundAudio, type WireReading } from '../utils/outboundAudioStats';
import { reportBeta } from '../utils/betaDiagnostics/reporter';
import { takePipelinePeak } from '../utils/micLevelRegistry';
import { flatRecordEqual } from '../utils/flatRecordEqual';
import { ROSTER_ONLY } from '../utils/callRosterEvents';
import { setCallParticipantSpeaking, clearCallSpeaking } from '../utils/callSpeakingStore';
import { isKeyComboClaimed } from '../utils/keyClaims';
import { HoldMicController } from '../utils/holdMic';
import { getPttUiState, setPttUiState, resetPttUiState, subscribePttUiState, usePttUiState, selfMicShownMuted } from '../utils/pushToTalk';
import { ELEVATED_GAME_HINT, holdKeyFocusNote, supportFromSetResult } from '../utils/holdKeys';
import { attachFocusedHoldKey, firstTimeThisCall } from '../utils/holdKeyListeners';
import { canPublishMicrophone } from '../utils/livekitPublishGrants';
import { serverMuteGateFor, metadataServerMuted, type ServerMuteContext, type ServerMuteMic } from '../utils/serverMuteGate';
import { ServerMutedNotice } from './call/ServerMutedNotice';
import { useScreenShareAudioSubscriptions } from '../hooks/useScreenShareAudioSubscriptions';
import { unencryptedDisplayNames } from '../utils/remoteE2EEWatch';
import * as i18n from '../i18n';

interface SidebarConferenceProps {
    token: string;
    sessionId?: string;
    activeChatTitle?: string;
    activeChatAvatarUrl?: string;
    /** User ID of the remote participant — used to render the colour-derived
     *  avatar fallback in the ringing tile when no custom avatar is set. */
    activeChatUserId?: string;
    localAvatarUrl?: string;
    isGroup?: boolean;
    /** Skip the ringing/connecting animation and treat the room as live immediately.
     *  Use for always-on voice channels where there is no "call initiator" concept. */
    noRinging?: boolean;
    /** True for a Huddle call. `sessionId` for a huddle is a huddle_calls.call_id,
     *  not a call_sessions row — POSTing it to /calls/:id/end 404s (that table has
     *  no matching row). Huddle teardown-when-empty already happens correctly and
     *  separately via HuddlesService.leaveCall (see Dashboard's handleDisconnectCall
     *  → handleLeaveHuddleCall, triggered through this component's own onLeave
     *  callback) — this flag just stops handleLeave from ALSO firing the
     *  regular-call end-of-call POST that doesn't apply here. */
    isHuddle?: boolean;
    /** `deliberate` = the user chose to leave (Leave button / hotkey). Absent or
     *  false for every automatic leave (inactivity). It rides to the server, where
     *  it is the only thing that can end a call whose creator asked for that. */
    onLeave: (wasLastPerson: boolean, deliberate?: boolean) => void;
    /** Fired when the local solo-inactivity countdown starts/stops (see the
     *  "Solo inactivity kick" effect below). Lets Dashboard know a matching
     *  server-side `call:solo_kick` for THIS session is redundant — the client
     *  is already handling (or about to handle) its own removal — so it can
     *  suppress the duplicate SoloKickDialog. No design doc covers this
     *  overlap (checked docs/server-feature-design-notes.md — silent on solo-
     *  kick); see the effect below and Dashboard.tsx's soloKickEvent effect
     *  for the reasoning. */
    onInactivityWarning?: (active: boolean) => void;
    onFocusedStreamChange?: (active: boolean) => void;
    voice?: VoiceSettingsHook;
    /** userId → hex role colour forwarded to each ParticipantCard. */
    memberRoleColors?: Record<string, string | null>;
    /** userId → avatar attachment ID for all server members in this voice/huddle call's
     *  server. Pre-seeds fallbackAvatars so VideoTile always has the avatar even when
     *  LiveKit participant metadata hasn't propagated yet. */
    memberAvatarMap?: Record<string, string | null>;
    /** True when the local user has MUTE_MEMBERS in the active server. Only applies
     *  to server voice/huddle calls — DM and group calls pass undefined/false. */
    canServerMute?: boolean;
    /** Forwarded to ParticipantCard → PopoverMenu for server-side track muting. */
    onServerMuteTrack?: (targetUserId: string, trackType: 'audio' | 'video' | 'screenshare' | 'deafen', muted: boolean) => void;
    /** Resolved channel permissions for the call's voice/huddle channel. When
     *  provided, controls (mic / camera / screen-share) are pre-disabled when
     *  the user lacks SPEAK / VIDEO / SCREEN_SHARE. LiveKit also enforces these
     *  at the room level — this is purely UX so the user sees a clear "no
     *  permission" cue instead of a control that silently fails to unmute.
     *  Undefined for DM/group calls (no per-channel permission concept). */
    channelPermissions?: bigint;
    /** The server this call belongs to (null for a DM / group call): lets the call say "Listening only until..." while I am timed out there. */
    callServerId?: string | null;
    /** Small in-call encryption indicator (amber warning only — the steady-
     *  state "Encrypted" pill was removed 2026-09-08, see the render site
     *  below; the Huddle channel row now carries that). CallPane only ever
     *  mounts once a real key is confirmed — for a Calls-channel call via
     *  callsChannelGate reaching 'connect', for DM/group/huddle calls
     *  because call_key is installed before activeCall is ever set — so
     *  this is always 'connected' or 'degraded', never a loading state, but
     *  only 'degraded' is still rendered — and only when no participant is
     *  publishing in the clear, since `unencryptedIdentities` below takes
     *  precedence over it. See CallEncryptionIndicator.tsx. */
    encryptionIndicatorMode: Extract<CallEncryptionIndicatorMode, 'connected' | 'degraded'>;
    /** Identities of REMOTE participants publishing unencrypted media — peers
     *  on a build older than 1.0.13, which cannot encrypt call media. Resolved
     *  to display names here (the identity is a user id and means nothing to a
     *  human). Empty/undefined is the normal case. See utils/remoteE2EEWatch.ts. */
    unencryptedIdentities?: string[];
    /** Remote participants whose frames are labelled GCM but fail to decrypt here: NOT plaintext, worded "can't read". */
    undecryptableIdentities?: string[];
    /** Instant join: mute / deafen pressed on the joining controls before the
     *  room connected (Dashboard's JoiningControlBar). Read once, at mount —
     *  CallPane only mounts this component after the room connects and
     *  passes these to that FIRST mount only, so a later mid-call remount
     *  (portal target moved) never re-applies them. */
    initialMuted?: boolean;
    initialDeafened?: boolean;
    /** Instant join: this mount takes over from the joining placeholder
     *  (call/JoiningCallView.tsx), which already shows this exact layout — so
     *  skip the entrance fades/drifts on this first render, or the hand-over
     *  would flash (content disappearing, then fading back in). Only the
     *  first render reads it; later joins/leaves animate as always. */
    instantEnter?: boolean;
}

// Tile entry/exit: fade + slight upward drift for a grounded, spatial feel.
// New participants drift up from slightly below their final position; departing
// ones fade out with a small upward nudge (not downward — they're "leaving",
// not "falling"). Layout animation (framer-motion `layout` prop) handles the
// sibling reflow when a participant joins or leaves; these variants only own
// the opacity/transform of the tile itself, not its position in the list.
// Opacity-only — tiles fade in/out at their natural position.  The huddle card
// wrapper (motion.div one level up) owns the spawn-timing delay so that the
// height spring makes room first; these variants handle in-call arrivals/exits.
const tileItemVariants = {
    initial: { opacity: 0 },
    animate: {
        opacity: 1,
        transition: { duration: 0.2, ease: CALL_EASE_ENTER },
    },
    exit: {
        opacity: 0,
        transition: { duration: 0.14, ease: CALL_EASE_EXIT },
    },
};
/**
 * Video-tile entrance/exit for the call's tile strips (voice-channel portal and
 * DM/group inline). Same entrance as tileItemVariants; the EXIT collapses the
 * tile's height instead of only fading it.
 *
 * Why: when a stream is focused (or a camera stops) its tile leaves the strip,
 * and everything under the strip — the rest of the panel, the search bar —
 * moves up by that tile's height. With a fade-only exit (and popLayout taking
 * the tile out of the flow at once) that move was a one-frame snap, out of step
 * with the fade and with the focus banner. Keeping the tile in the flow while
 * its height eases to 0 turns the snap into one continuous glide, and the same
 * curve/duration drives the wrapper's padding and the siblings' layout moves so
 * they all arrive together. Measured in a browser harness mirroring this
 * structure: the old exit moved the panel 178 px in one frame; this one eases
 * it over ~0.32 s (20 frames) with no step at the end.
 */
/** useSyncExternalStore before the Room exists: nothing to subscribe to. */
const noopSubscribe = () => () => { /* no gate yet */ };

const OVERLOAD_OFFER_SLOT = 'share-overload';
/** The sharer's "drawings won't show on your screen" card (utils/sharerOverlayNotice.ts). */
const SHARER_OVERLAY_SLOT = 'sharer-overlay-off';
const SIDEBAR_GLIDE_S = CALL_GLIDE_S;
const SIDEBAR_GLIDE_EASE = CALL_EASE_GLIDE;
/**
 * `gapPx` is the flex `gap` of the column the tile sits in. The gap beside a
 * tile is not part of the tile, so collapsing only its height left that gap
 * standing until the tile unmounted, and the content below finished the glide
 * with a one-frame 8 px (6 px in the camera strip, 12 px inline) snap. Easing a
 * matching negative bottom margin in with the height makes the tile's net
 * footprint reach exactly 0 on the last frame, so the unmount moves nothing.
 * (Every column these sit in keeps a sibling after the tiles — the overflow
 * sentinel, or another tile — so there is always one gap to cancel.)
 */
const tileGlideVariants = (gapPx: number) => ({
    initial: { opacity: 0 },
    animate: {
        opacity: 1,
        marginBottom: 0,
        transition: { duration: 0.2, ease: [0.22, 1, 0.36, 1] as const },
    },
    exit: {
        opacity: 0,
        height: 0,
        marginBottom: -gapPx,
        overflow: 'hidden' as const,
        transition: {
            opacity: { duration: 0.12, ease: [0.4, 0, 1, 1] as const },
            height: { duration: SIDEBAR_GLIDE_S, ease: SIDEBAR_GLIDE_EASE },
            marginBottom: { duration: SIDEBAR_GLIDE_S, ease: SIDEBAR_GLIDE_EASE },
        },
    },
});
/** Portal strip (`gap-2`), the camera strip inside it (`gap-1.5`), inline (`gap-3`). */
const portalTileGlide = tileGlideVariants(8);
const camStripTileGlide = tileGlideVariants(6);
const inlineTileGlide = tileGlideVariants(12);

// While the call is in its own window no video is large in the app. What was large stays noted, and comes back with the call.
const NOTHING_LARGE_HERE = { focusedStream: null } as const;
const AS_IT_IS = {} as const;
// Pure fade for the ping pill, mic device-change banner, screenshare notice,
// audio-only strip, ringing tile — pop in at their position, no slide, no
// delay. Same reasoning as tiles.
const sidebarPillVariants = {
    initial: { opacity: 0 },
    animate: { opacity: 1, transition: { duration: 0.24, ease: [0.22, 1, 0.36, 1] as const } },
    exit:    { opacity: 0, transition: { duration: 0.16, ease: [0.4, 0, 1, 1] as const } },
};

/** How a share start was asked for. `fresh`: a new publication (new sender, new encoder).
 *  `carried`: a moderator's move brought this capture over from the previous call
 *  (utils/callMediaCarry.ts) - publish it instead of capturing again. */
/** The live screen-share capture's size, from its track settings (undefined = not reported). */
function liveShareCaptureSize(lp: { getTrackPublication(source: Track.Source): { track?: unknown } | undefined }): { width: number; height: number } | undefined {
    const st = (lp.getTrackPublication(Track.Source.ScreenShare)?.track as { mediaStreamTrack?: MediaStreamTrack } | undefined)?.mediaStreamTrack?.getSettings?.();
    return st?.width && st?.height ? { width: st.width, height: st.height } : undefined;
}

interface ShareStartOpts { fresh?: boolean; carried?: MediaStreamTrack | null }

/** GPU vendors from main (for the NVIDIA rule in decideCameraCodec), time-boxed. */
function cameraGpuVendors(): Promise<readonly { vendor: string }[] | null> {
    const ask = window.electronAPI?.getScreenShareDiagnostics?.('')
        .then(v => parseMainDiagnostics(v)?.gpus ?? null)
        .catch(() => null) ?? Promise.resolve(null);
    return Promise.race([ask, new Promise<null>(res => setTimeout(() => res(null), 750))]);
}

const EMPTY_ROLE_SECONDARY: Record<string, string> = {};

export const SidebarConference = ({
    token, onLeave, onInactivityWarning, localAvatarUrl, activeChatAvatarUrl, activeChatUserId, activeChatTitle, sessionId, isGroup, noRinging, isHuddle, onFocusedStreamChange, voice, memberRoleColors,
    memberAvatarMap, canServerMute, onServerMuteTrack, channelPermissions, callServerId, encryptionIndicatorMode, unencryptedIdentities, undecryptableIdentities,
    initialMuted, initialDeafened, instantEnter,
}: SidebarConferenceProps) => {
    // ── In-call permission flags (P13) ──────────────────────────────────────
    // SPEAK/VIDEO/SCREEN_SHARE control whether the user can publish their own
    // tracks. LiveKit enforces these at the room level (publish requests are
    // rejected) but the UI should disable the buttons up-front. Default is
    // permissive (true) when channelPermissions is undefined — either we're in
    // a DM/group call or per-channel perms haven't loaded yet; LiveKit is the
    // safety net.
    const listeningOnlyUntil = useListeningOnlyUntil(callServerId);
    // Gradient role colours: end colour per participant, from the call server's roster.
    const callRoster = useServerRoster(callServerId);
    const memberRoleSecondary = React.useMemo(
        () => (callRoster ? buildMemberRoleSecondary(callRoster.members, callRoster.roles) : EMPTY_ROLE_SECONDARY),
        [callRoster],
    );
    const canSpeak       = channelPermissions === undefined
                           || !!(channelPermissions & Permissions.SPEAK);
    const canVideo       = channelPermissions === undefined
                           || !!(channelPermissions & Permissions.VIDEO);
    const canScreenShare = channelPermissions === undefined
                           || !!(channelPermissions & Permissions.SCREEN_SHARE);
    // ANNOTATE gates asking to draw on someone's stream (the streamer's grant
    // is still required). Same permissive default as the others: DM/group
    // calls have no roles. Pushed to the annotation store so every remote
    // tile's "Ask to draw" reads one flag instead of threading a prop
    // through three render sites.
    const canAnnotate    = channelPermissions === undefined
                           || !!(channelPermissions & Permissions.ANNOTATE);
    React.useEffect(() => { annotationStore.setCanRequest(canAnnotate); }, [canAnnotate]);
    // ────────────────────────────────────────────────────────────────────────
    // Roster/track events only — see utils/callRosterEvents.ts (the default
    // re-rendered this whole tree on every active-speaker update).
    const participants = useCallRoster(ROSTER_ONLY);
    const { localParticipant } = useLocalParticipant();
    const room = useRoomContext();
    // ── Join / leave animation lifecycle (components/call/presenceMotion) ───
    // Fed the real roster after the fact; it never gates or delays call logic.
    // Held per call session outside this component because this component
    // remounts when its portal root moves — the tracker remembers who has
    // already been animated in, so a remount / layout switch never replays a
    // join. Your own tile gets the join animation when this view is the first
    // thing you see of the call (not after the instant-join placeholder, which
    // already showed you arriving).
    const presenceTracker = callPresenceTracker(sessionId || room?.name || 'call', {
        selfJoinIds: !instantEnter && localParticipant ? [localParticipant.identity] : [],
    });
    const presenceReducedMotion = usePrefersReducedMotion();
    presenceTracker.setReducedMotion(presenceReducedMotion);
    presenceTracker.observe(participants.map(p => p.identity), presenceNow());
    // AnimatePresence `custom` for exiting tiles: was this an actual leave?
    const presenceExit = React.useMemo(() => presenceExitContext(presenceTracker), [presenceTracker]);
    const callCtx = useCallContextSafe();
    // Setters only — see useCallTelemetrySettersSafe: subscribing to the
    // telemetry VALUE re-rendered this whole tree after each of its own pushes.
    const telemetryCtx = useCallTelemetrySettersSafe();
    const callStats = useCallStats();
    const toast = useToast();
    const notifPrefs = useNotificationPrefs();
    // useNotificationPrefs() returns { prefs, updatePrefs, resetPrefs } — the
    // sound settings are nested under .prefs, not flattened onto the hook
    // result. A stale `{ sounds_enabled: notifPrefs.sounds_enabled, ... }`
    // call site below had been reading undefined for all three fields, which
    // playSound's `if (prefs && !prefs.sounds_enabled) return` treats as
    // "sounds off" — the existing leave-call sound has been silently
    // no-op'ing. Every playSound call in this file should build its prefs
    // arg from soundsPrefs(), not notifPrefs directly.
    //
    // It hands over the WHOLE prefs object rather than picking out the three
    // fields playSound happened to need at the time. NotificationPrefs is a
    // superset of SoundsPrefs, so this is the same value with one fewer way to
    // go wrong: the field-picking version silently dropped `sound_groups` when
    // sound groups were added, and every cue in this file (join/leave/mute/
    // deafen/camera) belongs to the group those prefs gate.
    const soundsPrefs = () => notifPrefs.prefs;

    // Extract stable setter references — useState setters never change identity,
    // so these are safe deps that won't cause loops when the context value re-creates.
    // Telemetry setters come from CallTelemetryContext to avoid 30 Hz re-renders
    // on low-freq consumers (ControlBar, FullscreenOverlay, etc.).
    const setCallStatsCtx           = telemetryCtx?.setCallStats;
    const setParticipantTracksCtx   = telemetryCtx?.setParticipantTrackStates;
    const setParticipantMetadataCtx = telemetryCtx?.setParticipantMetadata;
    const setLocalMutedIdsCtx       = callCtx?.setLocalMutedIds;
    const setHiddenVideoIdsCtx      = callCtx?.setHiddenVideoIds;
    const setHiddenScreenShareIdsCtx = callCtx?.setHiddenScreenShareIds;
    const setWatchedScreenShareIdsCtx = callCtx?.setWatchedScreenShareIds;
    const setFocusedStreamCtx = callCtx?.setFocusedStream;
    const registerLocalToggles      = callCtx?.registerLocalToggles;

    // Push live stats into CallContext so HuddleButton (outside LiveKit tree) can read them.
    React.useEffect(() => {
        setCallStatsCtx?.(callStats);
    }, [setCallStatsCtx, callStats]);

    // Stable dependency string keyed on every participant's metadata. LiveKit's
    // ParticipantMetadataChanged event mutates participant.metadata in place
    // without changing the participants[] reference, so an effect deps array
    // of just [participants] doesn't re-fire on metadata-only changes. This
    // string changes whenever any participant's metadata mutates.
    const metadataKey = participants
        .map(p => `${p.identity}:${p.metadata ?? ''}`)
        .join('|');

    // Push per-participant track states + parsed metadata into CallContext so
    // the outside-call participant list (ServerContextPanel huddle/voice rows)
    // can show camera/screenshare badges AND red server-moderation badges, plus
    // pre-fill the checkbox state in the right-click moderation menu.
    //
    // This is the ONLY place that data reaches ServerContextPanel from — for
    // huddles specifically, SidebarConference's own reliable per-participant-
    // event rows are display:none (Dashboard.tsx hides #call-sidebar-root for
    // isHuddle) and ServerContextPanel's roster is what's actually on screen.
    // It used to re-derive solely off `participants`/`metadataKey` (both from
    // useParticipants()), which itself only refreshes on a subset of LiveKit
    // room events — a reconnect can buffer one of those and drop it without
    // replay, silently freezing this snapshot with no self-heal until
    // something UNRELATED happens to change the participants array reference
    // again. That's the "I don't see someone mute/deafen until I reload" bug.
    // Attaching direct per-participant listeners below (the same TrackMuted/
    // Unmuted/Published/Unpublished/MetadataChanged events ParticipantCard's
    // useIsMicMuted / useParticipantMetadata already subscribe to reliably)
    // makes this self-healing regardless of what useParticipants() does.
    // The roster itself, stable across every room event that leaves it alone.
    // useParticipants() hands back a NEW array on ActiveSpeakersChanged,
    // ConnectionQualityChanged and a dozen other room events, and the effect
    // below used to key on that array — so in a talking call it tore down and
    // rebuilt every participant listener (and every fast-speaking analyser
    // subscription) several times a second, and pushed a fresh snapshot each
    // time. Everything the snapshot shows is delivered by the per-participant
    // listeners it attaches, so re-attaching only when someone joins/leaves
    // (or a participant object is replaced on reconnect — hence the sid) loses
    // nothing.
    const rosterKey = participants.map(p => `${p.identity}#${p.sid}`).join('|');
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const rosterParticipants = React.useMemo(() => participants, [rosterKey]);
    React.useEffect(() => {
        if (!setParticipantTracksCtx && !setParticipantMetadataCtx) return;
        const participants = rosterParticipants;

        // Fast (analyser-based) speaking state per identity. LiveKit's
        // isSpeaking/isSpeakingChanged lags — server Active Speaker Detection
        // updates for REMOTE participants arrive ~1s apart — which made the
        // avatar-ring "voice activity" indicator outside the call tree
        // (ServerContextPanel's voice/Calls rosters, FloatingHuddleCard) feel
        // sluggish next to VideoTile's ring, which uses the same fast path via
        // useFastIsSpeaking. subscribeFastSpeaking is the non-hook twin of that
        // hook — needed here because this effect subscribes a variable number of
        // participants in a loop — and shares VideoTile's ref-counted analyser.
        //
        // Speaking goes to its own per-identity store (utils/callSpeakingStore.ts),
        // NOT into the telemetry snapshot below: it flips several times a second
        // per talker, and every snapshot change re-rendered every subscriber in
        // full (the whole server panel + member list) to move one ring.
        const push = () => {
            const tracks: Record<string, { hasCamera: boolean; hasScreenShare: boolean; isMuted: boolean }> = {};
            const metas: Record<string, ParticipantMeta> = {};
            for (const p of participants) {
                const camPub = p.getTrackPublication(Track.Source.Camera);
                const ssPub  = p.getTrackPublication(Track.Source.ScreenShare);
                tracks[p.identity] = {
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                    hasCamera:      !!(camPub && !camPub.isMuted && (camPub as any).track),
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                    hasScreenShare: !!(ssPub  && !ssPub.isMuted  && (ssPub  as any).track),
                    // Mirror the mic mute state so ServerContextPanel participant rows
                    // can show a red MicOff badge for self-muted participants without
                    // needing to be inside the LiveKit room themselves.
                    // Your OWN entry follows push-to-talk (idle is not "muted"); everyone else's is the track.
                    isMuted:        p.isLocal ? selfMicShownMuted(getPttUiState(), p.isMicrophoneEnabled) : !p.isMicrophoneEnabled,
                };
                metas[p.identity] = parseParticipantMetadata(p.metadata);
            }
            // Keep the previous object when nothing a reader can see changed:
            // this runs on every participant event, and an unconditional set
            // re-rendered every roster subscriber each time.
            setParticipantTracksCtx?.(prev => (flatRecordEqual<object>(prev, tracks) ? prev : tracks));
            setParticipantMetadataCtx?.(prev => (flatRecordEqual(prev, metas) ? prev : metas));
        };

        push();
        const unsubscribeFastSpeaking: Array<() => void> = [];
        for (const p of participants) {
            p.on(ParticipantEvent.TrackMuted,                push);
            p.on(ParticipantEvent.TrackUnmuted,               push);
            p.on(ParticipantEvent.TrackPublished,             push);
            p.on(ParticipantEvent.TrackUnpublished,           push);
            // useParticipants() returns local AND remote participants (the
            // library's own docs say so), and TrackPublished/TrackUnpublished
            // fire only on a RemoteParticipant — the local participant emits
            // localTrackPublished/localTrackUnpublished instead. Without these
            // two, YOUR OWN camera or screen share starting never refreshed
            // this shared snapshot, so anything reading participantTracksCtx
            // saw stale state for you until an unrelated push() happened to
            // run. Same omission as the two hooks in call/VideoTile.tsx.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
            p.on(ParticipantEvent.LocalTrackPublished as any,   push);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
            p.on(ParticipantEvent.LocalTrackUnpublished as any, push);
            p.on(ParticipantEvent.ParticipantMetadataChanged, push);
            setCallParticipantSpeaking(p.identity, p.isSpeaking);
            unsubscribeFastSpeaking.push(subscribeFastSpeaking(p, (speaking) => {
                setCallParticipantSpeaking(p.identity, speaking);
            }));
        }
        // A push-to-talk state change (key down/up, Mute pressed) moves no LiveKit event when it only flips the
        // indicator, so the snapshot subscribes to it directly.
        const unsubscribePtt = subscribePttUiState(push);
        return () => {
            unsubscribePtt();
            for (const p of participants) {
                p.off(ParticipantEvent.TrackMuted,                push);
                p.off(ParticipantEvent.TrackUnmuted,               push);
                p.off(ParticipantEvent.TrackPublished,             push);
                p.off(ParticipantEvent.TrackUnpublished,           push);
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                p.off(ParticipantEvent.LocalTrackPublished as any,   push);
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                p.off(ParticipantEvent.LocalTrackUnpublished as any, push);
                p.off(ParticipantEvent.ParticipantMetadataChanged, push);
            }
            unsubscribeFastSpeaking.forEach(unsub => unsub());
            // Re-seeded by the next run (subscribeFastSpeaking reports the
            // current state on subscribe); a participant who left stays off.
            for (const p of participants) setCallParticipantSpeaking(p.identity, false);
        };
    // rosterParticipants/metadataKey are the deps — the roster itself changes
    // (join/leave) needs to re-attach listeners, and metadataKey still covers
    // the common-path re-render for free without waiting on that reattach.
    }, [setParticipantTracksCtx, setParticipantMetadataCtx, rosterParticipants, metadataKey]);

    // Clear the shared snapshot on unmount (call ends). CallProvider is
    // mounted once for the whole session (Dashboard.tsx), so without this,
    // ServerContextPanel would keep showing a PREVIOUS call's frozen
    // mute/deafen/camera/speaking badges until the app is reloaded.
    React.useEffect(() => {
        return () => {
            setParticipantTracksCtx?.({});
            setParticipantMetadataCtx?.({});
            clearCallSpeaking();
        };
    }, [setParticipantTracksCtx, setParticipantMetadataCtx]);

    // Dock (and, if fullscreen was up, exit-fade) `CallContext.isFullscreen`
    // the instant this call ends. Same "CallProvider outlives any one call"
    // reasoning as the snapshot cleanup above: without this, isFullscreen
    // simply carries over as a stale `true` into whatever call is joined
    // next, and FullscreenOverlay drops the user straight into cinema mode
    // on rejoin instead of starting docked.
    //
    // useLayoutEffect, not useEffect: this runs as part of the SAME commit
    // that unmounts this component (Dashboard.tsx's callPaneActive has "no
    // grace window" for the call section — see its comment — so this whole
    // subtree, FullscreenOverlay included, is removed synchronously with
    // activeCall going null). A plain useEffect cleanup fires AFTER the
    // browser paints, which would let one frame render with the call gone
    // and no ghost yet — a visible flash before the fade even starts.
    // useLayoutEffect's cleanup runs before paint, so CallProvider's ghost
    // (contexts/CallContext.tsx) is already armed by the first frame the
    // user sees post-call.
    React.useLayoutEffect(() => {
        return () => {
            callCtx?.endCallFullscreen();
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cleanup-only layout effect that must fire exactly once when this subtree unmounts (call ended); callCtx identity changes every render
    }, [callCtx?.endCallFullscreen]);

    // ── Tray voice-activity + mute/deafen indicator ───────────────────────────
    // Tracks four call dimensions and pushes them to the main process on every
    // change so the tray icon always reflects the current mic/audio state:
    //   speaking  → bright teal dot    muted     → amber dot
    //   silent    → dim teal dot       deafened  → purple dot  (highest priority)
    const localIdentity = localParticipant?.identity;
    // Push-to-talk: waiting for the key is NOT "muted" (utils/pushToTalk.ts); only a deliberate Mute is.
    const pttUi = usePttUiState();
    const localIsMuted     = selfMicShownMuted(pttUi, !!localParticipant?.isMicrophoneEnabled);

    // Lift speaking state into React so a unified push effect can combine it
    // with mute/deafen without needing a ref.
    const [localIsSpeaking, setLocalIsSpeaking] = React.useState(false);
    // Alone in the call with the audio upstream paused (utils/aloneUpstream.ts; wired further down, next to the
    // alone auto-leave). The SFU's speaker updates (above) come from OUR RTP, so while nothing is sent they say
    // "not speaking": the tray then reads the local analyser instead, the same one the self tile uses.
    const [upstreamPaused, setUpstreamPaused] = React.useState(false);
    const upstreamPausedRef = React.useRef(false);
    const [localFastSpeaking, setLocalFastSpeaking] = React.useState(false);
    React.useEffect(() => {
        if (!upstreamPaused || !localParticipant) { setLocalFastSpeaking(false); return; }
        const off = subscribeFastSpeaking(localParticipant, setLocalFastSpeaking);
        return () => { off(); setLocalFastSpeaking(false); };
    }, [upstreamPaused, localParticipant]);
    const localSpeakingShown = localIsSpeaking || (upstreamPaused && localFastSpeaking);

    // Subscribe to LiveKit ActiveSpeakersChanged — fires whenever the speaking
    // roster changes; useParticipants() doesn't give us a clean dep for this.
    React.useEffect(() => {
        if (!room || !localIdentity) return;
        const onActiveSpeakers = (speakers: import('livekit-client').Participant[]) => {
            setLocalIsSpeaking(speakers.some(s => s.identity === localIdentity));
        };
        room.on(RoomEvent.ActiveSpeakersChanged, onActiveSpeakers);
        return () => {
            room.off(RoomEvent.ActiveSpeakersChanged, onActiveSpeakers);
            setLocalIsSpeaking(false);
        };
    }, [room, localIdentity]);

    // ── Reconnect-state indicator ───────────────────────────────────────────
    // Before this, LiveKit's Reconnecting/Reconnected events were never
    // subscribed to anywhere in the app — during a LiveKit-internal reconnect
    // attempt (up to ~10 retries / ~38s, including an ICE restart), the user
    // got literally no signal: just frozen audio/video, with nothing telling
    // them the app was actively trying to recover rather than being stuck.
    // Now that no OfflineScreen reload races and kills the call during
    // exactly this window (see OfflineScreen.tsx), that recovery
    // window actually gets a chance to run — so it's worth being visible.
    const [isReconnecting, setIsReconnecting] = React.useState(false);
    React.useEffect(() => {
        if (!room) return;
        const onReconnecting = () => setIsReconnecting(true);
        const onReconnected = () => setIsReconnecting(false);
        room.on(RoomEvent.Reconnecting, onReconnecting);
        room.on(RoomEvent.Reconnected, onReconnected);
        return () => {
            room.off(RoomEvent.Reconnecting, onReconnecting);
            room.off(RoomEvent.Reconnected, onReconnected);
        };
    }, [room]);

    // ── Output device: keep livekit-client from re-pointing our playback ─────
    // The speaker pick is applied for the whole session by useVoiceSettings
    // (audioOutput.ts): routed at birth for every new element/context, on every
    // change, and re-resolved on every devicechange (pick unplugged → system
    // default with one notice; plugged back in → routed to it again, the pick
    // is NEVER overwritten).
    //
    // This handler used to ADOPT livekit-client's ActiveDeviceChanged
    // ('audiooutput', …) as the new setting once the pick looked gone. LiveKit
    // emits that with the literal 'default' whenever the OS default moves —
    // which is exactly what happens when a Bluetooth headset drops — so the
    // explicit pick was overwritten with 'default' and never came back when the
    // headset reconnected: "I set my output device and it just uses the
    // default". Nothing is adopted any more.
    //
    // What remains is undoing LiveKit's own reroutes: its selectDefaultDevices()
    // calls switchActiveDevice('audiooutput', …) when it decides the active
    // output vanished, and that sets the sink on every element a remote track
    // is attached to — since the A/V-sync change those elements ARE the audible
    // playback. Its idea of "active" ('default', for us, forever — we never
    // call switchActiveDevice for output; see audioOutput.ts) is not ours, so
    // every such event just re-applies our effective device.
    React.useEffect(() => {
        if (!room) return;
        const onActiveDeviceChanged = (kind: MediaDeviceKind) => {
            if (kind === 'audiooutput') reapplyOutputDevice();
        };
        room.on(RoomEvent.ActiveDeviceChanged, onActiveDeviceChanged);
        return () => { room.off(RoomEvent.ActiveDeviceChanged, onActiveDeviceChanged); };
    }, [room]);

    // The picked output going away mid-call: one notice per disappearance, while
    // a call is live. (A rejected setSinkId is toasted session-long by
    // useOutputDeviceNotices in Dashboard, so it also covers Settings.)
    React.useEffect(() => {
        setOutputDeviceFallbackHandler(() => {
            toast.push({
                kind: 'info',
                title: i18n.t('Output device disconnected'),
                message: i18n.t('Your selected speakers or headset are no longer available — playing through your system default until they are back.'),
            });
        });
        return () => {
            setOutputDeviceFallbackHandler(null);
        };
    }, [toast]);

    // ── "Connected but silent" watchdog ─────────────────────────────────────
    // The one failure mode LiveKit's own connection-state machinery
    // structurally can't see (see audioSilenceWatchdog.ts's header comment):
    // ICE/DTLS can be perfectly healthy while the actual capture/encode path
    // is dead. Judged against the mic SENDER's own getStats() — bytes on the
    // wire and the energy fed to the encoder — NOT against
    // localParticipant.audioLevel, which is the SFU's thresholded speaker
    // report and read 0 while a Mac user's sender was putting ~60 kbps of live
    // audio on the wire (2026-11-02). Polled at ~1s, deliberately decoupled
    // from voiceProcessor's own level-poll timer (see micLevelRegistry.ts).
    const silenceWatchdogRef = React.useRef(new SilenceWatchdog());
    const [silenceState, setSilenceState] = React.useState<SilenceWatchdogState>({ tripped: false, cause: null });
    const isPipelineSilent = silenceState.tripped;
    const silenceCause = silenceState.cause;
    const isReconnectingRef = React.useRef(isReconnecting);
    React.useEffect(() => { isReconnectingRef.current = isReconnecting; }, [isReconnecting]);
    React.useEffect(() => {
        let busy = false;
        let alive = true;
        const tick = async () => {
            if (busy) return;
            busy = true;
            try {
                const micEnabled = !!localParticipant?.isMicrophoneEnabled;
                let wire: WireReading | null = null;
                if (micEnabled) {
                    try {
                        wire = readOutboundAudio(await localParticipant?.getTrackPublication(Track.Source.Microphone)?.track?.getRTCStatsReport());
                    } catch { wire = null; /* closing / no sender yet: no verdict this tick */ }
                }
                if (!alive) return;
                const now = Date.now();
                const peak = takePipelinePeak(now);
                const next = silenceWatchdogRef.current.update(
                    {
                        pipelineDbfs: peak.dbfs,
                        pipelineAgeMs: peak.ageMs,
                        micEnabled,
                        transportUp: room?.state === ConnectionState.Connected && !isReconnectingRef.current,
                        wire,
                        upstreamPaused: upstreamPausedRef.current,
                    },
                    now,
                );
                setSilenceState(prev => (prev.tripped === next.tripped && prev.cause === next.cause ? prev : next));
            } finally {
                busy = false;
            }
        };
        const interval = setInterval(() => { void tick(); }, 1000);
        return () => { alive = false; clearInterval(interval); };
    }, [localParticipant, room]);

    // Clear on unmount (call ended) — restores unread dot or clean icon, and
    // Keys on Home takes his headset's mic light / ring light / frame down.
    React.useEffect(() => {
        return () => {
            window.electronAPI?.traySetCallSpeaking?.(false, false, false, false);
            setOwnCallMedia(OWN_MEDIA_OFF);
        };
    }, []);

    // ── Mic device reliability ────────────────────────────────────────────────
    // One job: whatever the user picked (or "follow the system default") is what
    // is actually live, and if the OS pulls the rug out we recover in place
    // instead of needing an app reload.
    //
    // The hazard this is written around: LiveKit's LocalTrack.restart() stops
    // the existing MediaStreamTrack BEFORE calling getUserMedia for its
    // replacement, and has no rollback if that call throws:
    //
    //     this._mediaStreamTrack.stop();                       // old mic dead
    //     const stream = await navigator.mediaDevices.getUserMedia(...)  // throws?
    //
    // so ANY failed device switch leaves the mic permanently silent — published,
    // apparently unmuted, transmitting nothing. Two things made that likely on
    // the follow-the-default path specifically:
    //
    //   1. room.switchActiveDevice()'s third parameter, `exact`, DEFAULTS TO
    //      TRUE in livekit-client. The old code called it positionally, so it
    //      requested {exact:'default'} — unsatisfiable on setups where Chromium
    //      exposes no 'default' audioinput, and transiently unsatisfiable during
    //      the device-change storm that fires while the OS re-enumerates.
    //   2. it was only ever reached when following the system default; an
    //      explicitly-picked device hit an early `return` and never restarted.
    //
    // Which is exactly the reported shape: "default doesn't work, picking the
    // device does". Everything below passes exact:false and treats a dead track
    // as a recoverable state rather than a terminal one.
    /** micError below is the "your mic is dead and we couldn't fix it" case,
     *  which the user genuinely needs to see — otherwise they carry on talking
     *  into a track that is published, apparently unmuted, and transmitting
     *  nothing. There used to be a sibling `deviceBanner` "Switched to X"
     *  success notice too (also forwarded to FullscreenOverlay) — removed
     *  outright on direct owner feedback ("I don't wanna see any banners
     *  there... at the top"), same call as the device-switch toast a few
     *  commits back. `showDeviceBanner` below is now a no-op kept for its
     *  call sites' sake: it used to be the mic-switch reliability fix's own
     *  confirmation (three rounds of "worked" switches that had silently
     *  failed), but that failure mode is caught by `micError`/`cameraError`
     *  independently now — the banner was an extra confirmation, not the
     *  only signal, so dropping it doesn't reopen the silent-failure gap. */
    const [micError, setMicError] = React.useState<string | null>(null);
    /** Camera counterpart to micError — see syncCameraDevice below for why
     *  camera hot-swap needed the same reliability pass the mic path already
     *  had: LiveKit's own recovery excludes video from its fallback-device
     *  logic, so an unplugged/permission-revoked/exclusively-grabbed camera
     *  used to converge on a silent mute with only a console.warn, no banner
     *  at all — every mic failure mode had one, camera had none. */
    const [cameraError, setCameraError] = React.useState<string | null>(null);
    // Closed-beta diagnostics: the moment each of these turns ON (the copy
    // shown to the user is never sent — only that it happened).
    React.useEffect(() => { if (micError) reportBeta('mic_failed', { stage: 'in_call' }); }, [micError]);
    React.useEffect(() => { if (cameraError) reportBeta('camera_failed', { stage: 'in_call' }); }, [cameraError]);
    // The watchdog tripped: say which kind (enums and booleans only), and try
    // the one self-repair that is safe and cheap — a processing AudioContext
    // that is not running delivers nothing to the published track, so resume it.
    React.useEffect(() => {
        if (!isPipelineSilent) return;
        const cause = silenceCause ?? 'no_rtp';
        const rec = voiceProcessorManager.getCurrentProcessor()?.recoverContext() ?? { state: 'none', resumed: false };
        reportBeta('call_one_way_audio', { direction: 'out', cause });
        logCallEvent('audio_out_stall', { cause, ctx: rec.state, resumed: rec.resumed });
    }, [isPipelineSilent, silenceCause]);
    /** The published-mic device follower (utils/micDeviceSync.ts). One per Room. */
    const micSyncRef = React.useRef<MicDeviceSync | null>(null);

    // Camera device-sync bookkeeping. The camera keeps its own in-component
    // implementation (syncCameraDevice below); the mic's equivalent moved to
    // utils/micDeviceSync.ts so its decision logic could be unit-tested.
    const lastDefaultCameraLabelRef = React.useRef<string>('');
    const appliedCameraDeviceRef = React.useRef<string | null>(null);
    const cameraSyncBusyRef = React.useRef(false);
    const cameraSyncPendingRef = React.useRef(false);
    const syncCameraDeviceRef = React.useRef<((force?: boolean) => Promise<void>) | null>(null);

    // No-op now (see the comment above micError) — kept so its call sites,
    // which still carry the real "what device actually ended up live" logic
    // that surrounding code depends on, don't need touching.
    const showDeviceBanner = React.useCallback((_name: string) => {}, []);

    /**
     * Device-switch diagnostics.
     *
     * The user cannot see any of the internal state that decides whether a
     * device switch worked, which is why three rounds of this bug were reported
     * as "it still doesn't switch" with nothing to go on. One structured line
     * per attempt — always, in every build — reporting the device that is
     * ACTUALLY live (read from `getSettings()`), never the one requested. In dev
     * builds it is also raised as a toast so it can be read without opening
     * DevTools on the test machine.
     */
    // This used to also raise a toast in dev builds — added specifically to
    // debug this session's device-switching bugs on a test machine without
    // opening DevTools. Removed outright on direct owner feedback ("I don't
    // need that"), not merely narrowed to skip deferred outcomes as the
    // previous pass did: even a REAL switch reported here is diagnostic
    // noise now that the underlying bug is fixed and verified. The console
    // line stays — it costs nothing, and it's still where a future
    // regression in this area would actually get debugged from.
    const reportDeviceSwitch = React.useCallback((outcome: DeviceSwitchOutcome) => {
        const line = formatDeviceSwitchLog(outcome);
        if (outcome.ok) console.info(line); else console.warn(line);
    }, []);

    // ── Published mic follows the selected device / the OS default ──────────
    // All of the decision logic, the debounce and the busy/pending coalescing
    // live in utils/micDeviceSync.ts (unit-tested there). This component only
    // supplies the Room, the setting, and where outcomes are surfaced.
    //
    // The reported bug it fixes: with "Default" selected, changing the Windows
    // default input left the CALL on the old device while the Settings meters
    // (which run their own getUserMedia) followed the new one — because
    // `switchActiveDevice('audioinput','default')` is a silent no-op in
    // livekit-client once the track's stored constraint is the plain string
    // 'default' — i.e. from the second default change of a call on. See that
    // file's header for the exact line.
    //
    // Read once into a plain string so the effect deps reference a simple
    // value — an optional-chained expression in deps defeats the React
    // Compiler's memoization check.
    const micDeviceSetting = voice?.settings.micDeviceId ?? '';
    const micSettingRef = React.useRef(micDeviceSetting);
    React.useEffect(() => { micSettingRef.current = micDeviceSetting; }, [micDeviceSetting]);
    // The pick's label/groupId — lets the follower find it under a new id.
    const micHintLabel = voice?.settings.micDeviceLabel ?? '';
    const micHintGroup = voice?.settings.micDeviceGroupId ?? '';
    const micHintRef = React.useRef<DeviceHint>({ label: micHintLabel, groupId: micHintGroup });
    React.useEffect(() => { micHintRef.current = { label: micHintLabel, groupId: micHintGroup }; }, [micHintLabel, micHintGroup]);
    // Echo cancellation, live. A ref so the follower's lazy captureConstraints
    // (every re-acquire: default-follow, device recovery, the Restarted
    // re-assert below) always reads the CURRENT value, not the one at join.
    // Stereo (Ultra): set at join by CallPane, changed here when the setting is changed during the call.
    const [callStereo, setCallStereoState] = React.useState(getCallStereo);
    const echoCancellation = !callStereo && resolveEchoCancellation(voice?.settings.echoCancellation);
    const echoCancellationRef = React.useRef(echoCancellation);
    React.useEffect(() => { echoCancellationRef.current = echoCancellation; }, [echoCancellation]);

    React.useEffect(() => {
        if (!room) return;
        const follower = createMicDeviceSync({
            enumerateDevices: () => navigator.mediaDevices.enumerateDevices(),
            getMicTrack: () => {
                const t = room.localParticipant?.getTrackPublication(Track.Source.Microphone)?.track;
                return t instanceof LocalAudioTrack ? (t as unknown as MicTrackLike) : null;
            },
            switchActiveDevice: (id, exact) => room.switchActiveDevice('audioinput', id, exact),
            getSetting: () => micSettingRef.current,
            getSettingHint: () => micHintRef.current,
            captureConstraints: () => micCaptureConstraints(echoCancellationRef.current, getCallStereo()),
            onOutcome: (outcome) => {
                reportDeviceSwitch(outcome);
                // Shown only when the switch verifiably did NOT land — the
                // "your mic is dead / wrong" case the user has to act on.
                setMicError(outcome.ok ? null : describeSwitchFailure(outcome));
            },
            // No pop-up (owner, 2026-11-11: "this pop up should never appear"). A picked mic that is not
            // plugged in is ordinary (a headset left at work, per-mic settings made on another mic), the
            // call already moved to the system default and the mic works, so telling the user every join
            // was pure noise. The console line stays for debugging; a mic that is genuinely dead still
            // surfaces through onOutcome / onUnrecoverable below.
            onFellBackToDefault: () => {
                console.info('[Mic] the picked microphone is not connected - using the system default');
            },
            onRecovered: () => {
                setMicError(null);
                console.log('[Mic] recovered onto the default device');
            },
            onUnrecoverable: (err) => {
                console.error('[Mic] recovery failed — mic will stay silent until rejoin:', err);
                setMicError(i18n.t('Microphone unavailable — rejoin the call to retry.'));
            },
        });
        micSyncRef.current = follower;
        // The Room opened the mic with the current setting (CallPane's
        // audioCaptureDefaults) — record that, and the default it resolved to,
        // so the FIRST genuine default change is seen as one.
        follower.setApplied(resolveMicDeviceId(micSettingRef.current));
        void follower.seed();

        // Hardware changed — debounced inside the follower (SoundSwitch and
        // headset plug-ins fire several events per change).
        const onDeviceChange = () => follower.schedule();
        navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
        return () => {
            navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
            follower.dispose();
            if (micSyncRef.current === follower) micSyncRef.current = null;
        };
    }, [room, reportDeviceSwitch]);

    // Setting changed. This is what makes picking a mic mid-call take effect at
    // all — CallPane deliberately freezes audioCaptureDefaults.deviceId so that
    // changing it can't recreate the Room, which means the swap has to happen
    // here. Skipped on mount: the track was just created with this device.
    const micSettingMountedRef = React.useRef(false);
    React.useEffect(() => {
        if (!micSettingMountedRef.current) {
            micSettingMountedRef.current = true;
            return;
        }
        void micSyncRef.current?.sync('setting_changed');
    }, [micDeviceSetting]);

    // Echo cancellation toggled mid-call. Chromium ignores applyConstraints for
    // this flag (settings and audio stay put), so the capture is re-opened with
    // fresh constraints via restartTrack: same RTCRtpSender (no unpublish, the
    // E2EE cryptor stays), mute state kept, voice processor re-attached to the
    // new capture. A no-op when the capture already reports the wanted value —
    // which is also the case on mount, so there is no skip-first-run guard.
    React.useEffect(() => {
        // The Room's capture defaults too: a mic track created LATER (joined
        // muted, first unmute; setMicrophoneEnabled after an unpublish) is
        // opened from these, and they were frozen at join.
        setRoomEchoCancellation(room, echoCancellation);
        void micSyncRef.current?.applyCapture();
    }, [room, echoCancellation]);

    // Stereo / Auto / Mono changed mid-call: publish the mic again so everyone hears the change. Only the user's own
    // choice does this; Auto never changes by itself during a call.
    const micChannelsSetting = voice?.settings.micChannels;
    const appliedMicChannelsRef = React.useRef(micChannelsSetting);
    React.useEffect(() => {
        if (!room || appliedMicChannelsRef.current === micChannelsSetting) return;
        appliedMicChannelsRef.current = micChannelsSetting;
        const stereo = wantsStereoMic({ micChannels: micChannelsSetting, micDeviceId: micSettingRef.current });
        if (stereo === getCallStereo()) return;
        setCallStereoState(stereo);
        const lp = room.localParticipant;
        void switchCallStereo<LocalAudioTrack>(stereo, {
            getTrack: () => {
                const t = lp.getTrackPublication(Track.Source.Microphone)?.track;
                return t instanceof LocalAudioTrack ? t : null;
            },
            unpublish: (t) => lp.unpublishTrack(t, false),
            publish: (t, options) => lp.publishTrack(t, { ...options, source: Track.Source.Microphone }),
            constraints: () => micCaptureConstraints(!stereo && resolveEchoCancellation(voice?.settings.echoCancellation), stereo),
            setPublishDefaults: (options) => { if (room.options.publishDefaults) Object.assign(room.options.publishDefaults, options); },
        });
    }, [room, micChannelsSetting, voice?.settings.echoCancellation]);

    // ── Camera device sync — same approach as the mic (utils/micDeviceSync) ─
    // Same story for the camera — frozen in CallPane's options for the same
    // Room-recreation reason, so mid-call camera changes are applied here.
    const cameraDeviceSetting = voice?.settings.cameraDeviceId ?? '';

    // Seed the default-camera label at mount, same reasoning as the mic
    // equivalent above (avoids the first post-permission enumeration looking
    // like a spurious default change).
    React.useEffect(() => {
        let cancelled = false;
        navigator.mediaDevices.enumerateDevices().then(devices => {
            if (cancelled) return;
            const inputs = devices.filter(d => d.kind === 'videoinput');
            if (!hasRealDeviceInfo(inputs)) return;
            const def = inputs.find(d => d.deviceId === DEFAULT_CAMERA_ID);
            if (def?.label) lastDefaultCameraLabelRef.current = def.label;
        }).catch(() => {});
        return () => { cancelled = true; };
    }, []);

    const syncCameraDevice = React.useCallback(async (force = false) => {
        if (!room) return;
        if (cameraSyncBusyRef.current) {
            cameraSyncPendingRef.current = true;
            return;
        }
        cameraSyncBusyRef.current = true;
        try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const inputs = devices.filter(d => d.kind === 'videoinput');
            if (!hasRealDeviceInfo(inputs)) return;

            const desired = pickCameraDeviceId(cameraDeviceSetting, inputs);

            const camPub = room.localParticipant?.getTrackPublication(Track.Source.Camera);
            const camTrack = camPub?.track;
            // A passive hardware event (devicechange) with the camera off has
            // nothing to recover, so it's skipped — but a DELIBERATE setting
            // change (force) must still go through even with the camera off.
            // room.switchActiveDevice only touches EXISTING video publications
            // (verified against livekit-client's Room.switchActiveDevice: with
            // none, it creates nothing and turns nothing on), but it ALSO
            // updates the Room's own videoCaptureDefaults.deviceId — which is
            // exactly what the NEXT setCameraEnabled(true) captures from,
            // since CallPane freezes that default at Room creation and nothing
            // else keeps it current. Returning here unconditionally meant
            // picking a camera while off never stuck: turning the camera on
            // afterward still opened the original device. This was the one
            // real gap in an otherwise correct trio (mic has no such guard).
            //
            // One extra case beyond `force`: if the camera is off AND the device
            // we last pointed the Room's capture default at has since been
            // unplugged, this pass must still run. Since that default is now
            // written as an {exact:…} constraint (see below), leaving it aimed at
            // a device that no longer exists would make the NEXT camera-on throw
            // OverconstrainedError instead of quietly opening something else.
            // Re-pointing it at 'default' here keeps that self-healing.
            const appliedCam = appliedCameraDeviceRef.current;
            const appliedCamGone =
                !!appliedCam
                && appliedCam !== DEFAULT_CAMERA_ID
                && !inputs.some(d => d.deviceId === appliedCam);
            if (!camTrack && !force && !appliedCamGone) return;
            const trackAlive = !!camTrack && camTrack.mediaStreamTrack?.readyState === 'live';

            const defaultEntry = inputs.find(d => d.deviceId === DEFAULT_CAMERA_ID);
            const defaultLabel = defaultEntry?.label ?? '';
            const defaultMoved =
                desired === DEFAULT_CAMERA_ID &&
                !!defaultLabel &&
                !!lastDefaultCameraLabelRef.current &&
                defaultLabel !== lastDefaultCameraLabelRef.current;
            if (defaultLabel) lastDefaultCameraLabelRef.current = defaultLabel;

            const needsSwitch =
                force || defaultMoved || !trackAlive || appliedCameraDeviceRef.current !== desired;
            if (!needsSwitch) return;

            // Same per-target `exact` decision as the mic switch — and it matters
            // twice as much here. With the camera OFF there is no publication to
            // restart, so switchActiveDevice's only effect is to write the Room's
            // `videoCaptureDefaults.deviceId`, which is what the next
            // setCameraEnabled(true) captures from. Written non-exact, that
            // default is an advisory hint Chromium ignores — which is why picking
            // a camera while it was off still opened the original one even after
            // the guard that let this branch run at all was fixed.
            const useExact = shouldUseExactConstraint(desired, inputs);
            const wasMuted = !!camTrack?.isMuted;
            await room.switchActiveDevice('videoinput', desired, useExact);
            // A different camera can have a different native size: rebuild the
            // simulcast ladder from the new capture (cameraPublish.retuneCamera).
            await retuneCamera(asCameraTrack(room.localParticipant?.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined)).catch(() => false);

            const liveCam = room.localParticipant
                ?.getTrackPublication(Track.Source.Camera)?.track;
            // Same processor-aware read as the mic path. The camera's equivalent
            // of the WebAudio track is cameraProcessor's `canvas.captureStream()`
            // track, which carries no deviceId at all — so with a camera
            // processor attached this reported `null` and failed the switch.
            const activeCamId = readCaptureDeviceId(liveCam);
            const outcome = buildSwitchOutcome({
                kind: 'camera',
                requestedId: desired,
                activeId: activeCamId,
                devices: inputs,
                usedExact: useExact,
                muted: wasMuted,
                noPublication: !liveCam,
                unverifiable: !!liveCam && activeCamId === null,
            });
            reportDeviceSwitch(outcome);

            if (!outcome.ok) {
                appliedCameraDeviceRef.current = outcome.activeId;
                setCameraError(describeSwitchFailure(outcome));
                return;
            }
            appliedCameraDeviceRef.current = desired;
            setCameraError(null);

            if (defaultMoved) {
                const actualEntry = inputs.find(
                    d => d.groupId === defaultEntry?.groupId && d.deviceId !== DEFAULT_CAMERA_ID,
                );
                showDeviceBanner(
                    actualEntry?.label ||
                    defaultLabel.replace(/^Default\s*[-\u2013]\s*/i, '') ||
                    'New camera',
                );
            } else if (force && trackAlive) {
                // Same confirmation as the mic path — and gated on trackAlive
                // specifically: with the camera off there is nothing on
                // screen to show the pick took, so a banner would just be
                // announcing a device nobody's currently capturing from.
                // Reports the ACTUAL live device, not the requested one.
                showDeviceBanner(outcome.activeLabel ?? outcome.requestedLabel);
            }
        } catch (err) {
            console.warn('[Camera] device switch failed — attempting recovery:', err);
            try {
                const camTrack = room.localParticipant
                    ?.getTrackPublication(Track.Source.Camera)?.track;
                if (camTrack instanceof LocalVideoTrack) {
                    await camTrack.restartTrack({ deviceId: { ideal: DEFAULT_CAMERA_ID } });
                    appliedCameraDeviceRef.current = DEFAULT_CAMERA_ID;
                    setCameraError(null);
                    console.log('[Camera] recovered onto the default device');
                }
            } catch (recoveryErr) {
                console.error('[Camera] recovery failed:', recoveryErr);
                setCameraError(i18n.t('Camera unavailable — check that no other app has it open, then try turning your camera off and on.'));
            }
        } finally {
            cameraSyncBusyRef.current = false;
            if (cameraSyncPendingRef.current) {
                cameraSyncPendingRef.current = false;
                setTimeout(() => { void syncCameraDeviceRef.current?.(false); }, 0);
            }
        }
    }, [room, cameraDeviceSetting, showDeviceBanner, reportDeviceSwitch]);

    React.useEffect(() => { syncCameraDeviceRef.current = syncCameraDevice; }, [syncCameraDevice]);

    // Hardware changed — same debounce reasoning as the mic listener. This is
    // the piece that was entirely missing before: LiveKit's own devicechange
    // handling explicitly skips the "fall back to another device" branch for
    // video (true in every browser, a library-level choice — see the header
    // comment on cameraInput.ts), so without this a camera hot-unplug just
    // left the track dead with no recovery attempt at all.
    React.useEffect(() => {
        let debounce: ReturnType<typeof setTimeout> | null = null;
        const onDeviceChange = () => {
            if (debounce) clearTimeout(debounce);
            debounce = setTimeout(() => { void syncCameraDevice(); }, 300);
        };
        navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
        return () => {
            navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
            if (debounce) clearTimeout(debounce);
        };
    }, [syncCameraDevice]);

    // Setting changed — same "CallPane freezes the initial device" reasoning
    // as the mic path. Skipped on mount: the track was just created with
    // this device.
    const cameraSettingMountedRef = React.useRef(false);
    React.useEffect(() => {
        if (!cameraSettingMountedRef.current) {
            cameraSettingMountedRef.current = true;
            appliedCameraDeviceRef.current = resolveCameraDeviceId(cameraDeviceSetting);
            return;
        }
        void syncCameraDevice(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cameraDeviceSetting]);

    // Output device (speakers/headphones): no effect here any more. It is
    // applied for the whole session by useVoiceSettings → audioOutput.ts, so a
    // pick made outside a call (Settings) takes effect at once too, not only
    // once a call mounts this component. See the ActiveDeviceChanged handler
    // above for the one call-scoped piece left (undoing LiveKit's reroutes).

    // Stable active-speaker promotion list + speak-order. The 1 s tick, the
    // promote-after-2s / demote-after-5s hysteresis and the departed-participant
    // cleanup live in hooks/useSpeakerPromotion.ts so the fullscreen strip
    // orders overflow by the SAME rules (utils/overflowPriority.ts).
    const { promotedIds, speakOrder } = useSpeakerPromotion(participants);

    // Voice bots are cards in the roster but never people: they do not end "ringing" or count as company.
    const peopleCount = participants.filter(p => !isAuxCallIdentity(p.identity)).length;
    const [hasConnectedOnce, setHasConnectedOnce] = React.useState(false);
    const [forceActive, setForceActive] = React.useState(false);

    React.useEffect(() => {
        if (peopleCount > 1) {
            setHasConnectedOnce(true);
            setForceActive(false);
        }
    }, [peopleCount]);

    React.useEffect(() => {
        const timeout = setTimeout(() => setForceActive(true), 15000);
        return () => clearTimeout(timeout);
    }, []);

    const isRinging = !noRinging && peopleCount <= 1 && !forceActive && !hasConnectedOnce;

    // Deafen + server-moderation state derived from the local participant's own
    // LiveKit metadata. The server writes these flags when a moderator fires the
    // call-mute API.
    //
    // These are plain render-time derivations off a MUTABLE object
    // (localParticipant.metadata is mutated in place by LiveKit), so they are
    // only as fresh as the next re-render. useLocalParticipant() does NOT
    // provide one: it subscribes via observeParticipantMedia(), whose event
    // list is TrackMuted/TrackUnmuted/Track{,Un}Published/LocalTrack{,Un}Published/
    // ParticipantPermissionsChanged/MediaDevicesError/TrackSubscriptionStatusChanged
    // — no ParticipantMetadataChanged. (Its `localParticipant` state is also the
    // same object identity every time, so that setState always bails out.)
    // useParticipants() does re-render on metadata changes today (Room forwards
    // the local participant's ParticipantMetadataChanged as a RoomEvent, and
    // useRemoteParticipants() emits a fresh array for it), but that's a
    // room-level subscription with the same reconnect-drops-an-event fragility
    // called out on the telemetry-push effect above — and it's incidental to a
    // hook we call for an unrelated reason. Subscribe directly instead, the same
    // way call/VideoTile.tsx's useParticipantMetadata does.
    //
    // The flags this actually protects are the SERVER-pushed ones
    // (server_deafened / server_muted_*): a moderator action arrives as nothing
    // but a metadata update, with no local state change and no track event of
    // our own to piggy-back a render on. Self-deafen is not the repro case —
    // toggleDeafen() calls setLocalDeafened() alongside setMetadata(), so it
    // re-renders on its own React state regardless of this listener.
    //
    // baseLocalDeafened        — user toggled self-deafen (persists in metadata).
    // baseServerDeafened       — moderator deafened via 'deafen' track_type. Drives
    //                            isLocalDeafened → gain 0 in useParticipantAudio.
    //                            Also grays out the mic and deafen buttons.
    // localServerMuted{Audio,Video,ScreenShare} — moderator muted the matching
    //                            track. Grays out the respective ControlBar button
    //                            so the user can't re-enable it client-side (the
    //                            SFU blocks it anyway via canPublishSources, but the
    //                            UI feedback makes the restriction immediately clear).
    // All flags default strict-false so an absent/corrupt metadata blob never
    // accidentally locks the user's controls.
    const [, forceLocalMetaRender] = React.useState(0);
    React.useEffect(() => {
        if (!localParticipant) return;
        const bump = () => forceLocalMetaRender(n => n + 1);
        localParticipant.on(ParticipantEvent.ParticipantMetadataChanged, bump);
        return () => { localParticipant.off(ParticipantEvent.ParticipantMetadataChanged, bump); };
    }, [localParticipant]);

    let baseLocalDeafened           = false;
    let baseServerDeafened          = false;
    let localServerMutedAudio       = false;
    let localServerMutedVideo       = false;
    let localServerMutedScreenShare = false;
    try {
        if (localParticipant?.metadata) {
            const _localMeta = JSON.parse(localParticipant.metadata);
            baseLocalDeafened           = _localMeta.deafened             === true;
            baseServerDeafened          = _localMeta.server_deafened      === true;
            localServerMutedAudio       = _localMeta.server_muted_audio   === true;
            localServerMutedVideo       = _localMeta.server_muted_video   === true;
            localServerMutedScreenShare = _localMeta.server_muted_screenshare === true;
        }
    } catch { /* malformed or missing JSON is treated as absent */ }
    // Seeded from the joining controls (see initialMuted/initialDeafened):
    // a pre-muted join must not be switched back on by the undeafen effect
    // below, which runs on mount for everyone.
    const [localDeafened, setLocalDeafened] = React.useState(() => !!initialDeafened);
    const wasMutedBeforeDeafenRef = React.useRef(!!initialMuted);
    // The user's own mic choice, kept apart from a moderator's server mute
    // (utils/serverMuteGate.ts). One per LiveKit Room: survives this component
    // remounting mid-call; a new call starts from the joining controls.
    const serverMuteGate = React.useMemo(
        () => (room ? serverMuteGateFor(room, !!initialMuted) : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- seeded once per Room; initialMuted only matters at creation
        [room],
    );
    const selfMutedChoice = React.useSyncExternalStore(
        serverMuteGate?.subscribe ?? noopSubscribe,
        () => serverMuteGate?.isSelfMuted() ?? false,
    );
    const [localMutedParticipantIds, setLocalMutedParticipantIds] = React.useState<Set<string>>(new Set());
    // SELF deafen only. A moderator's server deafen is deliberately NOT folded in:
    // it must not switch the mic off (mute and deafen are independent), must not
    // block push-to-talk, and must not silence screen-share audio - it only stops
    // other participants' MICROPHONES being played (hooks/useParticipantAudio reads
    // it from utils/localServerDeafen). `isDeafenedForUi` is the union, for the
    // deafen icon and the tray.
    const isLocalDeafened = localDeafened || baseLocalDeafened;
    const isDeafenedForUi = isLocalDeafened || baseServerDeafened;
    // Apps: soundboard sounds on their own track, each listener's soundboard volume (miniapps/callsound).
    useMiniappCallSound({ canSpeak, serverMuted: localServerMutedAudio, listeningOnly: listeningOnlyUntil !== null, deafened: isDeafenedForUi, serverId: noRinging ? callServerId ?? null : null });
    // Apps: proximity (miniapps/abilities/proximity) - who is in this call; leaving it turns proximity off.
    useProximityCall({
        key: sessionId ?? null, oneToOne: !isGroup && !noRinging && !isHuddle,
        localIdentity: localParticipant?.identity, participants, isAux: isAuxCallIdentity,
        // A server's call (voice channel or Calls channel) names its server; only that server's apps hear of it.
        serverId: noRinging && !callServerId ? null : callServerId,
    });

    // Echo detection (only while echo cancellation is off): if the mic is carrying a delayed copy of
    // what we play, offer to turn echo cancellation on. localIsMuted covers push-to-talk with the key
    // up (the mic is disabled then), so neither case can prompt. Turning it on is a user choice and
    // goes through the same live path as the Settings toggle.
    const echoSetter = voice?.setEchoCancellation;
    const turnOnEchoCancellation = React.useCallback(() => { echoSetter?.(true); }, [echoSetter]);
    const echo = useEchoDetection({
        room, aecOn: echoCancellation, micOpen: !localIsMuted, deafened: isDeafenedForUi,
        turnOnEchoCancellation,
    });

    // Publish MY mute / deafen (the user's own choice - not push-to-talk, not a
    // moderator's server-mute, not a missing SPEAK permission) so the next call
    // this user is put into - by themselves or by a moderator's move - starts with
    // the same state instead of a live mic. See utils/selfCallIntent.ts.
    React.useEffect(() => {
        if (!localParticipant) return;
        selfCallIntent.set(deriveSelfIntent({
            micOff: localIsMuted,
            selfDeafened: localDeafened || baseLocalDeafened,
            wasMutedBeforeDeafen: wasMutedBeforeDeafenRef.current,
            pushToTalk: !!voice?.settings.pushToTalk,
            // While server-muted the mic is off either way; what the user chose
            // is the gate's (a self-mute pressed during the server mute counts).
            serverForcedMute: localServerMutedAudio && !selfMutedChoice,
            canSpeak,
        }));
    }, [localParticipant, localIsMuted, localDeafened, baseLocalDeafened, voice?.settings.pushToTalk, localServerMutedAudio, selfMutedChoice, canSpeak]);

    // Hand the server-deafen flag to the remote-audio chains (mic only; shares keep
    // playing). The server wrote it onto our metadata - this holds no decision.
    React.useEffect(() => {
        setLocalServerDeafened(baseServerDeafened);
    }, [baseServerDeafened]);
    React.useEffect(() => () => setLocalServerDeafened(false), []);

    // Push combined tray state whenever any of the four dimensions change.
    // (Declared here, after isLocalDeafened, so the dep array doesn't hit a TDZ.)
    React.useEffect(() => {
        if (!room || !localIdentity) return;
        window.electronAPI?.traySetCallSpeaking?.(true, localSpeakingShown, localIsMuted, isDeafenedForUi);
    }, [room, localIdentity, localSpeakingShown, localIsMuted, isDeafenedForUi]);

    // Keys on Home mirrors your call (utils/keysBeats): three booleans, no
    // audio, no identities. Only the edges cost anything (setOwnCallMedia is a
    // no-op when nothing changed).
    const localSharingNow = !!localParticipant?.isScreenShareEnabled;
    const localCameraNow = !!localParticipant?.isCameraEnabled;
    React.useEffect(() => {
        if (!room || !localIdentity) return;
        setOwnCallMedia({ speaking: localSpeakingShown && !localIsMuted, sharing: localSharingNow, video: localCameraNow });
    }, [room, localIdentity, localSpeakingShown, localIsMuted, localSharingNow, localCameraNow]);

    // Sync local avatar to LiveKit metadata
    React.useEffect(() => {
        if (!localParticipant || !localAvatarUrl) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
        let meta: Record<string, any> = {};
        try { if (localParticipant.metadata) meta = JSON.parse(localParticipant.metadata); } catch { /* malformed or missing JSON is treated as absent */ }
        if (meta.avatar_url !== localAvatarUrl) {
            meta.avatar_url = localAvatarUrl;
            // setMetadata awaits a signaling ack from the LiveKit server and rejects
            // with SignalRequestError on timeout (network hiccup, server under load,
            // or multiple rapid updates queued). Avatar sync is cosmetic — silently
            // drop the error; the next state change will re-send a fresh metadata blob.
            localParticipant.setMetadata(JSON.stringify(meta)).catch(() => { /* cosmetic */ });
        }
    }, [localParticipant, localAvatarUrl]);

    // Server mute vs self mute (utils/serverMuteGate.ts). The SFU tears our mic
    // down when a moderator server-mutes us (the grant loses MICROPHONE) and
    // nothing re-publishes it on the lift, so the restore is ours - and only
    // when the USER's own choice is "on". That choice lives in the gate, per
    // LiveKit Room, learned from the mic's own events while nothing else holds
    // it: never from reading the track after the SFU already removed it (the
    // old snapshot raced the teardown and lost, so a lift left everyone muted),
    // and not in component refs (they reset when the call UI remounts).
    // No toast: the standing ServerMutedNotice above the controls is the signal.
    const serverMuteCtxRef = React.useRef<ServerMuteContext>({ selfDeafened: false, pushToTalk: false, canSpeak: true });
    serverMuteCtxRef.current = {
        selfDeafened: localDeafened || baseLocalDeafened,
        pushToTalk: !!voice?.settings.pushToTalk,
        canSpeak,
    };
    React.useEffect(() => {
        if (!localParticipant || !serverMuteGate) return;
        const lp = localParticipant;
        const mic: ServerMuteMic = {
            isEnabled: () => lp.isMicrophoneEnabled,
            canPublish: () => canPublishMicrophone(lp),
            setEnabled: (on) => lp.setMicrophoneEnabled(on),
        };
        // No grant from the SFU yet (still joining) counts as restricted too:
        // a join while server-muted has no mic to learn from, and must keep the
        // joining controls' choice rather than read "mic off" as a self-mute.
        const restricted = () => !lp.permissions || metadataServerMuted(lp.metadata) || !canPublishMicrophone(lp);
        const note = () => {
            const ctx = serverMuteCtxRef.current;
            serverMuteGate.noteMicState(lp.isMicrophoneEnabled, {
                restricted: restricted(),
                selfDeafened: ctx.selfDeafened,
                pushToTalk: ctx.pushToTalk || getPttUiState().active,
            });
        };
        // Mount (also a remount mid-call): learn the current choice only if
        // nothing else is holding the mic right now.
        note();
        const onMic = (pub: { source?: Track.Source }) => { if (pub.source === Track.Source.Microphone) note(); };
        // LocalTrackUnpublished is deliberately NOT listened to: our own Mute
        // never unpublishes the mic - an unpublish is the SFU's teardown.
        const onPerms = () => { serverMuteGate.permissionsChanged(mic, serverMuteCtxRef.current); };
        lp.on(ParticipantEvent.TrackMuted, onMic);
        lp.on(ParticipantEvent.TrackUnmuted, onMic);
        lp.on(ParticipantEvent.LocalTrackPublished, onMic);
        lp.on(ParticipantEvent.ParticipantPermissionsChanged, onPerms);
        return () => {
            lp.off(ParticipantEvent.TrackMuted, onMic);
            lp.off(ParticipantEvent.TrackUnmuted, onMic);
            lp.off(ParticipantEvent.LocalTrackPublished, onMic);
            lp.off(ParticipantEvent.ParticipantPermissionsChanged, onPerms);
        };
    }, [localParticipant, serverMuteGate]);
    React.useEffect(() => {
        if (!localParticipant || !serverMuteGate) return;
        const lp = localParticipant;
        const result = serverMuteGate.setServerMuted(localServerMutedAudio, {
            isEnabled: () => lp.isMicrophoneEnabled,
            canPublish: () => canPublishMicrophone(lp),
            setEnabled: (on) => lp.setMicrophoneEnabled(on),
        }, serverMuteCtxRef.current);
        // The SFU has already removed the track; this only covers a mic that is
        // somehow still live (an older SFU that mutes instead of unpublishing).
        // Its TrackMuted is ignored by the gate (restricted), so the user's
        // choice is untouched.
        if (result === 'applied' && lp.isMicrophoneEnabled) lp.setMicrophoneEnabled(false).catch(() => {});
    }, [localServerMutedAudio, localParticipant, serverMuteGate]);

    const toggleParticipantLocalMute = (identity: string, muted: boolean) => {
        setLocalMutedParticipantIds(prev => {
            const next = new Set(prev);
            if (muted) next.add(identity); else next.delete(identity);
            return next;
        });
    };

    const [fallbackAvatars, setFallbackAvatars] = React.useState<Record<string, string>>({});
    React.useEffect(() => {
        if (!sessionId || !token) return;

        // Pre-seed from the authoritative server member list (Dashboard → ServerContextPanel).
        // This covers voice/huddle calls where isGroup=true and remoteAvatarUrl isn't used
        // as a fallback in VideoTile — the server member list is available before LiveKit
        // participant metadata propagates.
        if (memberAvatarMap && Object.keys(memberAvatarMap).length > 0) {
            const mapSeed: Record<string, string> = {};
            for (const [uid, url] of Object.entries(memberAvatarMap)) {
                if (url) mapSeed[uid] = url;
            }
            if (Object.keys(mapSeed).length > 0) {
                setFallbackAvatars(prev => ({ ...prev, ...mapSeed }));
            }
        }

        // Seed immediately from each participant's LiveKit token metadata.
        // This covers voice-channel calls where isGroup=true prevents remoteAvatarUrl
        // from being the fallback in VideoTile — the metadata avatar_url embedded
        // in the participant's token is the primary per-participant source.
        const metaSeed: Record<string, string> = {};
        for (const p of participants) {
            try {
                const m = p.metadata ? JSON.parse(p.metadata) : null;
                if (typeof m?.avatar_url === 'string' && m.avatar_url) {
                    metaSeed[p.identity] = m.avatar_url;
                }
            } catch { /* malformed or missing JSON is treated as absent */ }
        }
        if (Object.keys(metaSeed).length > 0) {
            setFallbackAvatars(prev => ({ ...prev, ...metaSeed }));
        }

        let active = true;
        const fetchAvatars = async () => {
            try {
                const res = await axios.get(apiUrl`/calls/${sessionId}/status`, {
                    headers: { Authorization: `Bearer ${token}` }
                });
                if (active && res.data.participant_users) {
                    const map: Record<string, string> = {};
                    for (const u of res.data.participant_users) {
                        if (u.avatar_url) map[u.user_id] = u.avatar_url;
                    }
                    setFallbackAvatars(prev => ({...prev, ...map}));
                }
            } catch { /* best-effort; failure is non-fatal and intentionally ignored */ }
        };
        fetchAvatars();
        return () => { active = false; };
    // metadataKey re-fires this when any participant's metadata changes so
    // the seed stays current (e.g. a participant who joined before the effect
    // last ran now has their metadata available).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- participants.length and metadataKey are the intended triggers; the participants array identity changes every tick and would re-run the avatar fetch
    }, [sessionId, token, participants.length, metadataKey, memberAvatarMap]);

    const [subscribedScreenshares, setSubscribedScreenshares] = React.useState<Set<string>>(new Set());
    // An ultra-wide share opens on the stage when watched (utils/shareAutoFocus.ts). The Watch click only
    // notes it; the focus is applied below, in the SAME effect that mirrors the watch set into the context,
    // so FocusedStreamBanner's "unwatched share" backstop sees the watch and the focus together.
    const pendingAutoFocusRef = React.useRef<string | null>(null);
    const handleSubscribeScreenshare = (identity: string) => {
        const dims = room?.remoteParticipants.get(identity)?.getTrackPublication(Track.Source.ScreenShare)?.dimensions;
        if (shouldAutoFocusWatchedShare({ width: dims?.width, height: dims?.height, hasFocus: !!callCtx?.focusedStream })) {
            pendingAutoFocusRef.current = identity;
        }
        setSubscribedScreenshares(prev => new Set([...prev, identity]));
    };

    // Screen-share AUDIO follows this set and nothing else: subscribed only
    // while watching (this hook is the one owner of that subscription — the
    // room autoSubscribes every ScreenShareAudio publication for everyone),
    // and played only by a tile for a share in this set (VideoTile reads the
    // mirror below). See utils/screenShareAudioWatch.ts.
    useScreenShareAudioSubscriptions(room, subscribedScreenshares);
    React.useEffect(() => {
        setWatchedScreenShareIdsCtx?.(subscribedScreenshares);
        const pending = pendingAutoFocusRef.current;
        if (pending && subscribedScreenshares.has(pending)) {
            pendingAutoFocusRef.current = null;
            setFocusedStreamCtx?.({ identity: pending, source: Track.Source.ScreenShare });
        }
    }, [setWatchedScreenShareIdsCtx, setFocusedStreamCtx, subscribedScreenshares]);
    // CallProvider outlives the call: never let the next call start with this
    // call's watch set (an identity watching here must not play there).
    React.useEffect(() => () => { setWatchedScreenShareIdsCtx?.(new Set()); }, [setWatchedScreenShareIdsCtx]);

    // ── Screenshare viewer count + streamer cues ────────────────────────────
    //
    // "Viewer" is the Watch click (ScreenShareGate.handleWatch → this set),
    // not mere presence in the call — which is exactly what the owner asked
    // for. We publish that set into our OWN LiveKit metadata and every other
    // client folds the roster to get a per-publisher count. No API endpoint,
    // no WS event: see utils/screenShareViewers.ts for why the server has no
    // business holding a live who-is-watching-whom graph.
    //
    // `metadataKey` is in the deps on purpose. THREE effects in this file
    // read-modify-write the one metadata blob (this, the avatar sync, the
    // deafen toggle) and `setMetadata` replaces it wholesale, so a write can
    // land on a read that a concurrent write has already invalidated.
    // Re-running whenever the blob changes makes that self-healing:
    // writeWatchedShares re-derives from whatever actually won and returns
    // null once the key is already right, so the steady state is one silent
    // no-op rather than a write loop.
    React.useEffect(() => {
        if (!localParticipant) return;
        const next = writeWatchedShares(localParticipant.metadata, [...subscribedScreenshares]);
        if (next === null) return;
        // Same as the avatar sync below — swallow SignalRequestError timeouts;
        // the next change re-sends a fresh blob.
        localParticipant.setMetadata(next).catch(() => { /* cosmetic */ });
    }, [localParticipant, subscribedScreenshares, metadataKey]);

    // Who is watching OUR share right now, derived from the live roster. A
    // watcher who drops off the call is simply absent from the next fold —
    // there is no counter to leak and no "viewer left" event to miss.
    const localShareViewers = useScreenShareViewers(localIdentity);
    const localShareViewersKey = localShareViewers.join(',');

    // The cue epoch. ANY change re-arms a silent grace window (see
    // reduceViewerCues), which is what keeps these cues from storming on:
    //   - starting a share into a room that immediately piles in,
    //   - a reconnect, where every watcher's metadata re-arrives at once and
    //     reads as N people who all "just" started watching,
    //   - Change Source / Adjust Quality, which republishes the track under a
    //     new sid while watchers transparently re-subscribe (see the
    //     auto-resubscribe effect below).
    const localSharePub = localParticipant?.getTrackPublication(Track.Source.ScreenShare);
    const viewerCueEpoch = localParticipant?.isScreenShareEnabled
        ? `${localSharePub?.trackSid ?? 'pending'}:${isReconnecting ? 'recon' : 'live'}`
        : '';
    const viewerCueRef = React.useRef(initialViewerCueState());
    React.useEffect(() => {
        const { state, cues } = reduceViewerCues(viewerCueRef.current, {
            epoch: viewerCueEpoch,
            viewers: localShareViewersKey ? localShareViewersKey.split(',') : [],
            now: Date.now(),
        });
        viewerCueRef.current = state;
        // Streamer-only by construction, no identity check needed: this effect
        // belongs to the local participant and the set it folds is "people
        // watching ME". A viewer's own Watch click mutates THEIR metadata, and
        // `viewersOf` excludes the publisher from its own count — so neither
        // the viewer nor the other watchers can reach this branch.
        for (const cue of cues) {
            playSound(cue === 'start' ? 'stream_viewer_join' : 'stream_viewer_leave', soundsPrefs());
        }
    // soundsPrefs is a live closure over notifPrefs, read at fire time on
    // purpose (same as every other playSound site in this file) — listing it
    // would re-run this effect on unrelated prefs edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [viewerCueEpoch, localShareViewersKey]);

    const [isCameraEnabling, setIsCameraEnabling] = React.useState(false);

    React.useEffect(() => {
        if (localParticipant?.isCameraEnabled) setIsCameraEnabling(false);
        if (isCameraEnabling) {
            const t = setTimeout(() => setIsCameraEnabling(false), 5000);
            return () => clearTimeout(t);
        }
    }, [isCameraEnabling, localParticipant?.isCameraEnabled]);

    // The video is in the call's own window (utils/callPlacement callVideoPlace): this panel keeps the people and the controls and
    // draws no video at all, so nothing is decoded or shown twice. One connection, one set of tracks, here in this room as always.
    const videoAway = callVideoPlace({ inOwnWindow: useCallPopout().out, fullscreen: !!callCtx?.isFullscreen }) === 'window';
    const leaveFullscreen = callCtx?.setIsFullscreen;
    React.useLayoutEffect(() => { if (videoAway) leaveFullscreen?.(false); }, [videoAway, leaveFullscreen]);
    // Whose camera is large in that window, or floating over a full-screen app: it must stay within the limit on decoded videos.
    const [awayFocus, setAwayFocus] = React.useState<string | null>(null);

    const localCam = !videoAway && (localParticipant?.isCameraEnabled || isCameraEnabling) ? localParticipant : null;

    // Mirrors localCam: your own screen share never had a tile anywhere in
    // this file — screenShareParticipants below is built from remoteParticipants
    // only, and camera is the only source with a special-cased local branch.
    // So starting a share made your icon go live in the controls with nothing
    // to actually confirm what's on the wire, unlike every other call app.
    const localScreenShare = localParticipant?.isScreenShareEnabled ? localParticipant : null;

    const remoteParticipants = participants.filter(p => p.identity !== localParticipant?.identity) as RemoteParticipant[];
    const remotePeopleCount = remoteParticipants.filter(p => !isAuxCallIdentity(p.identity)).length;

    // Identities -> display names for the unencrypted-participant warning.
    // `p.name || 'Unknown'` is the same fallback ParticipantCard uses (the
    // LiveKit token may carry no display name). An identity with no matching
    // participant is dropped rather than shown raw: by the time we'd render a
    // bare user id they have almost certainly left, and a stale id in a
    // security warning is worse than a slightly shorter list.
    const unencryptedKey = (unencryptedIdentities ?? []).join(',');
    const undecryptableKey = (undecryptableIdentities ?? []).join(',');
    const undecryptableNames = React.useMemo(() => {
        if ((undecryptableIdentities ?? []).length === 0) return [] as string[];
        return unencryptedDisplayNames(undecryptableIdentities ?? [], participants);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [undecryptableKey, participants]);
    const unencryptedNames = React.useMemo(() => {
        if ((unencryptedIdentities ?? []).length === 0) return [] as string[];
        return unencryptedDisplayNames(unencryptedIdentities ?? [], participants);
        // `unencryptedKey` stands in for the array identity so a new array with
        // the same contents doesn't churn this; `participants` is the roster
        // (helpers are not in it: they are named after their sharer).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [unencryptedKey, participants]);

    const remoteCamParticipants = remoteParticipants.filter(p => {
        const pub = p.getTrackPublication(Track.Source.Camera);
        return pub?.isSubscribed && !pub.isMuted;
    });
    // Someone mid-republish after an announcement is still sharing (utils/shareHold.ts):
    // their tile stays, and the watch and hide state below is not put on a timer.
    const heldShareIds = useShareHoldIds();
    const screenShareParticipants = remoteParticipants.filter(p =>
        p.getTrackPublication(Track.Source.ScreenShare) || heldShareIds.has(p.identity)
    );

    const activeScreenShareIds = screenShareParticipants.map(sp => sp.identity).sort().join(',');

    // Prune `subscribedScreenshares` only AFTER a grace period. When someone
    // adjusts their share (change source / toggle audio / change quality), the
    // old publication is torn down and a new one is published within a few
    // hundred ms. Without this grace window, every watcher's subscription gets
    // immediately dropped, the "Click to Watch" gate reappears, and they have
    // to click again — painful mid-call. The grace (WATCH_PRUNE_GRACE_MS) must
    // outlast the SLOWEST republish: 1500 ms covered a source swap, but a fresh
    // republish (start-check fallback, drift recovery) re-acquires the capture
    // and takes 2-4 s (report a346d7cf: "I had to click watch 2 times").
    // Anyone still in subscribedScreenshares but no longer actively sharing is
    // a candidate for pruning. Delay the actual prune — if the pub reappears
    // within the window, the auto-resubscribe effect below re-takes the
    // subscription seamlessly.
    React.useEffect(
        () => scheduleWatchPrune(activeScreenShareIds, setSubscribedScreenshares),
        [activeScreenShareIds],
    );

    // Auto-resubscribe effect: when a screenshare publication (re)appears for
    // someone we were already watching, transparently re-take the subscription
    // on the new track. This is what makes "change source / adjust quality /
    // toggle audio" feel like an in-place update instead of a stop+restart.
    // VIDEO only: the share's audio is owned by useScreenShareAudioSubscriptions,
    // which re-takes a republished ScreenShareAudio for a watched sharer on its
    // TrackPublished event (and releases it for everyone else).
    // NOTE: setSubscribed returns void in some LiveKit versions — wrap in an
    // async IIFE rather than chaining `.catch` directly on the return value.
    React.useEffect(() => {
        screenShareParticipants.forEach(p => {
            if (!subscribedScreenshares.has(p.identity)) return;
            // Every share publication, not just getTrackPublication's: during a codec
            // swap that is the old one, and the new one must already be coming in when
            // the old one goes.
            for (const ssPub of sharePublications(p as unknown as { trackPublications: Map<string, RemoteTrackPublication> })) {
                (async () => {
                    try {
                        if (!ssPub.isSubscribed) await ssPub.setSubscribed(true);
                    } catch (e) {
                        console.warn('[ScreenShare] auto-resubscribe failed', e);
                    }
                })();
            }
        });
    }, [activeScreenShareIds, subscribedScreenshares, screenShareParticipants]);

    // Clear the "hidden screenshare" flag when the participant stops sharing.
    // hiddenScreenShareIds tracks participants whose screenshare prompt the
    // user dismissed via "Hide Screen Share" in the popover. The flag drives
    // a small MonitorOff badge on their participant card. When the publisher
    // ends their share, the badge has nothing to refer to anymore — but the
    // Set entry would persist until the next time they share, at which point
    // the user would expect a fresh prompt and instead see a stale badge with
    // no gate. Same grace as subscribedScreenshares so a republish doesn't
    // reset the user's hide preference.
    //
    // Your OWN share counts as active here: `activeScreenShareIds` is remote-only,
    // so without this "Hide Screen Share" on your own preview would undo itself
    // ten seconds later. Same flag, same grace: hiding survives your own republish
    // and is forgotten once you really stop, so the next share shows its preview.
    const ownActiveShareId = localScreenShare ? localParticipant?.identity : undefined;
    React.useEffect(() => {
        const activeSet = activeIdSet(activeScreenShareIds);
        if (ownActiveShareId) activeSet.add(ownActiveShareId);
        const timer = setTimeout(() => {
            setHiddenScreenShareIds(prev => pruneToActive(prev, activeSet) as Set<string>);
        }, WATCH_PRUNE_GRACE_MS);
        return () => clearTimeout(timer);
    }, [activeScreenShareIds, ownActiveShareId]);

    const [isScreenSharePickerOpen, setIsScreenSharePickerOpen] = React.useState(false);
    // Pending options during the getDisplayMedia handshake. This ref is cleared as
    // soon as Electron's setDisplayMediaRequestHandler resolves (see line ~620).
    const pendingScreenShareRef = React.useRef<PendingShare | null>(null);
    // The one-time capture grant main minted for the pick being started
    // (utils/captureGrant.ts, electron/capture-consent.ts). The getDisplayMedia
    // answer and the native audio start both present it.
    const shareGrantRef = React.useRef<CaptureGrant | null>(null);
    /** Options parked for the getDisplayMedia handshake, carrying the grant to present. */
    const pendingShare = (o: ScreenShareOptions, audio: boolean): PendingShare =>
        ({ ...o, audio, grantToken: shareGrantRef.current?.token ?? null });
    /**
     * Ask main for a fresh one-time capture grant for exactly this pick, right
     * before a capture that will present it (each grant is single-use per
     * capture kind, so a fallback attempt needs its own). Main decides from REAL
     * input it observed whether the grant is silent or needs a confirmation
     * dialog; nothing here adds a click.
     */
    // A window share whose video fell back to a screen capture (windowShareFallback.ts): the window's
    // audio grant, minted when the fallback began (close to the click that started the share), spent by
    // the audio start that follows the publish.
    const windowAudioGrantRef = React.useRef<CaptureGrant | null>(null);
    // What main's desktop-capturer-resolve answered for the latest capture ('ok', 'no_source',
    // 'denied_declined', ...): a refusal there reaches the page only as an AbortError.
    const resolveOutcomeRef = React.useRef<Promise<string | null> | null>(null);
    const mintShareGrant = async (o: ScreenShareOptions): Promise<void> => {
        shareGrantRef.current = await mintCaptureGrant(o.sourceId, o.audio);
    };
    /**
     * A restart on the capture that is ALREADY running (Wayland: the live capture is kept, so nothing
     * resolves and no consent is renewed by a capture): the share's own consent is continued in main for
     * this source only (capture-consent.continueLive) so the native audio start that follows is trusted,
     * however long ago the share began. A source main does not see live gets nothing from it and falls
     * back to an ordinary grant - which is what a new source is: a new consent.
     */
    const continueShareGrant = async (o: ScreenShareOptions): Promise<void> => {
        shareGrantRef.current = (await continueCaptureGrant(o.sourceId, o.audio)) ?? (await mintCaptureGrant(o.sourceId, o.audio));
    };
    // Is the capture the desktop's portal (Linux Wayland)? Fixed for the life of the session; read synchronously by the
    // retune, which must not touch a portal capture (sharePlatformSupport.retuneTouchesCapture).
    const viaPortalRef = React.useRef(false);
    // Does that portal re-open a source the share LISTED with no dialog (GNOME, measured)? Then a quality change re-opens
    // the capture (the capture really changes); otherwise only a change that needs more than the capture was asked for does
    // (utils/portalCapturePlan.ts). And what the live portal capture was last asked for, to tell the two apart.
    const restoreListedRef = React.useRef(false);
    const portalAskedRef = React.useRef<CaptureAsk | null>(null);
    React.useEffect(() => {
        let alive = true;
        void captureViaPortal().then(v => { if (alive) viaPortalRef.current = v; });
        void portalRestoreListed().then(v => { if (alive) restoreListedRef.current = v; });
        return () => { alive = false; };
    }, []);
    // Long-lived record of the currently-running share — set after a successful
    // publish, cleared when the share stops. Used by "Change Source" and "Adjust
    // Quality" so they can reference the active sourceId/quality even after the
    // pending handshake ref has been nulled. Mirrored into state so ControlBar's
    // quality panel can render the current values instead of stale hardcoded defaults.
    const currentShareRef = React.useRef<ScreenShareOptions | null>(null);
    const [currentShare, setCurrentShare] = React.useState<ScreenShareOptions | null>(null);

    // Ultra-wide screen shares (utils/shareCrop.ts). The crop pipeline of a
    // single-screen share, if one is running; stopped by stopCropPipeline() on
    // every path that ends the share (it also releases the display capture).
    const cropPipelineRef = React.useRef<CropPipeline | null>(null);
    // The size the sender is handed by a cropped share (a generated track
    // cannot report one), kept current by the pipeline's size callback.
    const cropOutSizeRef = React.useRef<{ width: number; height: number } | null>(null);
    // The whole display's size as the crop pipeline sees it.
    const cropSourceSizeRef = React.useRef<{ width: number; height: number } | null>(null);
    // The WHOLE display's size/aspect for the live share: drives which
    // "Whole display / Left / Center / Right" choices the quality panel offers.
    const [shareDisplayAspect, setShareDisplayAspect] = React.useState<number | null>(null);
    // Black-screen fallback (utils/shareHealth.ts): how many times THIS source
    // has been republished smaller after an encoder stall, and the watchdog
    // that notices the next one. Reset when the share ends or a different
    // source is shared.
    const shareResStepRef = React.useRef(0);
    const shareResStepSourceRef = React.useRef<string | null>(null);
    const shareWatchdogRef = React.useRef<ShareEncoderWatchdog | null>(null);
    // HDR screen shares (utils/hdrSharePipeline.ts): our own tone-mapped
    // capture's generated track, when the shared screen is in HDR mode. Same
    // lifecycle as the crop pipeline - stopped on every path that ends a share.
    const hdrPipelineRef = React.useRef<HdrSharePipeline | null>(null);
    // Linux hardware screen share (utils/nativeSharePipeline.ts, on by default, used only when a GPU encoder works): the live native pipeline, if this share is one. It is
    // ALSO held in hdrPipelineRef, because everything that already treats "our own generated track" specially (no Chromium-side retune,
    // own size source, no capture reuse) applies to it unchanged. `nativeFailedRef` = fell back once this session: don't try again.
    const nativePipeRef = React.useRef<NativeSharePipeline | null>(null);
    const nativeFailedRef = React.useRef(false);
    /** The last notice code the host's encoder ladder sent for the current share (shown again by the fallback if it ends the share). */
    const nativeLadderNoticeRef = React.useRef<string | null>(null);
    /** A Next (Windows) native start reached the host's consent check: the grant's video half is spent, the normal path needs a fresh one. */
    const nativeGrantSpentRef = React.useRef(false);
    // A window shared as its monitor cropped to it (windowShareFallback.ts): the crop follows the
    // window while it moves on that monitor. Stopped with the crop pipeline.
    const windowCropFollowRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
    const stopWindowCropFollow = () => {
        if (windowCropFollowRef.current !== null) clearInterval(windowCropFollowRef.current);
        windowCropFollowRef.current = null;
    };
    const followWindowCrop = (windowSourceId: string, plan: MonitorCropPlan) => {
        stopWindowCropFollow();
        const pipe = cropPipelineRef.current;
        if (!pipe || !window.electronAPI?.getWindowShareGeometry) return;
        let region: RegionLayout = plan.region;
        let busy = false;
        // The screens are listed once per crop session (a listing per tick is a desktopCapturer enumeration
        // every second); each tick asks main for the window's state alone.
        let screens: WindowGeometry['screens'] | null = null;
        void window.electronAPI.getWindowShareGeometry(windowSourceId)
            .then(raw => { screens = parseWindowGeometry(raw)?.screens ?? null; })
            .catch(() => { /* no follow without a screen list */ });
        windowCropFollowRef.current = setInterval(() => {
            if (busy || cropPipelineRef.current !== pipe) { if (cropPipelineRef.current !== pipe) stopWindowCropFollow(); return; }
            const knownScreens = screens;
            if (!knownScreens) return;
            busy = true;
            void window.electronAPI!.getWindowShareGeometry!(windowSourceId, true).then(raw => {
                if (cropPipelineRef.current !== pipe) return;
                const g = parseWindowGeometry(raw);
                const next = planMonitorCrop(g ? { window: g.window, screens: knownScreens } : null);
                // Minimised, hidden or moved to ANOTHER monitor: keep the last region (the capture is of this one).
                if (!next || next.screenSourceId !== plan.screenSourceId || !regionMoved(region, next.region)) return;
                region = next.region;
                pipe.setLayout(region);
                const full = cropSourceSizeRef.current;
                const r = full ? cropRectFor(region, full.width, full.height) : null;
                if (r) {
                    cropOutSizeRef.current = { width: r.width, height: r.height };
                    void reapplyShareSenderParams();
                }
            }).catch(() => { /* next tick */ }).finally(() => { busy = false; });
        }, CROP_FOLLOW_INTERVAL_MS);
    };
    const stopCropPipeline = () => {
        stopWindowCropFollow();
        const pipe = cropPipelineRef.current;
        cropPipelineRef.current = null;
        cropOutSizeRef.current = null;
        cropSourceSizeRef.current = null;
        try { pipe?.stop(); } catch { /* already stopped */ }
        const hdr = hdrPipelineRef.current;
        hdrPipelineRef.current = null;
        try { hdr?.stop(); } catch { /* already stopped */ }
        nativePipeRef.current = null;
        setNativeShareLive(null);
    };

    // Leaving the call unmounts this panel: a pipeline that captures and encodes on its own (crop, HDR, native) must stop with it,
    // or its capture and encoder keep running with nobody publishing them.
    const stopCropPipelineRef = React.useRef(stopCropPipeline);
    React.useEffect(() => { stopCropPipelineRef.current = stopCropPipeline; });
    React.useEffect(() => () => { try { stopCropPipelineRef.current(); } catch { /* already stopped */ } }, []);

    // Desktop annotation overlay (docs/video-annotation-design.md, Phase 5) —
    // for the whole life of the local share. It used to live in the self-view
    // tile (LocalScreenShareTile), which unmounts when you focus your own
    // share or its portal target goes away, taking the overlay with it.
    useDesktopAnnotationOverlay(
        localScreenShare ? localParticipant?.identity : null,
        localScreenShare ? currentShare?.sourceId : null,
        // Wayland only: which monitor a portal share shows is not reported, so main matches the
        // shared frame's size to the compositor's outputs (and refuses when it is ambiguous).
        () => {
            // A native (hardware) share publishes a stand-in track: the frame size is the helper's source size.
            const nat = nativePipeRef.current;
            if (nat) { const s = nat.captureSettings(); return s.width && s.height ? { width: Math.round(s.width), height: Math.round(s.height) } : null; }
            const st = localParticipant?.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack?.getSettings?.();
            return st?.width && st?.height ? { width: Math.round(st.width), height: Math.round(st.height) } : null;
        },
        // Native share only: the portal's own statement of which monitor it streams, and whether it re-opened our grant silently.
        () => overlayFactsFromPortal(nativePipeRef.current?.portalStream?.()),
    );
    // Linux: the overlay is captured into the share. Say so on our participant
    // so viewers draw only their own strokes over a video that already shows
    // everyone else's (utils/annotationOverlayCapture.ts).
    React.useEffect(() => {
        const lp = localParticipant;
        if (!lp) return;
        let published = false;
        const apply = (captured: boolean) => {
            if (captured === published) return;
            published = captured;
            lp.setAttributes(capturedAttributePatch(captured)).catch(() => { /* cosmetic: worst case a duplicate stroke */ });
        };
        apply(isDesktopOverlayCaptured());
        const off = onDesktopOverlayCapturedChange(apply);
        return () => {
            off();
            if (published) lp.setAttributes(capturedAttributePatch(false)).catch(() => {});
        };
    }, [localParticipant]);

    // "Which screen are you sharing?" (Wayland, identical monitors) and "your desktop cannot show
    // drawings": the sharer answers the dialog; viewers get the state via a participant attribute.
    const [overlayStatus, setOverlayStatus] = React.useState(getOverlayStatus);
    React.useEffect(() => onOverlayStatusChange(setOverlayStatus), []);
    React.useEffect(() => {
        const lp = localParticipant;
        if (!lp) return;
        lp.setAttributes(overlayStateAttributePatch(overlayStatus.kind)).catch(() => { /* cosmetic */ });
    }, [localParticipant, overlayStatus.kind]);
    React.useEffect(() => {
        const lp = localParticipant;
        return () => { lp?.setAttributes(overlayStateAttributePatch('idle')).catch(() => {}); };
    }, [localParticipant]);
    // ...and the SHARER is told too, when their own desktop cannot show the drawings (X11 with
    // no compositor: utils/sharerOverlayNotice.ts). Once per share, as a card in the call's
    // notice slot - queued behind a card already there, never on top of it - and it asks nothing,
    // so no sound. Annotation itself carries on: viewers still see every stroke.
    const { note: sharerOverlayCard, dismiss: dismissSharerOverlayCard } = useSharerOverlayNote(!!localScreenShare);
    const sharerOverlayCardUp = useQueuedCallOfferSlot(SHARER_OVERLAY_SLOT, sharerOverlayCard !== null);
    // Linux: the one-time "screen sharing on Linux is new" card (utils/linuxShareIntro.ts), told which encoder engaged.
    useLinuxShareIntroTrigger(!!localScreenShare, () => nativePipeRef.current?.encoder);
    // Windows/macOS on AMD or Intel graphics: the one-time "help us make screen sharing smoother" card (same module, own flag).
    useGpuShareIntroTrigger(!!localScreenShare);

    // H.264 High for the screen share when that is this GPU's hardware H.264
    // (decideScreenShareCodec — the NVIDIA case). Set per publish; read by the
    // localSenderCreated hook below on the first publish AND on every
    // LiveKit republish (reconnect), which builds a fresh transceiver.
    const wantH264HighRef = React.useRef(false);
    // The H.264 High start watchdog republishes through this (a direct
    // self-call from inside handleScreenShareSelect makes the React compiler
    // treat the whole handler as render-reachable). Set in an effect below.
    // `fresh`: a NEW publication (new sender, codec decided again), never the
    // in-place retune or the hot swap - those keep the live sender and so its
    // codec, which is exactly what a codec or size fallback must replace.
    const republishShareRef = React.useRef<((o: ScreenShareOptions, opts?: { fresh?: boolean }) => void) | null>(null);
    // A clone of the live capture taken for a fresh republish through the Wayland portal, until
    // LiveKit owns it (startScreenShareFrom): a start that throws must not leave the capture running.
    const reuseCloneRef = React.useRef<MediaStreamTrack | null>(null);
    /** The current share's codec facts for the software-encoder guard. */
    const shareSoftwareCtxRef = React.useRef<{ sourceId: string; ctx: ShareSoftwareContext } | null>(null);
    /** The live share's sender is sending another codec than it was published with (shareCodecDrift.ts). */
    const shareDriftRef = React.useRef(false);
    /** The last codec-drift republish, so a codec that drifts again is not retried in a loop. */
    const driftRepublishRef = React.useRef<{ sourceId: string; at: number; codec?: string } | null>(null);
    /**
     * The APP took this share's hardware encoder away (a viewer who cannot decode H.265, a failed hardware
     * encoder): while the share runs on a SOFTWARE codec because of it, the sender holds the frame rate and
     * gives up resolution (shareQualityPlan.ts). Never set for a share that started on software by itself.
     */
    const shareFallbackHoldRef = React.useRef<{ sourceId: string; cause: ShareFallbackCause; from: string } | null>(null);
    /** The current share's start-of-share base codec is a hardware encoder (what a move off H.265 lands on). */
    const shareBaseHwRef = React.useRef(false);
    /** The source whose single-screen (cropped) share already fell back to the whole display after a capture stall. */
    const captureStallWholeRef = React.useRef<string | null>(null);
    /** Rate limit for camera codec-drift republishes (cameraPublish.handleCameraDrift). */
    const cameraDriftGateRef = React.useRef<CameraDriftGate>({ at: null });
    React.useEffect(() => {
        if (!localParticipant) return;
        return installH264HighPreference(
            localParticipant as unknown as SenderCreatedSource,
            () => wantH264HighRef.current,
        );
    }, [localParticipant]);

    // Start every screen share at a real bitrate instead of WebRTC's 300 kbps
    // estimate (utils/shareStartBitrate.ts): without it a 1440p/4K share went
    // out at 360p–720p and took 30 s+ to sharpen. The ref is the current
    // share's encoding ceiling, set just before it is published.
    const shareMaxBitrateRef = React.useRef<number | null>(null);
    React.useEffect(() => {
        if (!localParticipant) return;
        return installShareStartBitrate(
            localParticipant as unknown as StartBitrateParticipant,
            () => shareMaxBitrateRef.current,
            undefined,
            undefined,
            // What this connection carried recently (recorded from share_net below): a fast link starts the share
            // near its ceiling instead of climbing from half of it at ~7 %/s.
            () => readUplinkHintKbps(k => secureLocalStore.getItem(k), Date.now()),
        );
    }, [localParticipant]);

    // "Starting screen share…": from a confirmed source until LiveKit has
    // published the track (or the attempt failed). Drives the share button's
    // spinner and refuses a second start meanwhile (screenShareStartState.ts).
    // The tracker is a ref so a double click inside one frame is refused too;
    // the boolean mirrors it for rendering.
    const [shareStarting, setShareStarting] = React.useState(false);
    const shareStartRef = React.useRef<ShareStartTracker | null>(null);
    if (shareStartRef.current === null) {
        shareStartRef.current = new ShareStartTracker(st => setShareStarting(st.phase === 'starting'));
    }

    // Camera: the same H.264 High transceiver preference, when the camera's
    // encoder decision (cameraQuality.decideCameraCodec) picked hardware High.
    const wantCameraH264HighRef = React.useRef(false);
    React.useEffect(() => {
        if (!localParticipant) return;
        return installH264HighPreference(
            localParticipant as unknown as SenderCreatedSource,
            () => wantCameraH264HighRef.current,
            undefined,
            'camera',
        );
    }, [localParticipant]);

    // ── Camera / share republish loop: 1:1 layering + H.265 negotiation ────
    //
    // Once a second, no React state:
    //   - 1:1 calls publish ONE camera layer; a third person (present ≥ 3 s)
    //     brings the simulcast ladder back; back to 1:1 for 30 s drops it
    //     again, at most one switch per 20 s (cameraQuality.CameraLayeringPolicy);
    //   - H.265 only while every remote participant advertises HEVC decode and
    //     this machine HW-encodes it (hevcNegotiation.ts): someone who cannot
    //     decode joins → camera and share move to their normal codec at once;
    //     they leave → H.265 again after 30 s of everyone qualifying.
    // Both are make-before-break republishes on the same E2EE room
    // (cameraPublish.republishCamera, shareRepublish.swapShareCodec), and the
    // codec is RECONCILED each tick (desired vs what is published), so a camera
    // that was off during a switch catches up when it comes back.
    const hevcModeRef = React.useRef<HevcMode>('base');
    /**
     * Should a SCREEN SHARE be H.265 right now (hevcNegotiation.shareWantsHevc)?
     * Refreshed by the 1 s loop below. The camera waits 30 s of everyone
     * qualifying (hevcModeRef); a share starting in that window begins on H.265
     * instead of starting H.264 and being republished when the timer ends.
     */
    const hevcShareOkRef = React.useRef(false);
    /** The current share's base codec is hardware H.264 (gates the lighter copy). */
    const shareHwH264Ref = React.useRef(false);
    /** The current share's base codec is H.264 High (the transceiver preference must follow it). */
    const shareBaseHighRef = React.useRef(false);
    const hevcEncodeRef = React.useRef(false);
    const shareBaseCodecRef = React.useRef<ScreenShareCodec>('vp8');
    const cameraStartOptions = React.useCallback((): StartCameraOptions => ({
        tier: getCameraQualityTier(),
        codec: {
            pref: getCameraCodecPref(),
            probe: (w, h, fps) => probeHardwareEncoders(w, h, fps),
            gpus: cameraGpuVendors,
            linux: window.electronAPI?.platform === 'linux',
        },
        setWantH264High: on => { wantCameraH264HighRef.current = on; },
        hevc: hevcModeRef.current === 'h265' && hevcEncodeRef.current && !hasHevcFailed() && !hasHevcGpuLost(),
        makeTrack: (t, c) => new LocalVideoTrack(t, c, false),
    }), []);
    React.useEffect(() => {
        if (!room) return;
        const lp = room.localParticipant;
        let cancelled = false;
        void probeHevcEncode().then(v => { hevcEncodeRef.current = v; });
        // The admin's H.265 encode kill switch: read now and every minute while in a call (and at each share start).
        const stopKillSwitchPoll = startHevcKillSwitchPoll();
        // Advertise what WE can decode (codec capability only). Never H.265
        // after a GPU process restart this session (hevcNegotiation
        // markHevcGpuLost — no software HEVC to fall back on); utils/
        // gpuRecovery.ts re-advertises "no H.265" itself mid-call.
        void probeHevcDecode().then(h265 => {
            if (cancelled) return;
            lp.setAttributes({ [HEVC_ATTR]: formatDecodeCaps({ h265: h265 && !hasHevcGpuLost() }) }).catch(() => {});
        });
        let layering: CameraLayeringPolicy | null = null;
        const hevc = new HevcPolicy('base');
        hevcModeRef.current = 'base';
        hevcShareOkRef.current = false;
        const firstSeen = new Map<string, number>();
        let capsKey = '';
        let busy = false;
        const iv = setInterval(() => {
            if (busy) return;
            const now = performance.now();
            const remotes = remoteCapsAtTick(firstSeen, [...room.remoteParticipants.values()].filter(p => !isAuxCallIdentity(p.identity)).map(p => ({
                sessionKey: p.sid || p.identity,
                attr: p.attributes?.[HEVC_ATTR],
            })), now);
            const caps = hevcCapableCount(remotes);
            // What WE advertise (read back from our own attribute, so a
            // post-GPU-restart "no H.265" re-advertisement shows up too).
            const selfDecode = parseDecodeCaps(lp.attributes?.[HEVC_ATTR])?.h265 ?? false;
            const allowed = (getAllowHevc() || getCameraCodecPref() === 'h265') && hevcEncodeRef.current && !hasHevcFailed(Date.now(), !!lp.getTrackPublication(Track.Source.ScreenShare)) && !hasHevcGpuLost();
            // `allowed` + WHY not: the owner's reports showed every peer
            // H.265-capable and self_encode true yet no h265_switch for minutes,
            // and nothing in the log could say whether the setting, an earlier
            // failure or a GPU reset was the reason.
            const blocked = allowed ? '' : !(getAllowHevc() || getCameraCodecPref() === 'h265') ? 'setting_off'
                : !hevcEncodeRef.current ? 'no_hw_encode' : hasHevcGpuLost() ? 'gpu_lost'
                : hasHevcRemotePaused() ? 'remote_paused' : hasHevcCrashStruck() ? 'crash_struck' : 'failed_earlier';
            const key = `${caps.capable}/${caps.total}/${hevcEncodeRef.current}/${selfDecode}/${blocked}`;
            if (key !== capsKey) {
                capsKey = key;
                logCallEvent('h265_caps', { capable: caps.capable, total: caps.total, self_encode: hevcEncodeRef.current, self_decode: selfDecode, allowed, blocked });
            }
            const roomState = roomHevcState(remotes);
            const hevcWant = hevc.observe(roomState, allowed, now);
            if (hevcWant) { hevc.applied(hevcWant, now); hevcModeRef.current = hevcWant; }
            const wantHevc = hevcModeRef.current === 'h265';
            // The share does not wait out the camera's 30 s hysteresis.
            const wantShareHevc = shareWantsHevc(hevcModeRef.current, roomState, allowed);
            hevcShareOkRef.current = wantShareHevc;

            const camPub = lp.getTrackPublication(Track.Source.Camera);
            const cam = asCameraTrack(camPub?.track as LocalVideoTrack | undefined);
            let layWant: 'single' | 'simulcast' | null = null;
            let camCodecFix = false;
            if (cam?.publishOptions) {
                const mode = cam.publishOptions.simulcast === false ? 'single' : 'simulcast';
                if (!layering) layering = new CameraLayeringPolicy(mode, now);
                else if (layering.mode !== mode) layering.reset(mode, now);
                layWant = layering.observe(realRemoteCount(room.remoteParticipants), now);
                // A camera with a picture processor is never republished (see
                // republishCamera), so do not keep asking for its codec.
                const hasProcessor = !!(camPub?.track as { getProcessor?: () => unknown } | undefined)?.getProcessor?.();
                camCodecFix = !camPub?.isMuted && !hasProcessor && (cam.publishOptions.videoCodec === 'h265') !== wantHevc;
            } else {
                layering = null;
            }
            const sharePub = lp.getTrackPublication(Track.Source.ScreenShare);
            const share = currentShareRef.current;
            const shareCodec = (sharePub?.track as { codec?: string } | undefined)?.codec;
            // A join still being worked out, or an empty room, leaves a live share alone.
            const liveShareHevc = liveShareWantsHevc(shareCodec === 'h265', roomState, allowed);
            // Never a native (hardware) share: its track is a stand-in, and a switch would publish a copy of that as the picture.
            const shareFix = !!share && !nativePipeRef.current && !!sharePub?.track && !!shareCodec && (shareCodec === 'h265') !== liveShareHevc;
            if (!layWant && !camCodecFix && !shareFix) return;

            busy = true;
            const lay = layering;
            void (async () => {
                if (layWant || camCodecFix) {
                    let codec: CameraCodec | undefined;
                    let reason = 'negotiation';
                    if (camCodecFix) {
                        if (wantHevc) {
                            codec = 'h265';
                            reason = hevcSwitchReason(true, blocked, roomState);
                        } else {
                            const s = cam!.mediaStreamTrack.getSettings?.() ?? {};
                            const base = await chooseCameraCodec(cameraStartOptions().codec, s.width ?? 1280, s.height ?? 720);
                            wantCameraH264HighRef.current = base.codec === 'h264' && base.h264Profile === 'high';
                            codec = base.codec;
                            reason = hevcSwitchReason(false, blocked, roomState);
                        }
                    }
                    const ok = await republishCamera(asCameraParticipant(lp), {
                        single: layWant ? layWant === 'single' : undefined, codec, reason,
                    }, (t, c) => new LocalVideoTrack(t, c, false));
                    if (ok && layWant) lay?.applied(layWant, performance.now());
                    if (ok && codec === 'h265') {
                        const fresh = lp.getTrackPublication(Track.Source.Camera)?.track;
                        if (fresh) void watchHardwareCamera(asCameraParticipant(lp), asCameraTrack(fresh as LocalVideoTrack)!, cameraStartOptions());
                    }
                }
                if (shareFix && share) {
                    const codec: ScreenShareCodec = liveShareHevc ? 'h265' : shareBaseCodecRef.current;
                    wantH264HighRef.current = codec === 'h264' && shareBaseHighRef.current;
                    const reason = hevcSwitchReason(liveShareHevc, blocked, roomState);
                    // Leaving H.265 because of a viewer / a failed encoder, onto a SOFTWARE codec: hold the frame
                    // rate (shareQualityPlan.ts). Back onto H.265: hardware again, nothing to hold.
                    const cause = liveShareHevc ? null : causeForHevcSwitch(reason);
                    if (liveShareHevc) shareFallbackHoldRef.current = null;
                    const holdBudget = cause ? noteShareFallback(share.sourceId, cause, 'h265', codec) : undefined;
                    const swapped = await swapShareCodec(lp as unknown as ShareParticipantLike, codec, share, {
                        makeTrack: t => new LocalVideoTrack(t, undefined, true),
                        lowerLayer: getShareLowLayerEnabled() && (codec === 'h265' || (codec === 'h264' && shareHwH264Ref.current)),
                        ...(viaPortalRef.current ? { box: captureBoxFor(share.resolution, codec) } : {}),
                        ...(holdBudget ? { pixelRateBudget: holdBudget } : {}),
                        reason,
                        announce: () => announceShareSwap(lp),
                    });
                    if (swapped && cause) announceShareFallback(share.sourceId, codec, share.frameRate, liveShareCaptureSize(lp));
                }
            })().catch(err => console.warn('[Call] republish failed:', err)).finally(() => { busy = false; });
        }, 1000);
        return () => { cancelled = true; clearInterval(iv); stopKillSwitchPoll(); };
    }, [room, cameraStartOptions]);

    // ── Camera encoder watchdog (utils/cameraEncoderStall.ts) ─────────────
    // A hardware camera encoder that stops producing frames MID-call (the
    // owner's NVIDIA H.264 High camera: 29 fps → 0 for the rest of the call
    // while capture kept running) is moved to the fallback encoder instead of
    // staying black. Dynacast-paused, muted, network-held and capture-starved
    // cameras are never judged. Stats only; no React state.
    React.useEffect(() => {
        if (!room) return;
        const lp = room.localParticipant;
        const detector = new EncoderStallDetector();
        const keys = new WeakMap<object, string>();
        let nextKey = 0;
        let busy = false;
        const iv = setInterval(() => {
            if (busy) return;
            const pub = lp.getTrackPublication(Track.Source.Camera);
            const track = pub?.track as (LocalVideoTrack & { sender?: RTCRtpSender }) | undefined;
            const sender = track?.sender;
            if (!pub || !track || !sender) return;
            busy = true;
            void (async () => {
                let key = keys.get(sender);
                if (!key) { key = `cam-${++nextKey}`; keys.set(sender, key); }
                const report = await sender.getStats();
                const sample = encoderStallSample({
                    at: performance.now(),
                    trackKey: key,
                    publicationMuted: !!pub.isMuted,
                    trackLive: track.mediaStreamTrack?.readyState === 'live',
                    roomConnected: room.state === ConnectionState.Connected,
                    encodings: sender.getParameters().encodings,
                    stats: report.values() as Iterable<Record<string, unknown>>,
                });
                if (detector.observe(sample) !== 'stalled') return;
                await recoverStalledCamera(asCameraParticipant(lp), cameraStartOptions());
            })().catch(err => console.warn('[Camera] encoder watchdog:', err)).finally(() => { busy = false; });
        }, ENCODER_STALL_SAMPLE_MS);
        return () => clearInterval(iv);
    }, [room, cameraStartOptions]);

    // Settings → Voice & Video → Camera quality (or "Lower" on the performance
    // offer) while the camera is live: restart the capture at the new cap and
    // rebuild the ladder. A camera that is off picks it up on its next publish.
    React.useEffect(() => {
        if (!localParticipant) return;
        let last = getCameraQualityTier();
        return subscribeCameraQualityPrefs(() => {
            const tier = getCameraQualityTier();
            if (tier === last) return;
            last = tier;
            void applyCameraTier(asCameraParticipant(localParticipant), tier);
        });
    }, [localParticipant]);

    // Transient notice shown above the call UI when a screenshare audio choice
    // hits a platform limit (e.g. per-window audio requires Windows). Auto-
    // dismisses after ~6s; manually dismissable via the close button.
    const [screenShareNotice, setScreenShareNotice] = React.useState<{
        tone: 'info' | 'warn';
        text: string;
        /** One follow-up the notice offers (a window share Windows refused: "Share the whole screen instead"). */
        action?: { label: string; run: () => void };
    } | null>(null);
    // The encoder-overload suggestion, as an offer card (call/ShareOverloadOffer.tsx). Holds the
    // call's offer slot while up, so it never stacks on the webcam or gaming offers.
    const [overloadOffer, setOverloadOffer] = React.useState<ShareOverloadOfferProps | null>(null);
    const closeOverloadOffer = React.useCallback(() => {
        setOverloadOffer(null);
        releaseCallOfferSlot(OVERLOAD_OFFER_SLOT);
    }, []);
    React.useEffect(() => () => releaseCallOfferSlot(OVERLOAD_OFFER_SLOT), []);
    // Nothing to suggest about once the share has stopped.
    const sharingForOffer = !!localParticipant?.isScreenShareEnabled;
    React.useEffect(() => { if (!sharingForOffer) closeOverloadOffer(); }, [sharingForOffer, closeOverloadOffer]);
    const screenShareNoticeRef = React.useRef(screenShareNotice);
    React.useEffect(() => { screenShareNoticeRef.current = screenShareNotice; }, [screenShareNotice]);
    React.useEffect(() => {
        if (!screenShareNotice) return;
        // A notice that offers something stays long enough to be read and acted on.
        const id = setTimeout(() => setScreenShareNotice(null), screenShareNotice.action ? 20_000 : 6000);
        return () => clearTimeout(id);
    }, [screenShareNotice]);
    // The Windows host's capture went another way, or gave no picture at all: one plain sentence (utils/shareCaptureNotice.ts).
    React.useEffect(() => window.electronAPI?.onShareCaptureNotice?.((raw) => {
        const code = parseShareCaptureNotice(raw);
        if (!code) return;
        if (code === 'capture_failed') noteShareCaptureFailed();   // LocalMediaStopGuard: do not start the same share again
        setScreenShareNotice({ tone: code === 'capture_failed' ? 'warn' : 'info', text: shareCaptureNoticeText(code) });
    }), []);
    // Per share: what the encoder-overload watch has already said and what the
    // user dismissed (shareEncoderOverload.ts). Keyed by the shared source.
    const overloadRef = React.useRef<{ sourceId: string; watch: EncoderOverloadWatch } | null>(null);
    // Same, for a game in front starving the share (shareGameStarve.ts); shares the offer card and its slot.
    const starveRef = React.useRef<{ sourceId: string; watch: GameStarveWatch } | null>(null);
    // The share's keep-alive stage while one is on the sender (utils/shareKeepAlive.ts). Always put back
    // (or released) before a retune, a swap, a republish or the share's end.
    const keepAliveRef = React.useRef<{ handle: KeepAliveHandle; sid: string } | null>(null);
    const keepAliveBusyRef = React.useRef(false);
    const stopKeepAlive = React.useCallback(async (): Promise<void> => {
        const cur = keepAliveRef.current;
        if (!cur) return;
        keepAliveRef.current = null;
        const st = cur.handle.stats();
        await cur.handle.stop().catch(() => { /* the share is gone */ });
        logCallEvent('share_keepalive', { phase: 'stopped', real: st.real, repeats: st.repeated, errors: st.errors });
    }, []);
    const stopKeepAliveRef = React.useRef(stopKeepAlive);
    stopKeepAliveRef.current = stopKeepAlive;
    // The one-click answer to a suggestion goes through the same path as the quality chips.
    const adjustScreenShareQualityRef = React.useRef<((r: ScreenShareOptions['resolution'], f: ScreenShareOptions['frameRate']) => Promise<void>) | null>(null);

    // Whether the native audio_capture.node addon (WASAPI on Windows,
    // ScreenCaptureKit on macOS 13+) is actually loaded and usable in the
    // main process. The preload *always* exposes startWindowAudioCapture, so we
    // cannot infer capability from its mere existence — on Linux (and macOS
    // older than 13) the IPC returns false and we'd silently publish no audio track at all. Probing once
    // at mount lets us route non-Windows builds through LiveKit's getDisplayMedia
    // audio path (Chromium loopback) instead.
    const [nativeAudioSupported, setNativeAudioSupported] = React.useState(false);
    React.useEffect(() => {
        window.electronAPI?.isAudioCaptureSupported?.()
            .then(v => {
                console.log('[ScreenShare] Native audio capture supported:', v,
                    v ? '— WASAPI per-process loopback active' : '— falling back to Chromium getDisplayMedia');
                setNativeAudioSupported(!!v);
            })
            .catch(() => setNativeAudioSupported(false));
    }, []);
    // Native window-audio capture state (WASAPI ApplicationLoopback on Windows,
    // ScreenCaptureKit on macOS 13+).
    // The native addon streams float32 PCM at 48 kHz / stereo / ~10 ms chunks.
    // We feed those chunks into an AudioWorkletNode ring buffer; the worklet pulls
    // at the AudioContext's own clock, so there's no absolute-time scheduling, no
    // per-chunk BufferSource churn, and drift handles itself (underruns silence,
    // overflows drop oldest frames).
    const nativeAudioCtxRef     = React.useRef<AudioContext | null>(null);
    const nativeDestinationRef  = React.useRef<MediaStreamAudioDestinationNode | null>(null);
    const nativeWorkletNodeRef  = React.useRef<AudioWorkletNode | null>(null);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
    const nativeAudioPubRef     = React.useRef<any>(null); // LiveKit LocalTrackPublication
    // Watchdog timer ref so stopNativeWindowAudio can cancel it before it fires
    // on a subsequent share (e.g. swap-source within 3 s).
    const nativeChunkWatchdogRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    // One row per step of the share's system audio (utils/shareAudioEvent.ts): fixed words and counts only.
    const logShareAudio = React.useCallback((i: ShareAudioInput) => {
        logCallEvent('share_audio', shareAudioEventDetail({ platform: window.electronAPI?.platform, ...i }));
    }, []);

    const stopNativeWindowAudio = React.useCallback(async (cause: string = 'restart') => {
        // Only a capture that was actually running is worth a row.
        if (nativeAudioCtxRef.current || nativeAudioPubRef.current) logShareAudio({ step: 'stopped', cause });
        // Cancel any pending "no chunks" watchdog from the previous capture session.
        if (nativeChunkWatchdogRef.current !== null) {
            clearTimeout(nativeChunkWatchdogRef.current);
            nativeChunkWatchdogRef.current = null;
        }
        window.electronAPI?.removeWindowAudioChunkListener?.();
        window.electronAPI?.removeWindowAudioProcessExitedListener?.();
        window.electronAPI?.removeWindowAudioFailedListener?.();
        window.electronAPI?.stopWindowAudioCapture?.();

        if (nativeWorkletNodeRef.current) {
            try { nativeWorkletNodeRef.current.disconnect(); } catch (_) { /* teardown is best-effort; the node/handle may already be closed */ }
            try { nativeWorkletNodeRef.current.port.close(); } catch (_) { /* teardown is best-effort; the node/handle may already be closed */ }
            nativeWorkletNodeRef.current = null;
        }
        if (nativeDestinationRef.current) {
            try { nativeDestinationRef.current.disconnect(); } catch (_) { /* teardown is best-effort; the node/handle may already be closed */ }
            nativeDestinationRef.current = null;
        }
        if (nativeAudioCtxRef.current) {
            await nativeAudioCtxRef.current.close().catch(() => {});
            nativeAudioCtxRef.current = null;
        }
        if (nativeAudioPubRef.current && localParticipant) {
            try {
                await localParticipant.unpublishTrack(nativeAudioPubRef.current.track);
            } catch (_) { /* best-effort; failure is non-fatal and intentionally ignored */ }
            nativeAudioPubRef.current = null;
        }
    }, [localParticipant, logShareAudio]);

    // When the OS ends the share externally (e.g. user hits "Stop" in the platform
    // overlay/notification instead of Cipherline's own controls), LiveKit flips
    // isScreenShareEnabled to false without us intervening — that only stops the
    // VIDEO track, though. Native window-audio capture (WASAPI, a SEPARATE
    // ScreenShareAudio publication, started/stopped independently — see
    // startNativeWindowAudio/stopNativeWindowAudio above) used to be torn down
    // ONLY from Cipherline's own in-app stop-sharing paths (the button, the
    // keybind, a source swap), all of which flip isScreenShareEnabled themselves.
    // The OS-native stop path bypasses every one of those, which meant stopping a
    // share via the platform's own "Stop sharing" bar left the WASAPI loopback
    // capture, its AudioContext/AudioWorkletNode, and the ScreenShareAudio
    // publication all running and still transmitting into the call — invisible to
    // the UI (which correctly showed "not sharing") until the user happened to
    // trigger an in-app stop path again or left the call. Routing the teardown
    // through THIS single effect, keyed on the one signal that's true regardless
    // of which path ended the share, closes that gap; stopNativeWindowAudio()
    // itself is fully idempotent (every step is null-guarded) so calling it here
    // in addition to the explicit in-app call sites is safe, not a double-teardown
    // bug.
    React.useEffect(() => {
        if (!localParticipant?.isScreenShareEnabled) {
            if (currentShareRef.current) {
                currentShareRef.current = null;
                setCurrentShare(null);
            }
            if (nativeAudioPubRef.current || nativeAudioCtxRef.current) {
                void stopNativeWindowAudio('share_end');
            }
            // A share that is being RESTARTED (change source / quality / layout,
            // an encoder-stall fallback) is briefly "not enabled" too, with its
            // next pipeline possibly already built: leave everything alone then.
            if (!shareStartRef.current?.starting) {
                stopCropPipeline();
                shareWatchdogRef.current?.dispose();
                shareWatchdogRef.current = null;
                shareResStepRef.current = 0;
                shareResStepSourceRef.current = null;
                setShareDisplayAspect(null);
            }
        }
    }, [localParticipant?.isScreenShareEnabled, stopNativeWindowAudio]);

    // Unified native capture entry point. Two modes:
    //   - 'window':  AC_LOOPBACK_INCLUDE on the shared app's root process tree.
    //                Captures only that app's audio. Used for single-window shares.
    //   - 'screen':  AC_LOOPBACK_EXCLUDE on Cipherline's own main PID tree.
    //                Captures all system audio EXCEPT Cipherline itself, which
    //                prevents the call's own audio from being fed back into the
    //                share. Used for full-screen shares.
    const startNativeWindowAudio = React.useCallback(async (
        mode: 'window' | 'screen',
        sourceId: string,
        // Linux Wayland window share: the handle of the app whose audio the picker chose
        // (electron/app-audio.ts). The portal gives the window no pid, so this - not a pid - names the audio.
        appHandle?: string | null,
    ) => {
        const viaApp = mode === 'window' && !!appHandle && window.electronAPI?.platform === 'linux';
        // The share_audio rows say "app" for it (fixed words and counts only - never the app's name).
        const logMode: 'screen' | 'window' | 'app' = viaApp ? 'app' : mode;
        if (!window.electronAPI?.startWindowAudioCapture || (viaApp && !window.electronAPI.startAppAudioCapture)) {
            console.warn('[NativeAudio] Electron API not available');
            logShareAudio({ step: 'skipped', mode: logMode, why: 'no_api' });
            return;
        }

        // Defensive: tear down any in-flight capture from a previous share attempt
        // so we can't stack publications ("publishing a second track with the same source").
        await stopNativeWindowAudio('start_again');

        // Resolve the PID and WASAPI mode based on share type.
        let targetPid: number | null = null;
        let wasapiMode: 'include' | 'exclude' = 'include';

        if (viaApp) {
            // No pid to resolve: main turns the handle into the app, and keeps Cipherline's own audio out.
            console.log('[NativeAudio] window mode — capturing one app\'s audio (Wayland portal window)');
        } else if (mode === 'window') {
            if (!window.electronAPI?.getPidFromSourceId) {
                console.warn('[NativeAudio] getPidFromSourceId unavailable');
                logShareAudio({ step: 'skipped', mode: logMode, why: 'no_api' });
                return;
            }
            // For window sources, walk up from the renderer to the app's root process
            // so INCLUDE captures the Audio Service utility child as a descendant.
            targetPid = await window.electronAPI.getPidFromSourceId(sourceId);
            wasapiMode = 'include';
            if (!targetPid) {
                console.warn('[NativeAudio] Could not resolve root PID for source', sourceId,
                    '— video share continues without audio.');
                logShareAudio({ step: 'skipped', mode: logMode, why: window.electronAPI?.platform === 'linux' ? 'window_unsupported' : 'no_pid' });
                setScreenShareNotice({
                    tone: 'warn',
                    text: windowAudioUnresolvedNotice(window.electronAPI?.platform),
                });
                return;
            }
            console.log('[NativeAudio] window mode — root PID for INCLUDE capture:', targetPid);
        } else {
            if (!window.electronAPI?.getOwnPid) {
                console.warn('[NativeAudio] getOwnPid unavailable');
                logShareAudio({ step: 'skipped', mode: logMode, why: 'no_api' });
                return;
            }
            // For screen sources, exclude Cipherline's own process tree from
            // system-wide loopback so the call audio is NOT captured back.
            targetPid = await window.electronAPI.getOwnPid();
            wasapiMode = 'exclude';
            console.log('[NativeAudio] screen mode — Cipherline PID for EXCLUDE capture:', targetPid);
        }
        const rootPid = targetPid ?? 0;   // 0 only for an app capture (viaApp), which never uses it

        // Create the AudioContext at 48 kHz to match the native capture format exactly.
        // This eliminates resampling (48000 -> hardware default) which was a source of
        // static in the previous BufferSource scheduler approach. If the OS refuses
        // (rare — most hardware supports 48 kHz), fall back to the default rate and
        // let the worklet's own logic handle any rate mismatch.
        let ctx: AudioContext;
        try {
            ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'playback' });
        } catch (_) {
            ctx = new AudioContext({ latencyHint: 'playback' });
        }
        nativeAudioCtxRef.current = ctx;

        // Chromium autoplay policy suspends AudioContext when created after an await
        // boundary (the user-gesture token is consumed by setScreenShareEnabled above).
        if (ctx.state !== 'running') {
            await ctx.resume();
        }
        console.log('[NativeAudio] AudioContext state:', ctx.state, 'sr:', ctx.sampleRate);

        // AudioWorklet ring-buffer pull node. Chunks arrive via
        // port.postMessage from the main thread; process() pulls frames at the
        // audio graph's own clock. Underruns output silence (no click) and
        // re-prime; standing excess latency (a stall's backlog) is trimmed back
        // to the prebuffer so system audio can't drift behind the screen video
        // — see utils/pcmRingWorkletSource.ts. Loaded as a Blob URL so packaged
        // builds don't have to resolve a file path.
        const workletSource = PCM_RING_WORKLET_SOURCE;

        const workletBlobUrl = URL.createObjectURL(
            new Blob([workletSource], { type: 'application/javascript' })
        );
        try {
            await ctx.audioWorklet.addModule(workletBlobUrl);
        } finally {
            URL.revokeObjectURL(workletBlobUrl);
        }

        const workletNode = new AudioWorkletNode(ctx, 'pcm-ring', {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2],
        });
        nativeWorkletNodeRef.current = workletNode;
        workletNode.port.onmessage = ({ data }: MessageEvent) => {
            if (data?.type !== 'trim') return;
            const droppedMs = Math.round(Number(data.droppedMs) || 0);
            console.log(`[NativeAudio] ring latency trimmed by ${droppedMs} ms (trim #${data.trims})`);
            logCallEvent('av_sync_ss_audio_trim', { dropped_ms: droppedMs, trims: Number(data.trims) || 0 });
        };

        const destination = ctx.createMediaStreamDestination();
        nativeDestinationRef.current = destination;
        workletNode.connect(destination);

        // Register chunk handler BEFORE starting capture to avoid dropped packets.
        // chunkWatchdog is declared as `let` here (before the handler) so the
        // closure can reference it safely once the timer is assigned post-start.
        // It's also stored in nativeChunkWatchdogRef so stopNativeWindowAudio can
        // cancel it if the user swaps source before the 3-second window elapses.
        let chunkCount = 0;
        const startedAtMs = performance.now();
        let chunkWatchdog: ReturnType<typeof setTimeout> | null = null;
        nativeChunkWatchdogRef.current = null; // clear any stale ref from prior capture
        window.electronAPI!.onWindowAudioChunk((chunk) => {
            const node = nativeWorkletNodeRef.current;
            if (!node) return;

            chunkCount++;
            // `chunk.data` is an ArrayBuffer owned by this callback — safe to view
            // and transfer ownership into the worklet (no copy across threads).
            const pcm = new Float32Array(chunk.data);
            node.port.postMessage(
                { type: 'pcm', pcm, channels: chunk.channels },
                [pcm.buffer]
            );

            if (chunkCount === 1) {
                logShareAudio({ step: 'first_chunk', mode: logMode, ms: performance.now() - startedAtMs });
                if (chunkWatchdog !== null) {
                    clearTimeout(chunkWatchdog);
                    chunkWatchdog = null;
                    nativeChunkWatchdogRef.current = null;
                }
                console.log(`[NativeAudio] FIRST CHUNK forwarded: frames=${pcm.length / chunk.channels} sr=${chunk.sampleRate} ch=${chunk.channels}`);
            } else if (chunkCount % 500 === 0) {
                console.log(`[NativeAudio] chunks forwarded=${chunkCount}`);
            }
        });

        // Reliability audit (Phase K): the native addon distinguishes "target
        // process exited" from ordinary silence (WASAPI keeps delivering
        // silent packets on a dead process's now-orphaned loopback session,
        // which the 3s "no chunks" watchdog below can't tell apart from a
        // quiet-but-alive app). Tear the native capture all the way down —
        // there is nothing left to capture — and say so, instead of the call
        // silently carrying a permanently-silent ScreenShareAudio track.
        window.electronAPI?.onWindowAudioProcessExited?.(() => {
            console.warn('[NativeAudio] Capture target process exited — stopping native audio capture.');
            logShareAudio({ step: 'exited', mode: logMode });
            setScreenShareNotice({
                tone: 'warn',
                text: mode === 'window'
                    ? i18n.t('The app you were sharing audio from has closed.')
                    : i18n.t('The process behind this audio capture has closed.'),
            });
            void stopNativeWindowAudio('exited');
        });

        // macOS (ScreenCaptureKit) reports start/stop failures asynchronously —
        // the start call itself returns before ScreenCaptureKit has answered.
        // 'stopped' is the user ending the share from the system's own control,
        // which already tears the video down, so it needs no message.
        window.electronAPI?.onWindowAudioFailed?.(({ reason }) => {
            console.warn('[NativeAudio] Native capture failed:', reason);
            logShareAudio({ step: 'failed', mode: logMode, reason, ms: performance.now() - startedAtMs });
            if (reason !== 'stopped') {
                setScreenShareNotice({
                    tone: 'warn',
                    text: reason === 'permission'
                        ? i18n.t('Cipherline needs Screen Recording permission to share audio. Allow it in System Settings → Privacy & Security → Screen & System Audio Recording, then restart Cipherline. Sharing video without audio.')
                        : reason === 'no-target'
                            ? i18n.t('Could not find the shared app for audio capture. Sharing video without audio.')
                            // Linux (PipeWire): the daemon went away or refused the connection mid-share.
                            : reason === 'unavailable' || reason === 'unsupported'
                                ? i18n.t('Sharing audio needs PipeWire, and it stopped responding. Sharing video without audio.')
                                : i18n.t('Audio capture failed. Sharing video without audio.'),
                });
            }
            void stopNativeWindowAudio('failed');
        });

        // Hand off to the native addon. For window shares this is INCLUDE on the
        // app's root tree (captures that app only); for full-screen shares this is
        // EXCLUDE on Cipherline's own tree (captures everything else, no feedback).
        // A Wayland portal window (viaApp) has no pid: main starts the picked APP's streams instead,
        // from the handle it issued (never a pid or a name from here).
        console.log(viaApp
            ? '[NativeAudio] Calling startAppAudioCapture'
            : `[NativeAudio] Calling startWindowAudioCapture: pid=${rootPid} mode=${wasapiMode}`);
        logShareAudio({ step: 'starting', mode: logMode });
        let audioToken = grantTokenFor(shareGrantRef.current, sourceId) ?? grantTokenFor(windowAudioGrantRef.current, sourceId);
        windowAudioGrantRef.current = null;
        if (!audioToken && mode === 'window' && !viaApp) {
            // The VIDEO is a screen (Windows would not capture this window: its monitor cropped to it, or
            // "share the whole screen instead" - windowShareFallback.ts), so the share's grant names the
            // screen. The window's audio needs a grant of its own: the live share's consent continued when
            // it already carries this audio (an automatic restart), else a new one (trusted only on a fresh
            // click - main decides, capture-consent.authorizeAudio).
            const g = (await continueCaptureGrant(sourceId, true)) ?? (await mintCaptureGrant(sourceId, true));
            audioToken = grantTokenFor(g, sourceId);
        }
        const started = viaApp
            ? await window.electronAPI!.startAppAudioCapture!(appHandle!, audioToken)
            : await window.electronAPI!.startWindowAudioCapture(rootPid, wasapiMode, audioToken);
        if (!started) {
            console.warn('[NativeAudio] startWindowAudioCapture returned false — native capture failed to init');
            logShareAudio({ step: 'refused', mode: logMode, ms: performance.now() - startedAtMs });
            setScreenShareNotice({
                tone: 'warn',
                text: i18n.t('Audio capture could not be started. Sharing video without audio.'),
            });
            return;
        }
        console.log('[NativeAudio] startWindowAudioCapture returned true — waiting for first chunk...');

        // 3-second watchdog: if no PCM chunks arrive, WASAPI started silently but
        // isn't delivering audio. Surface a warning so users don't wonder why
        // their share is silent. Clear the timer on the first chunk.
        chunkWatchdog = setTimeout(() => {
            nativeChunkWatchdogRef.current = null;
            if (chunkCount === 0) {
                logShareAudio({ step: 'no_chunks', mode: logMode, ms: performance.now() - startedAtMs });
                console.warn('[NativeAudio] No chunks received in 3s after capture start.',
                    `pid=${rootPid} mode=${wasapiMode}`,
                    '— native capture is silent. Possible causes: target app has no audio,',
                    'WASAPI EXCLUDE mode may not capture audio routed through audiodg.exe,',
                    'the audio service sandbox blocks per-process capture for this app,',
                    'or (macOS) ScreenCaptureKit has no audio-producing app in the filter.');
                setScreenShareNotice({
                    tone: 'warn',
                    text: viaApp
                        ? i18n.t('No audio detected from that app yet. It may not be playing anything right now; it is picked up as soon as it does.')
                        : mode === 'window'
                        ? i18n.t('No audio detected from this window. The app may not be producing sound.')
                        : i18n.t('No system audio captured. Audio may be routed through a process Cipherline cannot intercept.'),
                });
            }
        }, 3000);
        nativeChunkWatchdogRef.current = chunkWatchdog;

        // Publish the MediaStream audio track to LiveKit as ScreenShareAudio
        if (!localParticipant) return;
        const mediaTrack = destination.stream.getAudioTracks()[0];
        if (!mediaTrack) {
            console.warn('[NativeAudio] No audio track on destination');
            return;
        }

        // Surgical override: LiveKit's LocalAudioTrack reads getSettings() on the underlying
        // MediaStreamTrack and advertises AudioTrackFeature flags (TF_NOISE_SUPPRESSION,
        // TF_ECHO_CANCELLATION, TF_AUTO_GAIN_CONTROL) to the SFU based on those values.
        // Chrome bakes all three to `true` on MediaStreamAudioDestinationNode tracks and
        // refuses applyConstraints() on WebAudio-sourced tracks. Patching getSettings on
        // this single track instance is the only way to stop the processing flags from
        // being announced without forking livekit-client. Scoped to this track only.
        const origGetSettings = mediaTrack.getSettings.bind(mediaTrack);
        mediaTrack.getSettings = () => ({
            ...origGetSettings(),
            ...UNPROCESSED_TRACK_SETTINGS,
        });

        try {
            // Wrap in LocalAudioTrack ourselves. Third arg `userProvidedTrack=true` stops
            // LiveKit from invoking applyConstraints() on our WebAudio track (which would
            // throw OverconstrainedError) and from re-sampling the getSettings() output.
            const localAudioTrack = new LocalAudioTrack(mediaTrack, undefined, true);

            // Music-grade publish options: disable DTX (no "silence" in music/game audio),
            // disable RED (latency over redundancy for live shares), force stereo Opus at
            // 192 kbps to match Discord's "high-quality streamer mode" audio.
            const publication = await localParticipant.publishTrack(localAudioTrack, {
                source: Track.Source.ScreenShareAudio,
                name:   'screen-audio',
                dtx:    false,
                red:    false,
                forceStereo: true,
                audioPreset: { maxBitrate: 192_000 },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
            } as any);
            nativeAudioPubRef.current = publication;
            console.log('[NativeAudio] Published to LiveKit (music-grade, NS/EC/AGC disabled)');
        } catch (err) {
            console.error('[NativeAudio] Failed to publish native audio track:', err);
        }
    }, [localParticipant, stopNativeWindowAudio, logShareAudio]);

    // Electron IPC: fires when getDisplayMedia is intercepted by setDisplayMediaRequestHandler.
    React.useEffect(() => {
        if (!window.electronAPI?.onShowScreensharePicker) return;
        const unsub = window.electronAPI.onShowScreensharePicker(() => {
            const pending = pendingScreenShareRef.current;
            if (pending) {
                // What main decided, when it refused: the page only sees an AbortError (Electron answers a
                // null callback with INVALID_DISPLAY_CAPTURE_CONSTRAINTS), whichever of them it was. A fixed
                // word, never a source's id or name. Kept for the window-capture fallback (windowShareFallback.ts).
                const answered = window.electronAPI!.resolveDesktopSource(pending.sourceId, pending.audio, pending.grantToken ?? undefined)
                    .then(outcome => {
                        if (outcome && outcome !== 'ok') logCallEvent('share_start', { verdict: 'resolve_refused', why: outcome });
                        return typeof outcome === 'string' ? outcome : null;
                    }, () => null /* the capture's own error reports this */);
                resolveOutcomeRef.current = answered;
                pendingScreenShareRef.current = null;
            }
        });
        return unsub;
    }, []);

    const [hiddenVideoIds, setHiddenVideoIds] = React.useState<Set<string>>(new Set());
    const [hiddenScreenShareIds, setHiddenScreenShareIds] = React.useState<Set<string>>(new Set());

    const toggleHideVideo = (id: string, hide: boolean) => {
        setHiddenVideoIds(prev => {
            const next = new Set(prev);
            if (hide) next.add(id); else next.delete(id);
            return next;
        });
    };

    // Mirror local-mute / hidden-video / hidden-screenshare sets into CallContext so
    // ServerContextPanel's huddle right-click menu (outside this component) can
    // render the same Mute / Hide Video / Hide Screen Share checkboxes from
    // PopoverMenu with the correct current state.
    React.useEffect(() => { setLocalMutedIdsCtx?.(localMutedParticipantIds); }, [setLocalMutedIdsCtx, localMutedParticipantIds]);
    React.useEffect(() => { setHiddenVideoIdsCtx?.(hiddenVideoIds); }, [setHiddenVideoIdsCtx, hiddenVideoIds]);
    React.useEffect(() => { setHiddenScreenShareIdsCtx?.(hiddenScreenShareIds); }, [setHiddenScreenShareIdsCtx, hiddenScreenShareIds]);

    // P2-REND-3: toggleHideScreenShare references participants/subscribedScreenshares
    // which change over the call lifetime. Register a stable wrapper through a ref
    // so outside-call callers (ServerContextPanel) always get the live closure.
    const toggleHideScreenShareRef = React.useRef<((id: string, hide: boolean) => Promise<void>) | null>(null);

    React.useEffect(() => {
        if (!registerLocalToggles) return;
        registerLocalToggles({
            toggleLocalMute: toggleParticipantLocalMute,
            toggleHideVideo,
            toggleHideScreenShare: (id, h) => { toggleHideScreenShareRef.current?.(id, h); },
        });
        return () => registerLocalToggles({});
    }, [registerLocalToggles]);

    // Stop watching a remote screenshare — the inverse of ScreenShareGate's
    // Watch click (see utils/stopWatchingScreenshare.ts). Dropping the id from
    // `subscribedScreenshares` is what (a) returns the tile to the Watch gate,
    // (b) stops the auto-resubscribe effect re-taking it, and (c) removes this
    // client from the sharer's viewer list: the metadata effect above re-derives
    // `watching_shares` from this very set. The tracks are then unsubscribed
    // (video + share audio), and focus closes if this share was the stage.
    // ALSO the path "Hide screen share" takes (toggleHideScreenShare below): a
    // hidden share must not keep downloading or keep counting this client as a
    // viewer, so hide and stop-watching are one code path, not two.
    const handleStopWatchingScreenshare = (identity: string) => {
        setSubscribedScreenshares(prev => withoutIdentity(prev, identity));
        const sharer = participants.find(part => part.identity === identity);
        if (sharer) void unsubscribeShareTracks(sharer);
        if (callCtx?.focusedStream && focusAfterStopWatching(callCtx.focusedStream, identity) === null) {
            callCtx.setFocusedStream(null);
        }
    };

    const toggleHideScreenShare = async (id: string, hide: boolean) => {
        // Your own share is a local preview and this flag is all there is to
        // hiding it: nothing here may reach the watch set or the publication. The
        // path below would put you in your own `watching_shares` (a viewer count
        // of yourself) and treat your publication as a subscription. What goes to
        // the room is not this client's preview, so hiding it changes nothing there.
        if (id === localParticipant?.identity) {
            setHiddenScreenShareIds(prev => {
                const next = new Set(prev);
                if (hide) next.add(id); else next.delete(id);
                return next;
            });
            return;
        }
        // Hiding = no longer watching: leave the viewer list and unsubscribe the
        // video + share audio (same path as the tile's red X). Idempotent when
        // this client was not subscribed (e.g. hiding the Watch prompt).
        if (hide) handleStopWatchingScreenshare(id);
        setHiddenScreenShareIds(prev => {
            const next = new Set(prev);
            if (hide) next.add(id); else next.delete(id);
            return next;
        });

        if (!hide) {
            const p = participants.find(part => part.identity === id);
            if (p && !subscribedScreenshares.has(id)) {
                try {
                    // Video only — joining the watch set below is what brings
                    // the share's audio (useScreenShareAudioSubscriptions).
                    const ssPub = p.getTrackPublication(Track.Source.ScreenShare) as RemoteTrackPublication | undefined;
                    if (ssPub && !ssPub.isSubscribed) await ssPub.setSubscribed(true);
                    setSubscribedScreenshares(prev => {
                        const next = new Set(prev);
                        next.add(id);
                        return next;
                    });
                } catch (e) {
                    console.error('Failed to subscribe to screenshare automatically', e);
                }
            }
        }
    };
    // Keep ref current so the stable wrapper registered above always calls the
    // latest closure (with fresh participants / subscribedScreenshares).
    toggleHideScreenShareRef.current = toggleHideScreenShare;

    // Decode cap ("Reduced" / "Data saver" incoming video): at most DECODE_CAP
    // remote cameras are decoded at once — the focused one, then the people
    // who spoke most recently (speakOrder: never drops anyone who has spoken,
    // so the set only changes when someone NEW starts talking), then roster
    // order. The rest show as avatars until they speak; their tiles unmount,
    // so remoteVideoDemand pauses those streams at the SFU (nothing arrives to
    // decrypt or decode). Kept separate from hiddenVideoIds, which is the
    // user's own per-person "Hide video" and drives the menus.
    const incomingVideoMode = useIncomingVideoMode();
    const userVisibleRemoteCams = remoteCamParticipants.filter(p => !hiddenVideoIds.has(p.identity));
    const decodeFocusId = awayFocus ?? (callCtx?.focusedStream?.source === Track.Source.Camera ? callCtx.focusedStream.identity : null);
    // Cheap (a few dozen ids at most) — computed per render, read only via .has().
    const budgetOrder = userVisibleRemoteCams.map(p => p.identity);
    // Every mode has a cap now: 'auto' a roomy one (AUTO_DECODE_CAP, only bites in a big call), the others DECODE_CAP.
    const budgetDecoded = chooseDecodedSet({ order: budgetOrder, focused: decodeFocusId, recentSpeakers: speakOrder, cap: decodeCapFor(incomingVideoMode) });
    const budgetHiddenVideoIds = new Set(budgetDecoded ? budgetOrder.filter(id => !budgetDecoded.has(id)) : []);
    const visibleRemoteCamParticipants = videoAway ? [] : userVisibleRemoteCams.filter(p => !budgetHiddenVideoIds.has(p.identity));
    const decodeCapHidden = budgetHiddenVideoIds.size;
    React.useEffect(() => { logCallEvent('incoming_mode', { mode: incomingVideoMode }); }, [incomingVideoMode]);
    React.useEffect(() => {
        if (incomingVideoMode === 'auto' && decodeCapHidden === 0) return;
        logCallEvent('decode_cap', { cap: decodeCapFor(incomingVideoMode), decoded: userVisibleRemoteCams.length - decodeCapHidden, avatars: decodeCapHidden });
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [incomingVideoMode, decodeCapHidden]);

    // Scroll-safe active speaker sorting
    const scrollContainerRef = React.useRef<HTMLDivElement>(null);
    const videoTilesRef = React.useRef<HTMLDivElement>(null); // wraps ONLY video tiles
    const audioOnlyStripRef = React.useRef<HTMLDivElement>(null);
    const audioOnlyNormalRef = React.useRef<HTMLDivElement>(null);
    const audioOnlyNormalHeight = React.useRef(0); // cached height of normal section
    const audioOnlyCountRef = React.useRef(0); // always-fresh participant count for interval
    const anyVideoRef = React.useRef(false);
    const controlBarRef = React.useRef<HTMLDivElement>(null);
    const [isScrollable, setIsScrollable] = React.useState(false);

    // ── Video-overflow detection ─────────────────────────────────────────────
    // Active-speaker promotion only makes sense when a video tile is actually cut
    // off at the bottom of the visible panel (so someone speaking could be out of
    // sight). When every tile is fully visible, reordering is just annoying, so
    // it stays off. It is NOT a tile count: how many fit depends on the monitor,
    // the sidebar width (tiles are 16:9) and the window height.
    //
    // This is a pure measurement — the tile strip's natural bottom (a 1-px
    // sentinel after the last tile) against the bottom of the visible scroll zone
    // (or the floating call pill, whichever is higher) — recomputed on resize.
    // It is NOT latched: promotion only reorders tiles of equal size, so it can't
    // change the measurement and there is no oscillation to guard against. (The
    // previous IntersectionObserver version latched ON for good the first time the
    // sentinel was clipped, which the tile strip's mount height animation does
    // for free.)
    const videoBottomSentinelRef = React.useRef<HTMLDivElement>(null);
    const [isVideoOverflowing, setIsVideoOverflowing] = React.useState(false);

    // The control bar is rendered via portal to `#call-controlbar-root` (lives at
    // the bottom of the chat panel) so it pins to the bottom of the panel rather
    // than the bottom of the call section. We track the target node in state +
    // a useLayoutEffect so the FIRST render after mount finds it and avoids the
    // single-frame flicker of inline rendering. Falls back to inline render when
    // no target exists (e.g. embedded in a non-Dashboard host).
    // The control bar is portaled to #call-controlbar-root (at the bottom of the
    // right panel) so it stays pinned regardless of scroll position. We use a
    // polling + MutationObserver pattern so the target is reliably found even
    // when the portal targets move between DOM positions (e.g. tab switches,
    // context-aware repositioning when the user navigates away from a server).
    const [controlsRoot, setControlsRoot] = React.useState<HTMLElement | null>(
        () => (typeof document !== 'undefined' ? document.getElementById('call-controlbar-root') : null)
    );
    // Poll until the target appears (or reappears after being removed).
    React.useEffect(() => {
        if (controlsRoot && document.body.contains(controlsRoot)) return;
        let cancelled = false;
        const tryFind = () => {
            if (cancelled) return;
            const el = document.getElementById('call-controlbar-root');
            if (el) { setControlsRoot(el); return; }
            requestAnimationFrame(tryFind);
        };
        tryFind();
        return () => { cancelled = true; };
    }, [controlsRoot]);
    // Watch for the target being removed so we restart the poll.
    React.useEffect(() => {
        if (!controlsRoot) return;
        const obs = new MutationObserver(() => {
            if (!document.body.contains(controlsRoot)) setControlsRoot(null);
        });
        obs.observe(document.body, { childList: true, subtree: true });
        return () => obs.disconnect();
    }, [controlsRoot]);

    // ── Fullscreen borrows the SAME control bar ──────────────────────────────
    // FullscreenOverlay used to hand-roll its own row of six ClButtons, which
    // meant fullscreen quietly missed everything ControlBar had grown since:
    // the right-click device pickers, the live-share stop+options segment, the
    // Pro upgrade prompt on a gated camera, the server-mute disabled states,
    // and the glass capsule itself. Rather than copy any of that, the one real
    // <ControlBar> simply changes address while fullscreen is up — it re-mounts
    // into #call-fullscreen-controls-root (Dashboard.tsx), which index.css
    // positions above the overlay off <html data-cl-fullscreen>.
    //
    // Same polling shape as controlsRoot above, and for the same reason: the
    // target is a plain div that always exists, but this component can render
    // before Dashboard's tree has committed on a cold mount.
    const [fsControlsRoot, setFsControlsRoot] = React.useState<HTMLElement | null>(
        () => (typeof document !== 'undefined' ? document.getElementById('call-fullscreen-controls-root') : null)
    );
    React.useEffect(() => {
        if (fsControlsRoot && document.body.contains(fsControlsRoot)) return;
        let cancelled = false;
        const tryFind = () => {
            if (cancelled) return;
            const el = document.getElementById('call-fullscreen-controls-root');
            if (el) { setFsControlsRoot(el); return; }
            requestAnimationFrame(tryFind);
        };
        tryFind();
        return () => { cancelled = true; };
    }, [fsControlsRoot]);
    // Falls back to the docked slot if the fullscreen target is somehow absent,
    // so the controls can never end up rendered nowhere.
    const activeControlsRoot = callCtx?.isFullscreen ? (fsControlsRoot ?? controlsRoot) : controlsRoot;

    // When rendering inside a voice channel (noRinging=true) the video tiles are
    // portaled to #call-video-root so they appear at the very top of the right panel
    // above the voice channel list, without SidebarConference needing to own full
    // panel height. Same polling + observer pattern as controlsRoot.
    const [videoRoot, setVideoRoot] = React.useState<HTMLElement | null>(
        () => (typeof document !== 'undefined' ? document.getElementById('call-video-root') : null)
    );
    React.useEffect(() => {
        if (videoRoot && document.body.contains(videoRoot)) return;
        let cancelled = false;
        const tryFind = () => {
            if (cancelled) return;
            const el = document.getElementById('call-video-root');
            if (el) { setVideoRoot(el); return; }
            requestAnimationFrame(tryFind);
        };
        tryFind();
        return () => { cancelled = true; };
    }, [videoRoot]);
    React.useEffect(() => {
        if (!videoRoot) return;
        const obs = new MutationObserver(() => {
            if (!document.body.contains(videoRoot)) setVideoRoot(null);
        });
        obs.observe(document.body, { childList: true, subtree: true });
        return () => obs.disconnect();
    }, [videoRoot]);



    // Apply active-speaker promotion only when the list is long enough to scroll.
    // When everything fits on screen, preserve join order so nobody jumps around.
    // Promoted participants appear first in promotion-recency order; everyone else
    // keeps their original position in the list.
    const applyPromotion = <T extends { identity: string }>(list: T[]): T[] =>
        applyPromotionShared(list, promotedIds);

    // Promote active speakers to the top when tiles overflow the visible area.
    // isVideoOverflowing is measured from the sentinel below the tile list.
    const sortedVisibleRemoteCamParticipants = isVideoOverflowing
        ? applyPromotion(visibleRemoteCamParticipants)
        : visibleRemoteCamParticipants;

    // Camera tiles in the side panel. Each tile picks its own simulcast layer
    // from its rendered size × DPR, capped by this count (≤4 / 5–9 / 10+) —
    // utils/remoteVideoQuality.ts.
    const totalCamTiles = (localCam ? 1 : 0) + visibleRemoteCamParticipants.length;

    const visibleScreenShareParticipants = videoAway ? [] : screenShareParticipants.filter(p => !hiddenScreenShareIds.has(p.identity));

    // Your own preview, unless you hid it. Only what THIS client draws: `localScreenShare`
    // stays the truth about whether you are sharing, and everything about the share
    // itself keeps reading that.
    const ownShareHidden = !!localScreenShare && hiddenScreenShareIds.has(localScreenShare.identity);
    const localShareTile = localScreenShare && !ownShareHidden && !videoAway ? localScreenShare : null;

    const videoParticipantIds = new Set([
        ...(localCam ? [localParticipant!.identity] : []),
        ...(localShareTile ? [localParticipant!.identity] : []),
        ...visibleRemoteCamParticipants.map(p => p.identity),
        ...visibleScreenShareParticipants.map(p => p.identity),
    ]);

    // Stable base list: ALL participants (local first, then join order).
    // Video/screenshare participants are intentionally kept in this list so
    // they remain clickable and manageable in the sidebar row view even when
    // their tiles are visible above (voice-channel / huddle mode).
    const audioOnlyParticipantsBase = participants
        .sort((a, b) => {
            if (a.identity === localParticipant?.identity) return -1;
            if (b.identity === localParticipant?.identity) return 1;
            return 0;
        });

    // For DM / group calls (noRinging=false) video tiles are rendered inline,
    // so participants who have video should NOT also appear as avatar bubbles
    // in the participant grid — filter them out.
    const audioOnlyParticipantsBaseFiltered = noRinging
        ? audioOnlyParticipantsBase
        : audioOnlyParticipantsBase.filter(p => !videoParticipantIds.has(p.identity));

    // Promote active speakers in the audio-only / participant-row list when video
    // tiles are overflowing — if the video section is crowded, the audio rows
    // below it are certainly off-screen too, so speakers should float up there.
    const audioOnlyParticipants = isVideoOverflowing
        ? (() => {
            const local = audioOnlyParticipantsBaseFiltered.filter(p => p.identity === localParticipant?.identity);
            const remote = audioOnlyParticipantsBaseFiltered.filter(p => p.identity !== localParticipant?.identity);
            return [...local, ...applyPromotion(remote)];
        })()
        : audioOnlyParticipantsBaseFiltered;

    const anyVideo = videoParticipantIds.size > 0;

    // Keep refs current so the polling interval never has stale values.
    // Invalidate the cached normal-height when the participant count changes
    // so we don't use a height measured for a different number of cards.
    if (audioOnlyCountRef.current !== audioOnlyParticipants.length) {
        audioOnlyNormalHeight.current = 0;
    }
    audioOnlyCountRef.current = audioOnlyParticipants.length;
    anyVideoRef.current = anyVideo;

    // Audio-only is always rendered OUTSIDE the scroll container (in both compact and
    // normal modes). This means el.scrollHeight = video tiles only, and
    // el.parentElement.clientHeight = the outer div height, which never changes when
    // we switch between compact/normal. No feedback loop is possible.
    //
    // Formula:   compact = V + normalH > parentH - controlBarH
    // where V = el.scrollHeight (video content), parentH is constant for a given
    // window size, and normalH is the cached/estimated audio-only normal section height.
    // Keep noRinging accessible inside the interval without adding it to deps.
    // noRinging is constant for the lifetime of a call (huddle vs DM/group call
    // never switches mid-call), so a ref is the right tool here.
    const noRingingRef = React.useRef(noRinging);
    noRingingRef.current = noRinging;

    React.useEffect(() => {
        const check = () => {
            const el = scrollContainerRef.current;
            if (!el) return;

            // No audio-only participants → always show normal (nothing to strip)
            if (!anyVideoRef.current || audioOnlyCountRef.current === 0) {
                setIsScrollable(false);
                return;
            }

            // In noRinging (huddle / voice-channel) mode the SidebarConference lives
            // inside a portal with no intrinsic height, so parentH = 0 and the
            // overflow test always fires false-positively, locking isScrollable=true
            // and hiding the participant row list. The compact audio strip is also
            // meaningless here — video tiles are portaled to #call-video-root so
            // there's nothing in the scroll area to overflow. Always keep rows visible.
            //
            // In DM / group call mode (noRinging=false) the same false-positive occurs:
            // #call-sidebar-root has overflow-y:auto so el.parentElement.clientHeight
            // equals the full content height, making V + normalH > parentH - controlBarH
            // always true (i.e. 0 > -96). The container already scrolls to handle
            // overflow — the compact strip is not needed and should not be shown.
            if (noRingingRef.current || !noRingingRef.current) {
                setIsScrollable(false);
                return;
            }

            // Cache normal section height while it's in the DOM
            const nm = audioOnlyNormalRef.current?.offsetHeight;
            if (nm) audioOnlyNormalHeight.current = nm;

            // Estimate height from participant count when not yet measured
            const normalH = audioOnlyNormalHeight.current > 0
                ? audioOnlyNormalHeight.current
                : Math.ceil(audioOnlyCountRef.current /
                    Math.max(1, Math.floor(el.clientWidth / 112))) * 112 + 16;

            // parentH never changes due to mode switches — it's the outer flex-1 div
            const parentH = el.parentElement?.clientHeight ?? 0;
            if (!parentH) return;

            const controlBarH = controlBarRef.current?.offsetHeight ?? 96;
            // Measure video tiles only — independent of whether audio-only is inside scroll container
            const V = videoTilesRef.current?.scrollHeight ?? el.scrollHeight;
            const BUFFER = 40;

            setIsScrollable(prev => {
                const wouldOverflow = V + normalH > parentH - controlBarH;
                const hasRoom = V + normalH <= parentH - controlBarH - BUFFER;
                return prev ? !hasRoom : wouldOverflow;
            });
        };

        // Was setInterval(check, 200) — five wakeups a second for the entire
        // life of every call. It could never change anything: `isScrollable`
        // starts false and EVERY branch above sets it false (the noRinging
        // test is `x || !x`, always true), so the measuring code below it is
        // unreachable and the compact strip never shows. Keeping the timer
        // only scheduled a no-op React state dispatch 5x/s while the call
        // pane was mounted. One call on mount preserves the exact behaviour
        // (and the resize listener stays, so a real relayout still re-runs it)
        // without the standing wakeup competing with the join transition.
        check();
        window.addEventListener('resize', check);
        return () => {
            window.removeEventListener('resize', check);
        };
    }, []); // stable — reads only from refs and DOM

    // Overflow detection (speaker promotion gate) — see the block near
    // videoBottomSentinelRef. Re-runs whenever the tile set changes.
    const videoTileCount = (localCam ? 1 : 0) + (localShareTile ? 1 : 0)
        + visibleRemoteCamParticipants.length + visibleScreenShareParticipants.length;
    React.useEffect(() => {
        const sentinel = videoBottomSentinelRef.current;
        const scroller = sentinel?.closest<HTMLElement>('[data-call-scroll-zone]') ?? null;
        if (!sentinel || !scroller) {
            setIsVideoOverflowing(false);
            return;
        }
        const measure = () => {
            const scRect = scroller.getBoundingClientRect();
            // The call controls lie over the bottom of the scroll zone (CallDock), so a
            // tile under them is as good as cut off: the visible bottom is the higher
            // of the zone's bottom edge and the strip's top.
            const bar = document.getElementById('call-controlbar-root');
            // Only a bar beside this zone: wherever else the call is shown, its controls are there with it.
            const barTop = bar && bar.childElementCount > 0 && scroller.parentElement?.contains(bar) ? (bar.closest('[data-call-bar]') ?? bar).getBoundingClientRect().top : Infinity;
            const visibleBottom = Math.min(scRect.bottom, barTop);
            // Sentinel bottom as it sits at scrollTop = 0, so scrolling can't flip
            // the result. getBoundingClientRect reports the in-flow position even
            // while the tile strip is height-clipped mid-animation.
            const bottomAtTop = sentinel.getBoundingClientRect().bottom + scroller.scrollTop;
            setIsVideoOverflowing(bottomAtTop > visibleBottom + 1);
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(scroller);
        if (sentinel.parentElement) ro.observe(sentinel.parentElement);
        const bar = document.getElementById('call-controlbar-root');
        if (bar) ro.observe(bar);
        window.addEventListener('resize', measure);
        return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
    }, [anyVideo, videoTileCount, noRinging, controlsRoot]);

    // ── Solo inactivity kick ──────────────────────────────────────────────────
    // If the local user is alone in the call for 15 minutes, show a countdown
    // dialog and then leave automatically.
    //
    // This is DELIBERATELY redundant with the server's own solo-kick timer
    // (CallsService's reaper, apps/api/src/calls/calls.service.ts): the server
    // round-trips through a 60s poll + LiveKit calls, so it lags this local
    // timer by anywhere from a few seconds to ~2 minutes, AND it depends on
    // Redis (CallsService.soloGet/soloSet) — if Redis is unreachable the
    // server-side solo tracker resets every poll and never fires at all. So
    // this local timer stays the primary, always-available trigger. The rare
    // case where the server's poll happens to land first (soloSince stamped
    // right at the true solo instant + reap cycle crosses 900s just ahead of
    // this timer's own +10s countdown) is handled via onInactivityWarning:
    // it tells Dashboard a same-session `call:solo_kick` is the server
    // catching up on a kick the client already owns, not a second real one,
    // so Dashboard skips the duplicate SoloKickDialog (see its soloKickEvent
    // effect).
    const [inactivityCountdown, setInactivityCountdown] = React.useState<number | null>(null);

    const remoteParticipantCount = participants.filter(
        p => p.identity !== localParticipant?.identity
    ).length;

    // The decision logic lives in utils/aloneLeave.ts (AloneGuard) so it can be tested without React or real timers.
    // It re-reads the LIVE room (room.remoteParticipants) and the server's voice presence before the countdown starts
    // and again before leaving: `participants` (useParticipants) can freeze after a reconnect, which in two prod rooms
    // (report ac33640d) showed the "alone" countdown to someone with a friend connected the whole time.
    const aloneSetting = useAloneLeaveSetting();
    const handleLeaveRef = React.useRef<() => void>(() => {});
    const hookOthersRef = React.useRef(0);
    hookOthersRef.current = remoteParticipantCount;
    const aloneGuard = React.useMemo(() => new AloneGuard({
        minutes: () => aloneLeaveMinutes(getAloneLeaveSetting()),
        probe: () => ({
            hook: hookOthersRef.current,
            live: (() => { try { return room ? realRemoteCount(room.remoteParticipants) : null; } catch { return null; } })(),
            presence: readAlonePresence(),
        }),
        schedule: (fn, ms) => setTimeout(fn, ms),
        cancel: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
        onCountdown: (secs) => {
            setInactivityCountdown(secs);
            onInactivityWarning?.(secs !== null);
        },
        onLeave: () => handleLeaveRef.current(),
        log: (c, action) => logCallEvent('alone_timer', {
            hook: c.hook, live: c.live ?? -1, presence: c.presence ?? -1, action, minutes: aloneLeaveMinutes(getAloneLeaveSetting()) ?? 0,
        }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [room]);
    React.useEffect(() => {
        if (remoteParticipantCount > 0) aloneGuard.disarm();   // someone is here: no countdown, drop any running one
        else aloneGuard.arm();
        return () => aloneGuard.disarm();
    }, [remoteParticipantCount, aloneSetting, aloneGuard]);

    // ── Alone: stop SENDING audio until somebody joins (utils/aloneUpstream.ts) ─
    // Same three sources as the auto-leave above; 30 s of certainty pauses the audio senders (encodings inactive -
    // the mute button, the processor, the meter and the self speaking ring are untouched). Anyone joining (LiveKit or
    // server presence), any doubt, a reconnect, a device switch or a new publication resumes at once. Video needs
    // nothing here: dynacast already switches off every layer nobody subscribes to. Independent of the auto-leave
    // setting, so "Never" + hours alone costs no upload either.
    const aloneUpstream = React.useMemo(() => {
        if (!room) return null;
        const r = room;
        return new AloneUpstream({
            probe: () => ({
                hook: hookOthersRef.current,
                live: r.state === ConnectionState.Connected ? realRemoteCount(r.remoteParticipants) : null,
                presence: readAlonePresence(),
            }),
            schedule: (fn, ms) => setTimeout(fn, ms),
            cancel: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
            now: () => Date.now(),
            pause: () => pauseAudioUpstream(r as unknown as UpstreamRoomLike),
            resume: () => resumeAudioUpstream(r as unknown as UpstreamRoomLike),
            onPaused: () => {
                upstreamPausedRef.current = true;
                setUpstreamPaused(true);
                logCallEvent('upstream_paused', { reason: 'alone' });
            },
            onResumed: (reason) => {
                upstreamPausedRef.current = false;
                setUpstreamPaused(false);
                logCallEvent('upstream_resumed', { reason });
            },
        });
    }, [room]);
    React.useEffect(() => {
        if (!room || !aloneUpstream) return;
        const c = aloneUpstream;
        // Resume FIRST on a join, before anything is read: the joiner subscribes right after this event.
        const onJoined = () => c.joined();
        const onLeft = () => c.check();
        const onConnState = (st: ConnectionState) => c.hold(st !== ConnectionState.Connected);
        const onDevice = (kind: MediaDeviceKind) => { if (kind !== 'audiooutput') c.interrupt('device'); };
        const onPublished = () => c.interrupt('publish');
        room.on(RoomEvent.ParticipantConnected, onJoined);
        // The SFU telling us somebody subscribed to one of our tracks is a join too. Harness: it arrived ~140 ms before
        // ParticipantConnected (and ~2.5 s before it for a joiner that publishes nothing), so the joiner's first audio
        // packet came at the same moment as in a call that was never paused.
        room.on(RoomEvent.LocalTrackSubscribed, onJoined);
        room.on(RoomEvent.ParticipantDisconnected, onLeft);
        room.on(RoomEvent.ConnectionStateChanged, onConnState);
        room.on(RoomEvent.ActiveDeviceChanged, onDevice);
        room.on(RoomEvent.LocalTrackPublished, onPublished);
        const offPresence = subscribeAlonePresence(() => c.check());
        c.hold(room.state !== ConnectionState.Connected);
        return () => {
            room.off(RoomEvent.ParticipantConnected, onJoined);
            room.off(RoomEvent.LocalTrackSubscribed, onJoined);
            room.off(RoomEvent.ParticipantDisconnected, onLeft);
            room.off(RoomEvent.ConnectionStateChanged, onConnState);
            room.off(RoomEvent.ActiveDeviceChanged, onDevice);
            room.off(RoomEvent.LocalTrackPublished, onPublished);
            offPresence();
        };
    }, [room, aloneUpstream]);
    // The roster hook moved (someone joined / left per the hook): re-read every source.
    React.useEffect(() => { aloneUpstream?.check(); }, [remoteParticipantCount, aloneUpstream]);
    // Going away (call left, or this component remounting into another portal while the room lives on): fail open.
    React.useEffect(() => () => {
        aloneUpstream?.dispose();
        upstreamPausedRef.current = false;
    }, [aloneUpstream]);

    const handleLeave = (deliberate: boolean = false) => {
        const wasLastPerson = peopleCount <= 1;
        // P2-REND-5: route through playSound so notification prefs are respected.
        // Remaining participants hear it via CallAudioEffects' participant-count
        // decreased path; this ensures the leaver hears it too.
        playSound('leave', soundsPrefs());
        // The actual teardown must FEEL instant: no awaited round-trips here.
        // The end-call notification is fire-and-forget — the server tolerates
        // it arriving after our LiveKit disconnect.
        //
        // NOT for huddle calls: sessionId there is a huddle_calls.call_id, which
        // has no row in call_sessions — this POST unconditionally 404'd for every
        // huddle call ended this way. Huddle teardown-when-empty already happens
        // correctly via HuddlesService.leaveCall, triggered separately through
        // onLeave below (Dashboard's handleDisconnectCall → handleLeaveHuddleCall).
        if (wasLastPerson && sessionId && !isHuddle) {
            axios.post(apiUrl`/calls/${sessionId}/end`, {}, {
                headers: { Authorization: `Bearer ${token}` }
            }).catch(e => console.error('Failed to end call', e));
        }
        onLeave(wasLastPerson, deliberate === true);
    };

    handleLeaveRef.current = () => handleLeave(false);

    /** The user pressed Leave (button or hotkey): a DELIBERATE leave. No prompt -
     *  if they started this call and turned on "End call for everyone when I
     *  leave" in the call's settings, the server ends it; otherwise it is an
     *  ordinary leave. The server alone decides which. */
    const handleUserLeave = () => {
        handleLeave(true);
    };

    const toggleMic = () => {
        if (!localParticipant) return;
        holdMicRef.current?.userToggled();   // a push-to-mute in progress no longer restores: the mic is the user's now
        // Server-muted by a moderator: Mute still toggles the user's OWN choice
        // (what happens when the moderator lifts it), never the track - the SFU
        // holds it down and would refuse a publish anyway (utils/serverMuteGate).
        // Read live: the keybind path can hold an older render's closure.
        if (serverMuteGate && metadataServerMuted(localParticipant.metadata)) {
            if (getPttUiState().active) {
                const muting = !getPttUiState().manualMuted;
                setPttUiState({ manualMuted: muting });
                playSound(muting ? 'mute' : 'unmute', soundsPrefs());
                return;
            }
            const nowMuted = serverMuteGate.userToggled();
            playSound(nowMuted ? 'mute' : 'unmute', soundsPrefs());
            return;
        }
        // Push-to-talk: the key decides when the mic is open, so Mute means "ignore the key until I unmute"
        // (shown red), not "open the mic". Unmuting only lifts that; the mic still opens on the key.
        if (getPttUiState().active) {
            const muting = !getPttUiState().manualMuted;
            if (!muting && (!canSpeak || !canPublishMicrophone(localParticipant))) return;
            setPttUiState({ manualMuted: muting });
            if (muting && localParticipant.isMicrophoneEnabled) localParticipant.setMicrophoneEnabled(false).catch(() => {});
            playSound(muting ? 'mute' : 'unmute', soundsPrefs());
            return;
        }
        // P13: SPEAK gate — block UN-mute when the user lacks SPEAK on this
        // channel. Mute is always allowed (you can always go quiet). LiveKit
        // also enforces, but the UI should never even attempt the publish.
        if (!localParticipant.isMicrophoneEnabled && (!canSpeak || !canPublishMicrophone(localParticipant))) return;
        const willEnable = !localParticipant.isMicrophoneEnabled;
        serverMuteGate?.userChose(!willEnable);
        // Unhandled-rejection fix: setMicrophoneEnabled is a promise (device
        // busy/permission revoked can reject it) and the button's on/off state
        // reads straight off localParticipant.isMicrophoneEnabled, so a
        // rejected call left the button looking like the click did nothing —
        // no visible error, no state change, prompting a re-click. Matches
        // the .catch already on setCameraEnabled below.
        localParticipant.setMicrophoneEnabled(willEnable).catch(() => {
            if (willEnable) void warnIfMacMediaBlocked('microphone', toast.push);
        });
        playSound(willEnable ? 'unmute' : 'mute', soundsPrefs());
    };
    const toggleCamera = () => {
        if (!localParticipant) return;
        noteUserCameraAction(); // a mute that follows is the press, not a self-stop (utils/mediaSelfStop.ts)
        const willEnable = !localParticipant.isCameraEnabled;
        // P13: VIDEO gate — block enable when denied; allow disable.
        if (willEnable && !canVideo) { setCameraError(i18n.t('You don\'t have permission to use video here.')); return; }
        if (willEnable) { setIsCameraEnabling(true); setCameraError(null); }
        // Your OWN camera cue plays on the press, not when the camera has
        // finished opening (a first publish can take a second or more). Other
        // people still hear it from the Room events in CallPane's
        // CallAudioEffects, which skip the local camera for exactly this reason.
        playSound(willEnable ? 'camera_on' : 'camera_off', soundsPrefs());
        if (willEnable) {
            // First publish of the call goes through cameraPublish: capture at
            // the camera's best native mode (up to the Camera quality tier),
            // then build the simulcast ladder from what it ACTUALLY delivers.
            // Later toggles are LiveKit's own unmute of that publication.
            startCamera(asCameraParticipant(localParticipant), {
                ...cameraStartOptions(),
                // 1:1 call → one layer (cameraQuality.CameraLayeringPolicy).
                single: initialLayering(remotePeopleCount) === 'single',
            }).catch(err => {
                // Another app holding the camera lands here. Say so: the button
                // otherwise just goes back to off with nothing to explain why.
                console.warn('[Camera] enable failed:', err);
                setIsCameraEnabling(false);
                setCameraError(describeCameraPreviewError(err));
                void warnIfMacMediaBlocked('camera', toast.push);
            });
        } else {
            localParticipant.setCameraEnabled(false).catch(() => {});
        }
        // The local cue was played on the press above; CallAudioEffects plays
        // camera_on/camera_off for everyone ELSE from the Room events and
        // skips the local camera so this user doesn't hear it twice.
    };

    // Hovering the share button warms the picker's default tab (screen names
    // + previews, utils/desktopSourceCache.ts) so the first open paints a full
    // grid. Also called on the click itself, so the list is already on its
    // way while the modal mounts. Skipped while the cached previews are < 10 s
    // old; joins a refresh already running. Not on Linux (that would raise the
    // portal's own dialog on hover).
    const warmScreenSharePicker = React.useCallback(() => {
        const api = window.electronAPI;
        if (!api?.getDesktopSources || api.platform === 'linux' || !canScreenShare) return;
        void prefetchDesktopSources('screen', (types, opts) => api.getDesktopSources(types, opts));
    }, [canScreenShare]);

    const toggleScreenshare = () => {
        if (!localParticipant) return;
        // A start in flight owns the share until it publishes or fails (the
        // button is disabled; this covers the keybind).
        if (shareStartRef.current?.starting) return;
        if (localParticipant.isScreenShareEnabled) {
            noteDeliberateShareChange();
            lastLiveShareRef.current = null; // the person stopped it: nothing to start again
            shareRepublishSignal.cancel(localParticipant);
            stopNativeWindowAudio();
            localParticipant.setScreenShareEnabled(false);
            stopCropPipeline();
            currentShareRef.current = null;
            setCurrentShare(null);
            shareFallbackHoldRef.current = null; // the next share is the person's own choice again
        } else {
            // P13: SCREEN_SHARE gate — don't even open the picker if the user
            // can't ultimately publish.
            if (!canScreenShare) return;
            markPickerRequested();
            // Start the source list NOW, in parallel with the modal's first
            // render — the picker's own identical request joins it in the
            // main process instead of waiting for the modal to mount.
            warmScreenSharePicker();
            setIsScreenSharePickerOpen(true);
        }
    };

    // What the current share's sender params were built from, so they can be
    // re-applied when the cropped size changes (a layout switch, a display
    // mode change) without the original start's locals.
    const shareParamsCtxRef = React.useRef<{ options: ScreenShareOptions; codec: ScreenShareCodec } | null>(null);
    // The size handshake of a hot swap (shareFirstFrame.settleEventDetails),
    // handed to the commit that logs the swap's share_clamp, then cleared.
    const shareSettleExtraRef = React.useRef<Record<string, string | number | boolean> | null>(null);

    /**
     * The ONE way a new resolution / frame rate reaches a LIVE share
     * (utils/shareLiveRetune.ts): the "Adjust quality" chips, the picker opened
     * mid-share for the same source, and the hot swap onto a new source all go
     * through this. `retune` is retuneScreenShareInPlace on the live track
     * (capture constraints + sender encodings, shareEncoderLimits clamp);
     * `commit` keeps the share's bookkeeping in step and logs share_codec +
     * share_clamp, exactly as a fresh publish does.
     */
    // Is the live share encoded by a hardware encoder (H.265, or H.264 on a GPU
    // that has it)? A hardware encoder is not re-opened at a new size in place:
    // see resolutionChangeNeedsFresh (report 45a5e136, renderer crash).
    const liveShareIsHardware = (): boolean => {
        const track = localParticipant?.getTrackPublication(Track.Source.ScreenShare)?.track as
            (LocalVideoTrack & { sender?: RTCRtpSender }) | undefined;
        const codec = asScreenShareCodec(track?.codec) ?? shareParamsCtxRef.current?.codec;
        return codec === 'h265' || (codec === 'h264' && shareHwH264Ref.current);
    };

    // Would the new resolution leave the encoder's frames the same size? (shareLiveRetune.liveFrameUnchanged:
    // then a hardware encoder needs no fresh publish.) Off the portal and off the crop / HDR pipelines only.
    const liveFrameUnchangedFor = (cur: ScreenShareOptions, next: ScreenShareOptions): boolean => {
        if (viaPortalRef.current || cropPipelineRef.current || hdrPipelineRef.current) return false;
        const track = localParticipant?.getTrackPublication(Track.Source.ScreenShare)?.track as
            (LocalVideoTrack & { sender?: RTCRtpSender }) | undefined;
        const codec = asScreenShareCodec(track?.codec) ?? shareParamsCtxRef.current?.codec;
        if (!codec) return false;
        try {
            return liveFrameUnchanged(track?.mediaStreamTrack?.getSettings?.(), captureBoxFor(cur.resolution, codec), captureBoxFor(next.resolution, codec));
        } catch { return false; }
    };

    const liveShareApplier = (): LiveShareApplier => ({
        cropActive: () => !!cropPipelineRef.current || !!hdrPipelineRef.current,
        hardwareEncoder: liveShareIsHardware,
        frameUnchanged: liveFrameUnchangedFor,
        retune: async (resolution, frameRate) => {
            // The capture's constraints are about to change: the sender must be back on the capture itself.
            await stopKeepAliveRef.current();
            const track = localParticipant?.getTrackPublication(Track.Source.ScreenShare)?.track;
            // A 'source' retune is sized by what the share captures, but only a
            // share that was ALREADY 'source' reports its native size; after a
            // switch from a named preset the track still reads that preset's box.
            const captured = currentShareRef.current?.resolution === 'source'
                ? senderCaptureSize((track as { sender?: RTCRtpSender } | undefined)?.sender)
                : undefined;
            // Through the Wayland portal a changed constraint is a new portal session, and a re-open stalls the capture
            // (utils/portalCapturePlan.ts): the capture is the source's size, so a new size and a lower rate are the
            // sender's alone and only a higher rate than it was opened at re-opens it. The retune decides.
            // The one portal change that still re-opens the capture is a HIGHER frame rate than it was opened at:
            // say so while it happens, so the pause reads as "applying" and not as a frozen stream.
            const applying = 'Applying the higher frame rate…';
            try {
                return await retuneScreenShareInPlace(track, resolution, frameRate, {
                    step: shareResStepRef.current, captured, viaPortal: viaPortalRef.current,
                    ...(viaPortalRef.current ? {
                        restoreListed: restoreListedRef.current,
                        asked: portalAskedRef.current,
                        ceiling: await readCaptureCeiling(),
                        onAsked: (a: CaptureAsk) => { portalAskedRef.current = a; },
                        onReopen: () => setScreenShareNotice({ tone: 'info', text: applying }),
                    } : {}),
                });
            } finally {
                setScreenShareNotice(n => (n && n.text === applying ? null : n));
            }
        },
        commit: (next, how) => {
            currentShareRef.current = next;
            setCurrentShare(next);
            // Keep the diagnostics session's target in step with the live
            // share (the stats overlay and the issue reporter measure against it).
            // The capture ask too: what retuneScreenShareInPlace asked for (the portal's own ask there).
            // It used to keep the START's value, so a 30 -> 60 report read "capture asked for 38" (ef7cf43e).
            const captureFps = viaPortalRef.current ? portalAskedRef.current?.fps : captureFrameRateFor(next.frameRate);
            updateScreenShareSession(next.sourceId, { requestedFps: next.frameRate, resolution: next.resolution, ...(captureFps ? { captureFps } : {}) });
            try {
                const track = localParticipant?.getTrackPublication(Track.Source.ScreenShare)?.track as
                    (LocalVideoTrack & { sender?: RTCRtpSender }) | undefined;
                const codec = asScreenShareCodec(track?.codec) ?? shareParamsCtxRef.current?.codec;
                if (codec) shareParamsCtxRef.current = { options: next, codec };
                const high = codec === 'h264' && wantH264HighRef.current;
                const ev = qualityEventDetails({
                    codec,
                    h264High: high,
                    hardware: codec === 'h265' || (codec === 'h264' && shareHwH264Ref.current),
                    lighterCopy: (track?.sender?.getParameters?.().encodings?.length ?? 1) > 1,
                    next,
                    how,
                    capture: track?.mediaStreamTrack?.getSettings?.(),
                    // The portal's capture is not fitted to the chosen size: the sender scales it.
                    ...(viaPortalRef.current && !cropPipelineRef.current && !hdrPipelineRef.current && codec
                        ? { box: captureBoxFor(next.resolution, codec) } : {}),
                    step: shareResStepRef.current,
                    layout: cropPipelineRef.current ? 'slice' : 'whole',
                    ...(shareSettleExtraRef.current ? { extra: shareSettleExtraRef.current } : {}),
                });
                shareSettleExtraRef.current = null;
                logCallEvent('share_codec', ev.codec);
                logCallEvent('share_clamp', ev.clamp);
            } catch { /* diagnostics must never break a retune */ }
        },
    });

    // Open the picker while the current share is still running (change source / quality mid-share).
    // handleScreenShareSelect will call setScreenShareEnabled(true, ...) which replaces the live track.
    const openScreenSharePicker = () => {
        if (shareStartRef.current?.starting) return;
        markPickerRequested();
        warmScreenSharePicker();
        setIsScreenSharePickerOpen(true);
    };

    // Apply new quality settings to the running share without re-picking a source.
    // Read source/audio from currentShareRef (pendingScreenShareRef gets nulled after
    // the getDisplayMedia handshake, so it's not usable for mid-share operations).
    // We must FULLY stop the existing share before re-enabling — setScreenShareEnabled
    // (true) no-ops when already enabled, so it'd silently ignore the new options.
    // Toggle share audio on/off without re-picking a source. Republishes the same
    // sourceId with the opposite audio flag.
    const toggleScreenShareAudio = async () => {
        if (!localParticipant || !currentShareRef.current) return;
        const cur = currentShareRef.current;
        await handleScreenShareSelect({
            sourceId:   cur.sourceId,
            resolution: cur.resolution,
            frameRate:  cur.frameRate,
            audio:      !cur.audio,
            appAudio:   cur.appAudio,
            layout:     cur.layout,
        });
    };

    const adjustScreenShareQuality = async (
        resolution: ScreenShareOptions['resolution'],
        frameRate: ScreenShareOptions['frameRate'],
    ) => {
        if (!localParticipant || !currentShareRef.current) {
            console.warn('[ScreenShare] adjustScreenShareQuality: no active share to adjust');
            return;
        }
        const current = currentShareRef.current;
        // Above 1440p (Source on a 4K screen) 90 is not delivered: a request for it is held to 60 here as well as in the picker.
        frameRate = clampShareFpsFor(frameRate, current.sourceId, resolution);
        // No-op guard: LiveKit will silently skip a re-publish if constraints look
        // identical. Logging lets us confirm chip clicks reach here with new values.
        if (current.resolution === resolution && current.frameRate === frameRate) {
            console.info('[ScreenShare] adjustScreenShareQuality: no change', { resolution, frameRate });
            return;
        }
        console.info('[ScreenShare] adjusting quality', {
            from: { resolution: current.resolution, frameRate: current.frameRate },
            to:   { resolution, frameRate },
        });

        // ── In-place retune: no unpublish, no re-acquire, no renegotiation ──
        // A quality change keeps the SAME capture source, so there is nothing to
        // re-acquire. The old path funnelled into handleScreenShareSelect, which
        // tore the share down (stopNativeWindowAudio → unpublish video →
        // unpublish share-audio → setScreenShareEnabled(false) → 50ms settle) and
        // then re-ran the whole getDisplayMedia + publish handshake — four
        // sequential SFU renegotiations and a fresh OS capture, which is exactly
        // the "share stops and stays stopped for a while" the user reported.
        //
        // Both knobs can be retargeted on the LIVE track instead:
        //   • capture side — applyConstraints() on the MediaStreamTrack retargets
        //     the display capturer's scale/rate with no new handshake.
        //   • encoder side — applyScreenShareSenderParams() is already idempotent
        //     and re-appliable by design (see its doc comment), and is what
        //     actually governs maxFramerate/maxBitrate.
        // Neither touches the RTCRtpSender's track identity, so subscribers keep
        // the same publication and never see a drop.
        //
        // Audio is untouched here by construction, so none of the native-WASAPI
        // teardown ordering that the republish path has to worry about applies.
        // A cropped (single-screen) share has no display-capture track to
        // applyConstraints() on - its quality is the encoder's scale - so it
        // takes the republish path, which rebuilds the pipeline
        // (retuneLiveShare says false for it). The picker opened mid-share for
        // the SAME source goes through this same function (startScreenShareFrom).
        if (await retuneLiveShare(liveShareApplier(), current, resolution, frameRate)) return;

        await handleScreenShareSelect({
            sourceId:   current.sourceId,
            resolution,
            frameRate,
            audio:      current.audio,
            appAudio:   current.appAudio,
            layout:     current.layout,
        });
    };

    /**
     * Swap a live screen share onto a new capture source WITHOUT republishing.
     *
     * Acquire-then-replace: the new capture is obtained while the old one is
     * still publishing, then swapped onto the existing RTCRtpSender with
     * LiveKit's replaceTrack(). No unpublish, no SDP renegotiation, no change of
     * publication SID — subscribers keep decoding the same stream, so the share
     * never visibly drops.
     *
     * Returns true if the swap completed and the caller should stop. Returns
     * false (having changed nothing observable) if the fast path doesn't apply,
     * so the caller can fall back to the original stop-then-republish sequence.
     */
    const tryHotSwapScreenShare = async (
        options: ScreenShareOptions,
        useNativeAudio: boolean,
        nativeMode: 'window' | 'screen',
        tStart: number,
    ): Promise<boolean | { cancelled: unknown }> => {
        if (!localParticipant) return false;
        const ssPub = localParticipant.getTrackPublication(Track.Source.ScreenShare);
        const lkTrack = ssPub?.track as (LocalVideoTrack & { sender?: RTCRtpSender }) | undefined;
        const oldMs = lkTrack?.mediaStreamTrack;
        if (!lkTrack || !oldMs || oldMs.readyState !== 'live') return false;
        if (typeof lkTrack.replaceTrack !== 'function' || !lkTrack.sender) return false;
        // A single-screen (cropped) share on either side of the swap needs its
        // pipeline built or torn down: that is the republish path's job.
        if (cropPipelineRef.current || hdrPipelineRef.current || options.layout?.kind === 'slice') return false;

        // Held to what the live share's codec can encode (shareEncoderLimits.ts):
        // the swapped-in capture goes straight onto the running encoder.
        const dims = captureBoxFor(options.resolution, asScreenShareCodec(lkTrack.codec) ?? 'vp8');
        let newMs: MediaStreamTrack | undefined;
        // Held outside the try so the catch can still reach the underlying
        // request after Promise.race has abandoned it (see the timeout note).
        let mediaPromise: Promise<MediaStream> | undefined;
        // Flips once the new capture is actually on the sender. Past that point
        // the share is LIVE on the new source, so a later failure must not stop
        // the track or report failure — the fallback would tear down a working
        // share to rebuild the same thing.
        let swapped = false;
        let settledSwap: SettledCapture | undefined;
        // Through the Wayland portal this capture may be waiting on a person
        // (sharePlatformSupport.ts): the handshake gets a person's time, and a
        // closed dialog ends the change instead of falling through to a teardown.
        const viaPortal = await captureViaPortal();
        viaPortalRef.current = viaPortal;
        const handshakeMs = captureHandshakeMs(viaPortal);
        // Through the portal this capture is opened at the quality picked (sharePlatformSupport.portalCaptureRequest).
        const portalCap = viaPortal
            ? portalCaptureRequest(options, await readCaptureCeiling(), asScreenShareCodec(lkTrack.codec) ?? 'vp8') : null;
        const capBox = portalCap ? portalCap.box : dims;
        if (portalCap) portalAskedRef.current = { fps: portalCap.frameRate, width: capBox.width, height: capBox.height };
        try {
            // Drive Electron's setDisplayMediaRequestHandler exactly the way
            // LiveKit does internally: park the choice on the pending ref, then
            // request. onShowScreensharePicker reads it and resolves the source.
            // audio:false unconditionally — this path is only entered when audio
            // is either off or handled out-of-band by the native addon.
            await mintShareGrant(options);
            pendingScreenShareRef.current = pendingShare(options, false);
            mediaPromise = navigator.mediaDevices.getDisplayMedia({
                video: {
                    width:     { max: capBox.width },
                    height:    { max: capBox.height },
                    // The paced capture rate (captureFrameRateFor), like a fresh
                    // publish and the in-place retune; the encoder stays at the target.
                    frameRate: { max: portalCap ? portalCap.frameRate : captureFrameRateFor(options.frameRate) },
                },
                audio: false,
            });
            const stream = await Promise.race([
                mediaPromise,
                // The handshake needs main-process cooperation; if the handler
                // never fires we must not hang the UI holding a live share.
                // Losing the race does NOT cancel the request, so the catch
                // stops whatever it eventually yields — otherwise a late
                // resolve leaves an unowned capture running, which keeps the
                // OS "you are sharing" indicator lit with nothing behind it.
                new Promise<never>((_, rej) =>
                    setTimeout(() => rej(new Error('getDisplayMedia handshake timed out')), handshakeMs)),
            ]);
            newMs = stream.getVideoTracks()[0];
            if (!newMs) throw new Error('getDisplayMedia returned no video track');
            // Set at CAPTURE time, not after the swap: WebRTC reads contentHint
            // when it configures the encoder, so applying it later leaves the
            // opening seconds on the still-image profile.
            newMs.contentHint = 'motion';
            // A fresh capture reports the constraint BOX as its size until its
            // first frame arrives, and replaceTrack() recomputes the sender's
            // encodings from whatever getSettings() says (LiveKit
            // refreshSenderEncodings): wait for the real frame size and make the
            // track say it for the swap (shareFirstFrame.ts). Bounded; a timeout
            // changes nothing.
            // (Through the portal the first frame is the user's answer to the desktop's chooser - see
            // PORTAL_FIRST_FRAME_WAIT; none = the dialog was closed, and the running share stays as it is.)
            settledSwap = await settleCaptureSize(newMs, capBox, portalCap ? PORTAL_FIRST_FRAME_WAIT : {});
            if (portalCap && !settledSwap.first) throw portalChooserClosedError();
            shareSettleExtraRef.current = settleEventDetails(settledSwap);
            const tAcquired = performance.now();

            // replaceTrack() awaits onSenderTrackSwapped() internally (verified
            // against livekit-client 2.18.8), so once this resolves LiveKit has
            // already recomputed the sender encodings — which is why the
            // override below has to come after it, not before.
            await lkTrack.replaceTrack(newMs, { userProvidedTrack: true });
            const tSwapped = performance.now();
            swapped = true;

            // replaceTrack() only detaches and unhooks the old track — it does
            // NOT stop it. Left running it keeps the OS "you are sharing"
            // indicator lit and keeps burning capture CPU on a source nobody
            // receives any more.
            try { oldMs.stop(); } catch { /* already gone */ }

            // Re-assert our encoder overrides: LocalVideoTrack.onSenderTrackSwapped
            // recomputes sender encodings as part of replaceTrack, which would
            // otherwise revert maxFramerate/maxBitrate to LiveKit's defaults.
            // The chosen quality goes on through the SAME retune "Adjust
            // quality" uses (capture constraints + sender encodings + the
            // encoder-size clamp), and the share's options are recorded and
            // share_codec / share_clamp logged here - not only after the
            // audio tail, which may fail (see the catch below).
            const recorded: ScreenShareOptions = {
                sourceId:   options.sourceId,
                resolution: options.resolution,
                frameRate:  options.frameRate,
                audio:      options.audio,
                appAudio:   options.appAudio,
                layout:     options.layout,
            };
            const retuned = await applyQualityAfterSwap(liveShareApplier(), recorded);
            if (!retuned) {
                try {
                    await applyScreenShareSenderParams(
                        lkTrack.sender, options.frameRate,
                        computeSSBitrate(options.resolution, options.frameRate, asScreenShareCodec(lkTrack.codec), senderCaptureSize(lkTrack.sender, settledSwap.first ?? undefined)),
                        {
                            codec: asScreenShareCodec(lkTrack.codec), step: shareResStepRef.current,
                            ...(settledSwap.first ? { sourceSize: settledSwap.first } : {}),
                            ...(viaPortal ? { box: dims } : {}),
                        },
                    );
                } catch (err) {
                    console.warn('[ScreenShare] hot-swap: setParameters override failed:', err);
                }
            }
            settledSwap.release();

            // Audio last — it is a separate publication, so it can catch up
            // without ever holding up the video swap. The old capture was bound
            // to the previous source's process, so it always has to be restarted.
            await stopNativeWindowAudio('swap');
            if (!useNativeAudio) logShareAudio({ step: 'skipped', mode: nativeMode, why: options.audio ? 'no_native' : 'off' });
            if (useNativeAudio) {
                try {
                    await startNativeWindowAudio(nativeMode, options.audioWindowId ?? options.sourceId, options.appAudio?.handle);
                } catch (err) {
                    console.error('[ScreenShare] hot-swap: startNativeWindowAudio threw:', err);
                    logShareAudio({ step: 'failed', reason: 'error' });
                    setScreenShareNotice({
                        tone: 'warn',
                        text: i18n.t('Screen share is active but audio capture failed. Video is still being shared.'),
                    });
                }
            }

            console.info(
                `[ScreenShare] hot-swapped source in ${(performance.now() - tStart).toFixed(0)}ms ` +
                `(acquire ${(tAcquired - tStart).toFixed(0)}ms, ` +
                `replaceTrack ${(tSwapped - tAcquired).toFixed(0)}ms, ` +
                `audio ${(performance.now() - tSwapped).toFixed(0)}ms) — no republish`
            );
            return true;
        } catch (err) {
            if (swapped) {
                // Past the point of no return: video IS live on the new source
                // and only the tail (audio restart / bookkeeping) failed.
                // Falling back would stop a working share to republish the same
                // source, so report success and let the state effects settle.
                console.warn('[ScreenShare] hot-swap completed but its tail failed:', err);
                return true;
            }
            console.warn('[ScreenShare] hot-swap failed, falling back to republish:', err);
            // Don't leak a capture we acquired but never swapped in — including
            // one from a getDisplayMedia that resolves AFTER we stopped waiting.
            try { newMs?.stop(); } catch { /* nothing to clean up */ }
            void mediaPromise
                ?.then(s => s.getTracks().forEach(t => { try { t.stop(); } catch { /* gone */ } }))
                .catch(() => { /* the request itself failed; nothing to release */ });
            pendingScreenShareRef.current = null;
            // The user closed the desktop's chooser: that is the answer. Falling back
            // would take the running share down and open the chooser again.
            if (cancelStopsSwap(viaPortal, err)) return { cancelled: err };
            return false;
        } finally {
            settledSwap?.release();
            shareSettleExtraRef.current = null;
        }
    };

    /** The fallback hold applies to this share now: the APP moved it off its hardware encoder and it runs on a software codec (shareQualityPlan.ts). */
    const shareHoldActive = (sourceId: string, codec: ScreenShareCodec): boolean => {
        const hold = shareFallbackHoldRef.current;
        return !!hold && hold.sourceId === sourceId && !isHardwareShareCodec(codec, {
            h264Hardware: shareHwH264Ref.current,
            vp9Hardware: shareBaseCodecRef.current === 'vp9' && shareBaseHwRef.current,
        });
    };
    /**
     * Record that the app is taking this share's hardware encoder away. Returns the pixel-rate budget for the
     * new sender when the codec it lands on is a software one (a hardware landing needs no hold).
     */
    const noteShareFallback = (sourceId: string, cause: ShareFallbackCause, from: string, to: ScreenShareCodec): number | undefined => {
        shareFallbackHoldRef.current = { sourceId, cause, from };
        return shareHoldActive(sourceId, to) ? softwareHoldBudget() : undefined;
    };
    /** Say what a fallback did once applied: share_quality (codec, hardware, why, sizes) + the sharer's notice for a software hold. */
    const announceShareFallback = (sourceId: string, to: ScreenShareCodec, fps: number, capture?: { width: number; height: number }) => {
        const hold = shareFallbackHoldRef.current;
        if (!hold || hold.sourceId !== sourceId) return;
        const software = shareHoldActive(sourceId, to);
        const plan = software ? planSoftwareHold(capture?.width, capture?.height, fps, softwareHoldBudget()) : null;
        logShareQuality(shareQualityEvent({ cause: hold.cause, from: hold.from, to, hardware: !software, fps, capture, plan }));
        if (software && plan) {
            console.warn(`[ScreenShare] ${hold.from} -> ${to} in SOFTWARE (${hold.cause}): holding ${fps} fps at ${plan.width}x${plan.height} (scale ${plan.scale}, fits=${plan.fits})`);
            setScreenShareNotice({ tone: 'warn', text: softwareHoldNotice({ cause: hold.cause, from: hold.from, fps, plan }) });
        } else {
            shareFallbackHoldRef.current = null; // landed on a hardware encoder: nothing to hold
        }
    };

    /** Options for applyScreenShareSenderParams: the fallback step, and - for a cropped share, whose generated track reports no size - the size and box to scale to. */
    const shareSenderParamOpts = (codec: ScreenShareCodec, options: ScreenShareOptions): {
        codec: ScreenShareCodec; step: number; sourceSize?: { width: number; height: number }; box?: { width: number; height: number };
        pixelRateBudget?: number;
    } => {
        const out = cropOutSizeRef.current;
        return {
            codec,
            step: shareResStepRef.current,
            // Frame rate first on a software codec the app fell back to (never for a share that chose it).
            ...(shareHoldActive(options.sourceId, codec) ? { pixelRateBudget: softwareHoldBudget() } : {}),
            ...((cropPipelineRef.current || hdrPipelineRef.current) && out
                ? { sourceSize: out, box: captureBoxFor(options.resolution, codec) }
                // Through the portal a capture left as it was (a change that fits inside it) is scaled to the chosen size by the sender.
                : viaPortalRef.current ? { box: captureBoxFor(options.resolution, codec) } : {}),
        };
    };
    const reapplyShareSenderParams = async () => {
        const ctx = shareParamsCtxRef.current;
        const track = localParticipant?.getTrackPublication(Track.Source.ScreenShare)?.track as { sender?: RTCRtpSender; codec?: string } | undefined;
        if (!ctx || !track?.sender) return;
        const codec = asScreenShareCodec(track.codec) ?? ctx.codec;
        try {
            const paramOpts = shareSenderParamOpts(codec, ctx.options);
            await applyScreenShareSenderParams(
                track.sender, ctx.options.frameRate,
                computeSSBitrate(ctx.options.resolution, ctx.options.frameRate, codec, senderCaptureSize(track.sender, paramOpts.sourceSize)),
                paramOpts,
            );
        } catch (err) {
            console.warn('[ScreenShare] re-applying sender params failed:', err);
        }
    };

    /**
     * "Were frames encoded?" said no: ask the sender whether the capture ever
     * handed it a frame (shareHealth.diagnoseNoFrames). Never throws; an
     * unreadable sender is 'unknown' (= the old behaviour: blame the encoder).
     */
    const diagnoseShareNoFrames = async (getStats: () => Promise<unknown>): Promise<NoFramesDiagnosis> => {
        let report: ShareStatsLike | null = null;
        try { report = (await getStats()) as ShareStatsLike; } catch { report = null; }
        let crop: { framesIn: number; framesOut: number } | null = null;
        try { crop = cropPipelineRef.current?.stats() ?? null; } catch { crop = null; }
        return diagnoseNoFrames(report, crop);
    };

    /**
     * The CAPTURE produced nothing (not the encoder): no codec or size change
     * can help, so none is made and nothing is marked failed. A single screen
     * of an ultra-wide display falls back once to the whole display (the path
     * the owner's machine demonstrably shares with a game running); anything
     * else stays published - capture may resume - and the user is told what
     * usually blocks it.
     */
    const handleCaptureStall = (options: ScreenShareOptions, codec: ScreenShareCodec, d: NoFramesDiagnosis, check: string) => {
        const cur = currentShareRef.current;
        if (!cur || cur.sourceId !== options.sourceId) return; // the share changed meanwhile
        const slice = cur.layout?.kind === 'slice' || !!cropPipelineRef.current;
        const action = decideCaptureStallAction({ slice, triedWhole: captureStallWholeRef.current === cur.sourceId });
        let crop: ReturnType<CropPipeline['diag']> | null = null;
        try { crop = cropPipelineRef.current?.diag() ?? null; } catch { crop = null; }
        logCallEvent('share_capture_stall', {
            phase: 'start', check, codec, layout: slice ? 'slice' : 'whole',
            src_frames: d.srcFrames ?? NaN, crop_in: d.cropIn ?? NaN, crop_out: d.cropOut ?? NaN,
            mode: crop?.mode ?? '', why: crop?.fallback ?? '', wk_err: crop?.workerError ?? false,
            action: action.kind,
        });
        setScreenShareNotice({ tone: 'warn', text: captureStallNotice(action) });
        if (action.kind !== 'whole') return;
        captureStallWholeRef.current = cur.sourceId;
        republishShareRef.current?.({ ...cur, layout: undefined }, { fresh: true });
    };

    /** The encoder produced nothing: republish smaller (once per step), or say plainly that nothing is left to try. */
    const handleEncoderStall = (options: ScreenShareOptions, codec: ScreenShareCodec, info: EncoderStall) => {
        const cur = currentShareRef.current;
        if (!cur || cur.sourceId !== options.sourceId) return; // the share changed meanwhile
        const step = shareResStepRef.current;
        const action = decideStallAction(step);
        // Linux VA-API: a hardware encoder that produced nothing counts toward the failure ledger (linuxHwEncode.ts).
        void noteLinuxHwEncodeFailure('stall', { codec, encoder: info.encoder });
        logCallEvent('share_start_check', {
            codec, verdict: 'stalled', ms: info.waitedMs,
            res: info.width && info.height ? `${info.width}x${info.height}` : '',
        });
        logCallEvent('share_fallback', {
            from: `res_${step}`, to: action.kind === 'resolution' ? `res_${action.step}` : 'none', reason: 'no-frames',
        });
        const copy = stallToastCopy(action);
        toast.push({ kind: copy.kind, message: copy.message, durationMs: 12_000 });
        if (action.kind !== 'resolution') return;
        shareResStepRef.current = action.step;
        republishShareRef.current?.({ ...cur }, { fresh: true });
    };
    const armEncoderWatchdog = (options: ScreenShareOptions, codec: ScreenShareCodec, sender: RTCRtpSender) => {
        shareWatchdogRef.current?.dispose();
        const wd = new ShareEncoderWatchdog({
            getStats: () => sender.getStats(),
            onHealthy: () => logCallEvent('share_start_check', { codec, verdict: 'ok' }),
            onStall: info => {
                void diagnoseShareNoFrames(() => sender.getStats()).then(d => {
                    if (d.cause === 'capture') handleCaptureStall(options, codec, d, 'watchdog');
                    else handleEncoderStall(options, codec, info);
                });
            },
        });
        shareWatchdogRef.current = wd;
        void wd.start();
    };

    /**
     * Point a running ultra-wide share at another screen (or back to the whole
     * display) without re-picking anything. Between screens it only re-points
     * the crop rectangle, which the worker re-reads for every frame - no
     * republish, no renegotiation. To the WHOLE display the encoder is told to
     * scale first, because uncropped frames are 7680 px wide and must never
     * reach it at that size.
     */
    const switchShareLayout = async (layout: ShareLayout) => {
        const lp = localParticipant;
        const cur = currentShareRef.current;
        if (!lp || !cur) return;
        const same = (cur.layout?.kind ?? 'whole') === layout.kind
            && (layout.kind !== 'slice' || (cur.layout?.kind === 'slice' && cur.layout.count === layout.count && cur.layout.index === layout.index));
        if (same) return;
        const pipe = cropPipelineRef.current;
        if (!pipe) {
            // Started as the whole display: a screen needs a pipeline, i.e. a republish of the same source.
            if (layout.kind === 'slice') await handleScreenShareSelect({ ...cur, layout });
            return;
        }
        const recorded: ScreenShareOptions = { ...cur, layout: layout.kind === 'slice' ? layout : undefined };
        if (layout.kind === 'whole') {
            const full = cropSourceSizeRef.current;
            if (full) cropOutSizeRef.current = full;
            await reapplyShareSenderParams();
            pipe.setLayout(layout);
        } else {
            pipe.setLayout(layout);
            const full = cropSourceSizeRef.current;
            if (full) {
                const r = sliceRect(full.width, full.height, layout.count, layout.index);
                cropOutSizeRef.current = { width: r.width, height: r.height };
                await reapplyShareSenderParams();
            }
        }
        currentShareRef.current = recorded;
        setCurrentShare(recorded);
        logCallEvent('share_clamp', {
            codec: shareParamsCtxRef.current?.codec ?? 'none', layout: layout.kind, step: shareResStepRef.current,
            over: false,
        });
    };

    const handleScreenShareSelect = async (requested: ScreenShareOptions | null, startOpts?: ShareStartOpts) => {
        // A brand-new share (nothing live, not an internal restart) starts with a clean "which screen?" answer; a restart of the live one keeps it.
        if (!startOpts?.fresh && !currentShareRef.current) forgetScreenAnswer();
        // Every start and restart comes through here: nothing asks a window for more than it can deliver.
        // Linux on the Chromium path also stops at 60 (linuxShareDefaults.ts): the target is not set above what that capture delivers.
        const chromiumFpsCap = requested ? chromiumPathFpsCap({ platform: window.electronAPI?.platform, nativeLikely: await nativeShareLikely() }) : null;
        const options = requested && { ...requested, frameRate: capFrameRate(clampShareFpsFor(requested.frameRate, requested.sourceId, requested.resolution), chromiumFpsCap) };
        // Linux shares audio only through the native PipeWire addon (shareAudioUnavailableReason):
        // asking Chromium for loopback there either echoes the call back into the share or never
        // answers at all. Without PipeWire, say so once, and share the video. The mount-time probe
        // can read false transiently, so a "no" is asked again here before it is believed.
        let linuxNativeAudio = nativeAudioSupported;
        if (options?.audio && !linuxNativeAudio && window.electronAPI?.platform === 'linux' && window.electronAPI.isAudioCaptureSupported) {
            try { linuxNativeAudio = await window.electronAPI.isAudioCaptureSupported(); } catch { linuxNativeAudio = false; }
            if (linuxNativeAudio) setNativeAudioSupported(true);
        }
        const noAudioWhy = options?.audio ? shareAudioUnavailableReason(window.electronAPI?.platform, linuxNativeAudio) : null;
        if (options && noAudioWhy) {
            options.audio = false;
            logShareAudio({ step: 'skipped', why: 'no_native' });
            setScreenShareNotice({ tone: 'info', text: i18n.t('{noAudioWhy} Sharing without audio.', { noAudioWhy }) });
        }
        setIsScreenSharePickerOpen(false);
        if (!options || !localParticipant) {
            stopCapture(startOpts?.carried); // a capture carried across a move that nothing will publish
            window.electronAPI?.resolveDesktopSource(null);
            return;
        }
        const tracker = shareStartRef.current!;
        const attempt = tracker.begin();
        if (attempt === null) {
            stopCapture(startOpts?.carried);
            console.info('[ScreenShare] a share is already starting — ignoring this selection');
            return;
        }
        let outcome: ShareStartOutcome = 'failed';
        const republishRun: RepublishRun = { seq: null };
        try {
            outcome = await startScreenShareFrom(options, () => tracker.settle(attempt, 'published', true), startOpts, republishRun);
        } catch (err) {
            console.warn('[ScreenShare] start threw:', err);
        } finally {
            // No-op once published; otherwise releases the button. A failed
            // change-source can leave the previous share running.
            const leftover = reuseCloneRef.current;
            reuseCloneRef.current = null;
            if (leftover) { try { leftover.stop(); } catch { /* already stopped */ } }
            tracker.settle(attempt, outcome, !!localParticipant.isScreenShareEnabled);
            // Every way out of a republish takes the flag back. If nothing was
            // published, this is what tells viewers to stop holding, at once.
            shareRepublishSignal.end(localParticipant, republishRun.seq, outcome);
        }
    };

    /**
     * Linux hardware screen share (utils/nativeSharePipeline.ts). Null = share the normal way, and that is the answer for EVERYTHING that
     * is not a clean yes: switched off by the user (costs nothing, no IPC), not Linux/Wayland-portal, no helper, no usable GPU encoder, hardware too
     * slow at this size, or anything failing while starting. It never throws and never leaves a half-started helper behind.
     */
    const tryStartNativeShare = async (
        box: { width: number; height: number }, fps: number, bitrateBps: number, viaPortal: boolean, resolution: ScreenShareOptions['resolution'],
        grantSourceId: string, internalRestart: boolean,
    ): Promise<NativeSharePipeline | null> => {
        const grantToken = grantTokenFor(shareGrantRef.current, grantSourceId);
        const nativeGrant = grantToken ? { sourceId: grantSourceId, token: grantToken } : null;
        const api = window.nativeShare;
        const platform = window.electronAPI?.platform;
        // Cipherline Next on Windows: the share encoded in the host on the GPU (apps/desktop-host/src/share_encode.rs), opt-in
        // (Settings -> Advanced). Our own picker chose the source, so there is no portal; the grant names it.
        const nextWin = platform === 'windows' && window.electronAPI?.isRustHost === true;
        if (!api || nativeFailedRef.current) return null;
        nativeLadderNoticeRef.current = null;
        if (nativeShareHeldOff()) { logCallEvent('native_share_fallback', { reason: 'standin_hold', phase: 'start' }); return null; }   // a stand-in starved moments ago: share the normal way
        if (!nextWin && (platform !== 'linux' || !viaPortal)) return null;
        if (nextWin) await primeNextNativeShareDefault(api);   // an untouched setting follows the host's answer (direct NVENC opens here)
        // Next: "Auto, up to 30 Mbps" for a source-resolution share at a high frame rate (utils/nativeShareAutoBitrate.ts); Linux keeps its 30 Mbps cap.
        const bitrate = nativeShareBitrate(bitrateBps, resolution, fps, { auto: nextWin, uplinkHintKbps: readUplinkHintKbps(key => secureLocalStore.getItem(key), Date.now()) });
        const flagOn = nextWin ? getNextNativeShareEnabled() : (getNativeShareEnabled() || api.envFlag === true);
        if (!flagOn) return null;
        if (nextWin && !nativeGrant) return null;   // never without the consent grant for THIS source
        const why = (reason: string, extra: Record<string, unknown> = {}) => logCallEvent('native_share_select', { path: 'chromium', reason, ...extra });
        try {
            if (nextWin && grantSourceId.startsWith('screen:')) {
                // An HDR screen goes through the tone-mapped HDR capture (tryStartHdrShare); the native encoder takes 8-bit SDR only.
                try {
                    const hdr = parseHdrProbe(await window.electronAPI?.hdrShare?.probe(grantSourceId));
                    if (hdr.use) { why('hdr screen'); return null; }
                } catch { /* no HDR answer: an SDR screen */ }
            }
            if (!(await api.available()).helper) { why('no helper'); return null; }
            const probe = await api.probe({ width: box.width, height: box.height, fps });
            const decision = decideShareBackend({ flagOn, platform: nextWin ? 'windows' : 'linux', rustHost: nextWin, probe, wantFps: fps });
            if (decision.path !== 'native' || !decision.backend) { why(decision.reason, { sustained: probe.sustainedFps ?? 0 }); return null; }
            const worker = e2eeWorkerOf(room as unknown as Parameters<typeof e2eeWorkerOf>[0]) as unknown as Worker | null;
            if (!worker) { why('no e2ee worker'); return null; }   // never publish native frames without the call's cryptor in front of them
            if (nextWin) nativeGrantSpentRef.current = true;
            const started = await startNativeSharePipeline({
                api, worker,
                params: {
                    backend: decision.backend, maxWidth: box.width, maxHeight: box.height, fps: decision.fps ?? fps, bitrateBps: bitrate.ceilingBps,
                    // The encoder opens at the rate the connection's start-bitrate hint also uses (one number for both), so the share does not
                    // start at its ceiling and step DOWN to the controller's start a second later (clear, worse, recover).
                    ...(bitrate.startBps !== null ? { startBps: bitrate.startBps } : (() => { const k = shareStartKbps(bitrate.ceilingBps, null, readUplinkHintKbps(key => secureLocalStore.getItem(key), Date.now())); return k !== null ? { startBps: k * 1000 } : {}; })()),
                    source: 'any',
                    // Consent for the share's audio: main binds this grant to the native session it starts (no getDisplayMedia handshake spends it).
                    grant: nativeGrant,
                    // A NEW share (and a change of source) always shows the portal chooser: a remembered grant would silently pick the last
                    // screen again (owner, 2026-11-11). The remembered grant is only for the app's own restart of the SAME live share.
                    restoreToken: nativeRestoreTokenFor(internalRestart, getNativeShareRestoreToken()),
                },
                onRestoreToken: setNativeShareRestoreToken,
                // The host's encoder ladder moved (share_ladder.rs): tell the sender plainly why, instead of a silent switch.
                onLadderNotice: (n) => { nativeLadderNoticeRef.current = n; setScreenShareNotice({ tone: 'info', text: ladderNoticeText(n) }); },
                // The lighter copy, same rule as the Chromium share (the encoder here is always hardware): setting on and a size that gets one.
                lowerLayer: getShareLowLayerEnabled() && shareHasLowerLayer(resolution, 'h264'),
                intraRefresh: false,   // flip only after the tester bundle proves NVENC intra-refresh decodes (docs/plans/native-share-encoder.md)
            });
            if (!started.ok) {
                forgetNextNativeShareAnswer();
                nativeFailedRef.current = startFailureLatchesNative(started.reason);   // a closed / timed-out chooser is not a hardware problem
                logCallEvent('native_share_fallback', { reason: started.reason, detail: (started.detail ?? '').slice(0, 120), phase: 'start', latched: nativeFailedRef.current });
                return null;
            }
            logCallEvent('native_share_select', {
                path: 'native', backend: decision.backend, reason: decision.reason, fps: decision.fps ?? fps, sustained: probe.sustainedFps ?? 0,
                gpu: (probe.nvencInfo ?? probe.vaapiInfo ?? probe.mfInfo)?.gpu ?? '', driver: (probe.nvencInfo ?? probe.vaapiInfo)?.driver ?? '', api: probe.nvencInfo?.nvencApi ?? probe.mfInfo?.mft ?? '',
                w: started.pipeline.info.width, h: started.pipeline.info.height, src_w: started.pipeline.info.srcWidth, src_h: started.pipeline.info.srcHeight,
                cap_kbps: Math.round(bitrate.ceilingBps / 1000), start_kbps: Math.round((bitrate.startBps ?? 0) / 1000), auto_rate: bitrate.auto,
                // Proof of which encoder ran (the vendor name alone cannot tell direct NVENC from the Media Foundation fallback).
                ...(() => { const b = started.pipeline.liveStats(); return { ...(b.nv !== undefined ? { nv: b.nv } : {}), ...(b.backend ? { backend: b.backend } : {}), ...(b.nvReason ? { nv_reason: b.nvReason } : {}) }; })(),
            });
            return started.pipeline;
        } catch (err) {
            nativeFailedRef.current = true;
            logCallEvent('native_share_fallback', { reason: 'threw', detail: String((err as Error)?.message ?? err).slice(0, 120), phase: 'start' });
            return null;
        }
    };

    /**
     * Publish a started native pipeline as the screen share (see tryStartNativeShare). The pipeline is held in hdrPipelineRef too, so every
     * "own generated track" guard (no Chromium-side retune, own size source, no capture reuse) applies to it unchanged. Anything that ends
     * the native capture after this point (helper crash, the compositor stopped the source, an encoder error, the injection watchdog) ends
     * the share and restarts it the normal way: a share is never left frozen or dead. A failing publish does the same.
     */
    const publishNativeShare = async (
        pipe: NativeSharePipeline, options: ScreenShareOptions,
    ): Promise<{ srcSize: { width: number; height: number }; outSize: { width: number; height: number } }> => {
        nativePipeRef.current = pipe;
        // The stand-in track carries no picture, only the clock the real access units ride on, so it must be an encoder that never stalls:
        // Chromium's OpenH264 (Constrained Baseline, the default transceiver preference). The High preference the Chromium share set for
        // this share put the 480x270 layer on the GPU's D3D12 encoder, which on the owner's 2080 Ti emitted 1-3 frames/s for ~60 % of a
        // hardware-ON share (report 12-13, 0.2.5-99) while the OpenH264 layer beside it never missed one. The real picture is the native
        // encoder's (already Constrained Baseline), so Constrained Baseline is also the honest SDP. If even that starves, the watchdog
        // below ends the native share and shares the normal way (NEVER the High/D3D12 stand-in: it crashed the GPU process, 12-15).
        wantH264HighRef.current = nativeStandInPrefersHigh();
        setNativeShareLive(() => { const st = pipe.liveStats(); return { encoder: st.encoder, width: st.width, height: st.height, fps: st.fps, kbps: st.kbps, encMsP95: st.encMsP95 }; });
        hdrPipelineRef.current = pipe;
        pendingScreenShareRef.current = null; // no getDisplayMedia handshake follows
        const srcSize = { width: pipe.info.srcWidth, height: pipe.info.srcHeight };
        const outSize = { width: pipe.info.width, height: pipe.info.height };
        cropSourceSizeRef.current = srcSize;
        cropOutSizeRef.current = outSize;
        setShareDisplayAspect(aspectOf(srcSize.width, srcSize.height));
        logCallEvent('share_codec', {
            codec: 'h264', profile: 'cb', hardware: true, reason: `native-${pipe.encoder}`, res: options.resolution, fps: options.frameRate,
            lighter_copy: pipe.lowerLayer, backend: `native-${pipe.encoder}`, ceiling: 0,
        });
        pipe.onSourceEnded((reason) => {
            // A pipeline that is no longer the share's (a newer share replaced it, the call ended) must not end or restart the
            // CURRENT share: it only stops itself. (Seen on Windows Next: a leftover pipeline's watchdog fired 1.5 s into the next
            // share and switched that one to the normal path.)
            if (nativePipeRef.current !== pipe) { try { pipe.stop(); } catch { /* already stopped */ } return; }
            console.info(`[ScreenShare] the native capture ended (${reason}) - restarting the share the normal way`);
            logCallEvent('native_share_fallback', { reason: reason.slice(0, 80), phase: 'live' });
            const ownEnd = nativeEndIsOwn(reason);   // the source going away on its own is the user's stop (window closed), not a failure
            nativeFailedRef.current = !ownEnd;
            if (!ownEnd) forgetNextNativeShareAnswer();
            stopCropPipeline();
            setScreenShareNotice({ tone: 'info', text: ownEnd ? i18n.t('The shared screen went away, so the share ended.') : ladderNoticeText(nativeLadderNoticeRef.current) });
            void (async () => {
                try { await localParticipant?.setScreenShareEnabled(false); } catch { /* already unpublished */ }
                if (!ownEnd) { try { await handleScreenShareSelect(options, { fresh: true }); } catch { /* the user can start it again */ } }
            })();
        });
        // The stand-in stopped producing frames while the native encoder kept going (nativeSharePipeline.onStandInStarved). Owner 12-15: the
        // share said "sharing" on the sharer's side while the SFU never received one RTP packet ("publish time out" in the LiveKit log). So this
        // is fail-LOUD: the native share ends, the user is told, and the share restarts the normal (Chromium) way, which starts at any uplink
        // estimate. Native shares are held off for a while after (nativeShareHeldOff) so a new start is not made into the same low estimate.
        pipe.onStandInStarved((d) => {
            if (nativePipeRef.current !== pipe) return;
            recoverNativeShareStarved();
            logCallEvent('native_standin_starved', { pulls: d.pulls, aus: d.aus, secs: d.secs, action: 'fallback', to: 'chromium' });
            logCallEvent('native_share_fallback', { reason: 'standin_starved', phase: 'live' });
            stopCropPipeline();
            setScreenShareNotice({ tone: 'info', text: i18n.t('Hardware screen share stopped, so Cipherline switched to the normal screen share.') });
            void (async () => {
                try { await localParticipant?.setScreenShareEnabled(false); } catch { /* already unpublished */ }
                try { await handleScreenShareSelect(options, { fresh: true }); } catch { /* the user can start it again */ }
            })();
        });
        pipe.track.contentHint = 'motion';
        try {
            await localParticipant!.publishTrack(new LocalVideoTrack(pipe.track, undefined, true), { source: Track.Source.ScreenShare, ...pipe.publishOptions });
            const pcOf = (room?.engine as unknown as { pcManager?: { publisher?: { pc?: RTCPeerConnection } } } | undefined)?.pcManager?.publisher?.pc ?? null;
            await pipe.afterPublish(pcOf);
        } catch (err) {
            // The publish itself failed: stop the native capture, never try it again this session, and start the share the normal way
            // as soon as this attempt has settled (the error below only ends THIS attempt).
            nativeFailedRef.current = true;
            logCallEvent('native_share_fallback', { reason: 'publish_failed', detail: String((err as Error)?.message ?? err).slice(0, 120), phase: 'publish' });
            stopCropPipeline();
            setTimeout(() => { void handleScreenShareSelect(options, { fresh: true }); }, 300);
            throw err;
        }
        return { srcSize, outSize };
    };

    /** A capture or publish error → the share notice (or nothing, for a cancel). */
    /**
     * A whole-screen share of a display in HDR mode (Windows): Chromium's
     * capturers would hand it over clipped at 80 nits ("everything blown
     * out"), so capture it ourselves, tone-mapped (utils/hdrSharePipeline.ts,
     * electron/hdr-share.ts). Null = share the normal way; `spent` = this
     * attempt reached main's consent check, so the grant's video half is used
     * up and the normal path needs a fresh one. Logs `share_hdr` either way
     * (the display's HDR state and which path the share took).
     */
    const tryStartHdrShare = async (
        options: ScreenShareOptions, box: { width: number; height: number }, fps: number,
    ): Promise<{ pipe: HdrSharePipeline | null; spent: boolean }> => {
        const api = window.electronAPI?.hdrShare;
        if (!api) return { pipe: null, spent: false };
        let probe;
        try { probe = parseHdrProbe(await api.probe(options.sourceId)); } catch { return { pipe: null, spent: false }; }
        const base = {
            hdr: probe.hdr ?? 'unknown',
            reason: probe.reason,
            white: probe.display?.sdrWhiteNits ?? 0,
            peak: probe.display?.maxLuminance ?? 0,
            bits: probe.display?.bitsPerColor ?? 0,
        };
        if (!probe.use || !probe.display) {
            logCallEvent('share_hdr', { ...base, path: 'chromium' });
            return { pipe: null, spent: false };
        }
        const size = fitOutputSize(probe.display, box);
        const t0 = performance.now();
        const r = await startHdrSharePipeline(
            options.sourceId, grantTokenFor(shareGrantRef.current, options.sourceId), { ...size, maxFps: fps }, { api },
        );
        if (!r.ok) {
            console.warn(`[ScreenShare] HDR capture unavailable (${r.reason}) - sharing the normal way`);
            logCallEvent('share_hdr', { ...base, path: 'fallback', why: r.reason });
            return { pipe: null, spent: true };
        }
        const i = r.pipeline.info;
        console.info(`[ScreenShare] HDR screen: tone-mapped capture ${i.srcWidth}x${i.srcHeight} ${i.inputFormat} -> ${i.width}x${i.height}` +
            ` (SDR white ${i.sdrWhiteNits} nits, peak ${i.peakNits}, knee ${i.knee}) in ${Math.round(performance.now() - t0)}ms`);
        logCallEvent('share_hdr', {
            ...base, path: 'native_tonemap', in_fmt: i.inputFormat, white: i.sdrWhiteNits, peak: i.peakNits,
            knee: i.knee, src: `${i.srcWidth}x${i.srcHeight}`, res: `${i.width}x${i.height}`,
            start_ms: Math.round(performance.now() - t0),
        });
        // The tone map's measured cost on this GPU, once it has run a while.
        const pipe = r.pipeline;
        setTimeout(() => {
            if (hdrPipelineRef.current !== pipe) return;
            void api.stats().then((raw) => {
                const n = ((raw as { native?: Record<string, unknown> } | null)?.native ?? {}) as Record<string, unknown>;
                const v = (k: string) => (typeof n[k] === 'number' ? n[k] as number : -1);
                const st = pipe.stats();
                logCallEvent('share_hdr', {
                    path: 'native_tonemap', stage: 'stats', frames: v('frames'), dropped: v('dropped'),
                    gpu_us_avg: v('gpuUsAvg'), gpu_us_max: v('gpuUsMax'), wait_us_avg: v('waitUsAvg'),
                    redup: v('reduplications'), written: st.written, enc_drop: st.dropped,
                    fps: pipe.captureSettings().frameRate ?? 0,
                });
            }).catch(() => { /* diagnostics only */ });
        }, 10_000);
        return { pipe, spent: true };
    };

    const reportShareStartError = (err: unknown, opts: { stillSharing?: boolean } = {}): ShareStartOutcome => {
        // A failed start must not leave a half-built crop pipeline holding the display
        // capture. With a share still running, that pipeline is the share's own.
        if (!opts.stillSharing) stopCropPipeline();
        const view = describeShareStartError(err, window.electronAPI?.platform, opts);
        if (view.kind === 'cancelled') {
            console.info('[ScreenShare] start cancelled:', err);
            return 'cancelled';
        }
        console.warn('[ScreenShare] start failed:', err);
        // The DOMException type only (e.g. NotAllowedError) — never the message.
        const errType = String((err as { name?: unknown } | null)?.name ?? 'unknown').slice(0, 40);
        logCallEvent('share_start', { verdict: 'failed', why: errType, kept: !!opts.stillSharing });
        setScreenShareNotice({ tone: 'warn', text: view.text });
        void warnIfMacMediaBlocked('screen', toast.push);
        return 'failed';
    };

    /**
     * Only the audio flag changed ("Disable audio" / "Enable audio" on a live
     * share): switch the audio on its own and leave the video exactly as it is.
     * Routed through the hot swap like a source change, this re-acquired the
     * same screen and replaceTrack()ed it onto the running hardware encoder,
     * which killed the renderer (shareLiveRetune.isAudioOnlyChange). The audio
     * is a separate publication: the native WASAPI / ScreenCaptureKit capture
     * this component owns, or the Chromium loopback track that came with the
     * video (off = unpublish it; ON through loopback needs a new capture, so
     * that one is left to the republish path). Returns false, having changed
     * nothing it cannot repeat, when the caller should take the old route.
     */
    const applyAudioOnlyChange = async (
        options: ScreenShareOptions, useNativeAudio: boolean, nativeMode: 'window' | 'screen',
    ): Promise<boolean> => {
        const cur = currentShareRef.current;
        if (!localParticipant || !cur) return false;
        try {
            // Whose is the live audio publication? Decided BEFORE the native
            // teardown below clears nativeAudioPubRef.
            const livePub = localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
            const loopbackTrack = livePub?.track && livePub.track !== nativeAudioPubRef.current?.track ? livePub.track : undefined;
            await stopNativeWindowAudio('toggle');
            if (!options.audio && loopbackTrack) await localParticipant.unpublishTrack(loopbackTrack, true);
            if (options.audio && useNativeAudio) {
                try {
                    // The audio start presents a grant like every other capture
                    // (electron/capture-consent.ts). This path does not go
                    // through the republish that mints one, so the grant from
                    // the share's start was already spent and main would have
                    // asked the user in a native dialog on every "Enable audio".
                    await mintShareGrant(options);
                    await startNativeWindowAudio(nativeMode, options.audioWindowId ?? options.sourceId, options.appAudio?.handle);
                } catch (err) {
                    console.error('[ScreenShare] audio toggle: startNativeWindowAudio threw:', err);
                    logShareAudio({ step: 'failed', reason: 'error' });
                    setScreenShareNotice({
                        tone: 'warn',
                        text: i18n.t('Screen share is active but audio capture failed. Video is still being shared.'),
                    });
                }
            }
        } catch (err) {
            console.warn('[ScreenShare] audio-only change failed, taking the republish route:', err);
            return false;
        }
        const recorded: ScreenShareOptions = { ...cur, audio: options.audio, appAudio: options.appAudio };
        currentShareRef.current = recorded;
        setCurrentShare(recorded);
        if (shareParamsCtxRef.current) shareParamsCtxRef.current = { ...shareParamsCtxRef.current, options: recorded };
        console.info(`[ScreenShare] audio ${options.audio ? 'on' : 'off'} - video untouched`);
        return true;
    };

    /**
     * Through the Wayland portal: the capture of the source being CHANGED TO, asked for
     * while the running share is still up (sharePlatformSupport.shouldAcquireBeforeTeardown).
     * The chooser may sit open for a person's time; the share and its viewers are not
     * touched while it does, a closed dialog or any other failure changes nothing, and the
     * republish that follows publishes this track without a capture of its own. Same
     * grant + pending-share handshake as every other capture. Never throws; whatever it
     * yields is the caller's to stop (reuseCloneRef is how a failed start cleans up).
     */
    const acquireCaptureFirst = async (
        options: ScreenShareOptions,
    ): Promise<{ ok: true; track: MediaStreamTrack } | { ok: false; error: unknown }> => {
        const wantsSlice = options.layout?.kind === 'slice' && supportsCropPipeline();
        // The new share's capture, opened at the quality picked (portalCaptureRequest).
        const cap = portalCaptureRequest(options, await readCaptureCeiling());
        const fps = cap.frameRate;
        let mediaPromise: Promise<MediaStream> | undefined;
        try {
            await mintShareGrant(options);
            pendingScreenShareRef.current = pendingShare(options, false);
            mediaPromise = navigator.mediaDevices.getDisplayMedia({
                // One screen of an ultra-wide display needs the whole display's own pixels
                // (publishCroppedShare); anything else is held to the share's maximum box, and the
                // chosen size is the sender's scale (and what the codec can encode, its clamp).
                video: wantsSlice
                    ? { width: 16384, height: 8640, frameRate: fps }
                    : { width: { max: cap.box.width }, height: { max: cap.box.height }, frameRate: { max: fps } },
                audio: false,
            });
            const stream = await Promise.race([
                mediaPromise,
                new Promise<never>((_, rej) =>
                    setTimeout(() => rej(new Error('getDisplayMedia handshake timed out')), captureHandshakeMs(true))),
            ]);
            const track = stream.getVideoTracks()[0];
            if (!track) throw new Error('getDisplayMedia returned no video track');
            track.contentHint = 'motion';
            // The portal resolves before the desktop has been asked: the chooser opens when the first sink
            // attaches, and its answer is the first frame. Wait for it HERE, with the running share and its
            // viewers still undisturbed (the point of acquiring first); no frame ever = the dialog was closed.
            const first = await waitForFirstFrameSize(track, PORTAL_FIRST_FRAME_WAIT);
            if (!first.size) { try { track.stop(); } catch { /* gone */ } throw portalChooserClosedError(); }
            portalAskedRef.current = { fps, width: cap.box.width, height: cap.box.height };
            return { ok: true, track };
        } catch (err) {
            // Losing the race does not cancel the request: stop whatever it yields.
            void mediaPromise
                ?.then(st => st.getTracks().forEach(t => { try { t.stop(); } catch { /* gone */ } }))
                .catch(() => { /* the request itself failed; nothing to release */ });
            pendingScreenShareRef.current = null;
            return { ok: false, error: err };
        }
    };

    // The body of a share start. Calls onPublished the moment LiveKit has
    // published the video (that ends the button's loading state); returns the
    // outcome for the paths that never get there.
    const startScreenShareFrom = async (
        options: ScreenShareOptions, onPublished: () => void, startOpts?: ShareStartOpts, republishRun?: RepublishRun,
    ): Promise<ShareStartOutcome> => {
        if (!localParticipant) return 'cancelled';
        // A fallback that must change the ENCODER (codec, size) asks for a
        // fresh publication: the retune and the hot swap below both keep the
        // live sender, and with it whatever encoder / codec it is stuck on.
        // A resolution change on a live HARDWARE encoder is one too: the
        // retune and the hot swap would re-open the encoder at the new size
        // in place, which left a share on VP8 and, once, killed the renderer
        // (report 45a5e136; shareLiveRetune.resolutionChangeNeedsFresh).
        // A different SOURCE on a live hardware encoder is one as well: every
        // hot swap there failed (report abb0f871 crashed the renderer 0.2 s
        // after one, dd3e84e3 fell off H.265 4 s after one;
        // shareLiveRetune.sourceSwapNeedsFresh).
        const fresh = !!startOpts?.fresh
            || (localParticipant.isScreenShareEnabled
                && (resolutionChangeNeedsFresh(currentShareRef.current, options, liveShareIsHardware(),
                    !!currentShareRef.current && liveFrameUnchangedFor(currentShareRef.current, options))
                    || sourceSwapNeedsFresh(currentShareRef.current, options, liveShareIsHardware())
                    || audioPlusQualityNeedsFresh(currentShareRef.current, options, liveShareIsHardware())));
        const tStart = performance.now();
        const since = (t: number) => (performance.now() - t).toFixed(0);
        // The encoder-stall fallback ladder is per SOURCE: a stall-triggered
        // republish of the same source keeps its step, anything else starts at 0.
        if (shareResStepSourceRef.current !== options.sourceId) {
            shareResStepRef.current = 0;
            shareResStepSourceRef.current = options.sourceId;
        }

        // ALL share types with audio route through the native WASAPI addon so we
        // can exclude Cipherline's own process tree from capture — otherwise the
        // call's outgoing audio is fed back into the share and every participant
        // hears themselves. Two modes:
        //   window:  INCLUDE on the shared app's root process tree (per-app audio)
        //   screen:  EXCLUDE on Cipherline's own tree (all system audio minus us)
        //
        // Resolved BEFORE any teardown because the hot-swap path below needs to
        // know whether audio will be handled out-of-band (native) or has to come
        // from the same getDisplayMedia stream as the video (Chromium loopback).
        const isWindowSource = options.sourceId.startsWith('window:');
        // A Wayland portal share is a placeholder (utils/portalSource.ts): nobody knows whether a window or
        // a screen was chosen. What its audio is comes from the picker: one app's (window mode with the
        // app's handle), or everything except Cipherline (screen mode).
        const portalAppAudio = isPortalSourceId(options.sourceId) && !!options.appAudio?.handle;
        // A screen shared because Windows would not capture the window the user picked keeps THAT
        // window's audio (options.audioWindowId, windowShareFallback.ts), not all of the system's.
        const audioSourceId = options.audioWindowId ?? options.sourceId;
        const nativeMode: 'window' | 'screen' = (isWindowSource || portalAppAudio || !!options.audioWindowId) ? 'window' : 'screen';
        // Re-probe the native-audio capability inline rather than trusting the
        // mount-time state alone. The mount probe can resolve false transiently
        // if the IPC handler wasn't registered yet (e.g. main.ts hot-reload
        // ordering in dev), and we'd then be stuck on the fallback path for the
        // rest of the session. One tiny IPC round-trip per share fixes that.
        let nativeReady = nativeAudioSupported;
        if (options.audio && !nativeReady && window.electronAPI?.isAudioCaptureSupported) {
            try { nativeReady = await window.electronAPI.isAudioCaptureSupported(); } catch { nativeReady = false; }
            if (nativeReady) setNativeAudioSupported(true);  // cache for next time
        }
        const useNativeAudio = options.audio && nativeReady;

        // ── Only the audio flag changed: the video is not touched ─────────────
        // (applyAudioOnlyChange; turning audio ON through the Chromium loopback
        // needs a new capture and takes the republish route below.)
        if (!fresh && localParticipant.isScreenShareEnabled && isAudioOnlyChange(currentShareRef.current, options)
            && (!options.audio || useNativeAudio)
            && await applyAudioOnlyChange(options, useNativeAudio, nativeMode)) {
            return 'published';
        }

        // ── Same source, new quality: the Adjust-quality retune ───────────────
        // The picker opened mid-share can re-pick the SAME screen at another
        // resolution / frame rate. That is a quality change, not a source
        // change: retune the live track and the sender in place exactly as the
        // chips do (and log the same share_codec / share_clamp), instead of
        // re-acquiring a capture whose settings never reached the encoder.
        // A different source, a layout or audio change, or an unchanged
        // selection (a stall / codec republish passes the share's own options)
        // is not matched and takes the paths below.
        if (!fresh && await applyLiveSelection(liveShareApplier(), localParticipant.isScreenShareEnabled, currentShareRef.current, options)) {
            return 'published';
        }

        // ── Fast path: hot-swap the capture instead of republishing ───────────
        // Changing SOURCE mid-share used to stop the share outright and rebuild
        // it (unpublish → setScreenShareEnabled(false) → 50ms settle → fresh
        // getDisplayMedia → publish), which is several SFU renegotiations plus a
        // cold OS capture — the visible multi-second gap in the report.
        //
        // acquire-then-replace inverts that: get the NEW capture first, then
        // swap it onto the EXISTING RTCRtpSender via LiveKit's replaceTrack().
        // That is a sender-level track swap with no renegotiation and no change
        // of publication SID, so subscribers keep decoding the same stream and
        // never see it drop.
        //
        // Deliberately NOT attempted when Chromium loopback audio is in play
        // (options.audio && !nativeReady): that audio track is produced by the
        // same getDisplayMedia call as the video, so it cannot be re-established
        // by a video-only acquire. Native audio is a separate publication and is
        // restarted around the swap, exactly as the republish path does it.
        //
        // The same applies to a loopback publication that is ALREADY live, which
        // the options-based test above cannot see: it asks whether the NEW share
        // wants Chromium audio, never whether the CURRENT one still has a live
        // loopback track. stopNativeWindowAudio() inside the hot swap unpublishes
        // only the native WASAPI publication it owns via nativeAudioPubRef, so a
        // loopback track would survive the swap. That made "Disable Audio"
        // (options.audio === false, hence the old guard always true) silently do
        // nothing, and changing source with audio off keep transmitting system
        // audio from a source no longer being shared. Identified by ownership
        // rather than by platform: anything under ScreenShareAudio that is not
        // the native publication came from getDisplayMedia and only the
        // republish path below can tear it down.
        const liveSsAudioPub = localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
        const hasLoopbackAudioPublished =
            !!liveSsAudioPub?.track && liveSsAudioPub.track !== nativeAudioPubRef.current?.track;
        // Through the portal a hot swap is a NEW capture (the swap acquires one), i.e. the desktop's chooser:
        // right for another source, never for the one that is already live (audio + quality in one pick) -
        // that republishes on the capture it has (below).
        const portalSameSource = (await captureViaPortal()) && localParticipant.isScreenShareEnabled
            && currentShareRef.current?.sourceId === options.sourceId;
        if (
            !fresh
            && localParticipant.isScreenShareEnabled
            && !(options.audio && !nativeReady)
            && !hasLoopbackAudioPublished
            && !portalSameSource
        ) {
            const swapped = await tryHotSwapScreenShare(options, useNativeAudio, nativeMode, tStart);
            if (swapped === true) return 'published';
            if (swapped && typeof swapped === 'object') return reportShareStartError(swapped.cancelled, { stillSharing: true });
        }

        // If we're republishing an existing share (Change Source / Adjust
        // Quality / toggle audio), broadcast an "adjusting" marker so remote
        // clients suppress the start/stop sound cues around the brief gap.
        // The marker is a short-lived flag (auto-expires on the receiver side)
        // — no explicit "adjustment done" message needed.
        //
        // LiveKit does NOT echo a participant's own data packets back to
        // themselves, so a plain DataReceived listener would miss the sharer's
        // own marker. A window event mirrors the signal for the local page too.
        let isAdjustment = localParticipant.isScreenShareEnabled;
        // Switching to another source: make sure it opens while the running share is
        // still up, since everything below takes that share down first.
        // Not through the Wayland portal: there a probe is a second dialog for one change of
        // source (sharePlatformSupport.shouldProbeNewSource).
        if (isAdjustment && options.sourceId !== currentShareRef.current?.sourceId && shouldProbeNewSource(await captureViaPortal())) {
            const probe = await probeShareSource(async () => {
                await mintShareGrant(options);
                pendingScreenShareRef.current = pendingShare(options, false);
                return navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { max: 5 } }, audio: false });
            });
            if (!probe.ok) {
                pendingScreenShareRef.current = null;
                return reportShareStartError(probe.error, { stillSharing: true });
            }
        }
        // Through the Wayland portal a change of source asks the desktop for the NEW capture
        // here, while the running share is still up and its viewers are undisturbed: the
        // chooser is a person, and the viewers' hold (utils/shareHold.ts, 6 s) only has to
        // cover the teardown and publish below. A closed dialog changes nothing.
        let acquiredCapture: MediaStreamTrack | null = null;
        if (shouldAcquireBeforeTeardown({
            viaPortal: await captureViaPortal(), live: localParticipant.isScreenShareEnabled,
            cur: currentShareRef.current, next: options,
            nativeLive: !!nativePipeRef.current && !nativeFailedRef.current,
        })) {
            const got = await acquireCaptureFirst(options);
            if (!got.ok) return reportShareStartError(got.error, { stillSharing: true });
            acquiredCapture = got.track;
            reuseCloneRef.current = acquiredCapture; // stopped by handleScreenShareSelect if nothing took it
            // The share may have ended while the chooser was open: then this is a plain start.
            isAdjustment = localParticipant.isScreenShareEnabled;
        }
        if (isAdjustment) {
            // Before anything is torn down: every viewer holds their place only on
            // this flag (utils/shareHold.ts). Bounded, so it cannot stall the republish.
            const announced = await shareRepublishSignal.begin(localParticipant);
            if (republishRun) republishRun.seq = announced.seq;
            window.dispatchEvent(new CustomEvent('cipherline:ss-adjust', {
                detail: { identity: localParticipant.identity, hold: announced.acked },
            }));
            if (room) {
                try {
                    const payload = new TextEncoder().encode(JSON.stringify(
                        announced.acked ? { type: 'ss-adjust', hold: 1 } : { type: 'ss-adjust' },
                    ));
                    await room.localParticipant.publishData(payload, { reliable: true, topic: 'ss-adjust' });
                } catch (err) {
                    console.warn('[ScreenShare] failed to broadcast adjust marker', err);
                }
            }
        }

        // If a share is already running (Change Source, Adjust Quality, toggle
        // audio), stop it first. setScreenShareEnabled(true, ...) is a no-op when
        // already enabled, so without this the picker would silently have no effect.
        //
        // Order matters: native audio owns the ScreenShareAudio publication (it's
        // the same Track.Source that LiveKit's own audio would claim), so we must
        // AWAIT stopNativeWindowAudio() fully before touching publications or
        // calling setScreenShareEnabled(false) — otherwise the native teardown
        // races with LiveKit's unpublish and leaves the native addon in a bad
        // state that the next startNativeWindowAudio() can't recover from.
        //
        // Through the Wayland portal, a fresh publication of the SAME source keeps the
        // capture that is already running (a clone survives the old track's stop): the
        // restarts the app makes by itself (encoder stall, codec drift, a hardware
        // encoder's resolution rule) must not open the desktop's chooser with nobody
        // there to answer it, and a person answering is time the viewers' hold
        // (utils/shareHold.ts, 6 s) does not have. See sharePlatformSupport.canReuseLiveCapture.
        let reusedCapture: MediaStreamTrack | null = acquiredCapture;
        let reusedHow: 'acquired_first' | 'live_clone' | 'crop_source' | 'move_carry' = 'acquired_first';
        // A moderator's move (utils/callMediaCarry.ts): the previous call's capture, cloned before
        // that call's room stopped its tracks. Published here, in THIS room, under THIS room's key.
        const carriedCapture = !reusedCapture && startOpts?.carried && startOpts.carried.readyState === 'live' ? startOpts.carried : null;
        if (startOpts?.carried && !carriedCapture && startOpts.carried !== acquiredCapture) stopCapture(startOpts.carried); // ended meanwhile: capture again below
        if (carriedCapture) {
            reusedCapture = carriedCapture;
            reusedHow = 'move_carry';
            reuseCloneRef.current = carriedCapture; // stopped by handleScreenShareSelect if nothing took it
            // The kept capture never reaches main's resolve step: continue the live source's consent
            // (the same source only) so its native audio can start again without a dialog.
            await continueShareGrant(options);
        }
        if (!reusedCapture && localParticipant.isScreenShareEnabled && (fresh || portalSameSource)) {
            const viaPortalNow = await captureViaPortal();
            const liveCapture = localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack;
            if (liveCapture && canReuseLiveCapture({
                // (portalSameSource: the hot swap above was skipped, so this IS a fresh publication)
                viaPortal: viaPortalNow, fresh: true, live: true,
                cur: currentShareRef.current, next: options,
                trackLive: liveCapture.readyState === 'live',
                ownPipeline: !!cropPipelineRef.current || !!hdrPipelineRef.current,
            })) {
                try { reusedCapture = liveCapture.clone(); } catch { reusedCapture = null; }
                reusedHow = 'live_clone';
            } else if (cropPipelineRef.current && canReuseCropCapture({
                viaPortal: viaPortalNow, live: true, cur: currentShareRef.current, next: options,
                cropPipeline: true, hdrPipeline: !!hdrPipelineRef.current,
            })) {
                // One screen of an ultra-wide display falling back to the whole display (a
                // capture stall): the crop pipeline's capture IS the whole display. Kept only
                // if a real frame comes out of a clone of it - a stall in the capture itself
                // is the one thing a fresh capture is for, and a clone of a dead one is dead.
                const candidate = cropPipelineRef.current.cloneSource();
                if (candidate) {
                    const frame = await waitForFirstFrameSize(candidate, { timeoutMs: 1_500 });
                    if (frame.how === 'frame') {
                        reusedCapture = candidate;
                        reusedHow = 'crop_source';
                    } else {
                        try { candidate.stop(); } catch { /* gone */ }
                        console.info(`[ScreenShare] the display capture is not delivering (${frame.how}) - capturing again for the whole display`);
                    }
                }
            }
            reuseCloneRef.current = reusedCapture; // stopped by handleScreenShareSelect if nothing took it
            // A capture that is kept never reaches main's resolve step, which is what renews the
            // consent the share's native audio rides on (capture-consent.ts). Continue it here, BEFORE
            // the teardown below ends the live share main knows: the same live source only - a new
            // source is a new capture and a new consent (continueShareGrant falls back to a plain grant).
            if (reusedCapture) await continueShareGrant(options);
        }
        if (localParticipant.isScreenShareEnabled) {
            const tTeardown = performance.now();
            noteDeliberateShareChange(); // the unpublish below is ours (utils/mediaSelfStop.ts)
            await stopNativeWindowAudio();
            const tAudioStopped = performance.now();
            try {
                // Explicitly unpublish the VIDEO screenshare track —
                // setScreenShareEnabled(false) alone can leave LiveKit's internal
                // "enabled" state lagging and the follow-up setScreenShareEnabled(true)
                // would then no-op.
                const ssPub = localParticipant.getTrackPublication(Track.Source.ScreenShare);
                if (ssPub?.track) await localParticipant.unpublishTrack(ssPub.track, true);
                // Also unpublish any leftover ScreenShareAudio — this is the
                // Chromium-getDisplayMedia loopback-audio track, published by
                // LiveKit's createScreenTracks() alongside the video when the
                // DisplayMedia callback includes audio. isScreenShareEnabled is
                // keyed off the VIDEO publication only (Participant.d.ts:81), so
                // after we unpublished the video above the subsequent
                // setScreenShareEnabled(false) would short-circuit and leave this
                // audio track orphaned — so "Disable Audio" would never stop sound.
                // stopNativeWindowAudio() was already awaited, so on the native
                // path this returns undefined (no-op). No race.
                const ssAudioPub = localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
                if (ssAudioPub?.track) await localParticipant.unpublishTrack(ssAudioPub.track, true);
                await localParticipant.setScreenShareEnabled(false);
            } catch (err) {
                console.warn('[ScreenShare] stop-before-swap failed:', err);
            }
            stopCropPipeline();
            currentShareRef.current = null;
            setCurrentShare(null);
            // Yield a tick so LiveKit's internal publication state settles before we
            // call setScreenShareEnabled(true) again — otherwise it can see the old
            // track still "enabled" and silently skip the new publish.
            await new Promise(r => setTimeout(r, 50));
            // This teardown is the visible gap: from here until the new track is
            // publishing, remote participants see nothing. Logged per-stage so a
            // future "screen share is slow" report can be attributed instead of
            // re-derived — native-audio stop and the unpublish/renegotiate round
            // trips are separately visible.
            console.info(
                `[ScreenShare] republish teardown took ${since(tTeardown)}ms ` +
                `(native audio stop ${(tAudioStopped - tTeardown).toFixed(0)}ms, ` +
                `unpublish+settle ${since(tAudioStopped)}ms)`
            );
        }

        const dims = resolveSSResolution(options.resolution);
        // Codec: the user's Settings → Advanced override, else whatever this
        // machine can encode in HARDWARE (see decideScreenShareCodec). The
        // probe is a local capability query (a few ms, no network).
        //
        // Probed even when a codec is forced: it is a few local queries, and
        // the stream-stats overlay shows the answer, which is what makes an
        // A/B against a forced codec readable. The main-process diagnostics
        // (GPU vendors — needed for the NVIDIA rule in decideScreenShareCodec —
        // plus captured display Hz and capturer) are time-boxed so a slow IPC
        // can never hold up the share; without them the decision just loses
        // the NVIDIA refinement.
        const tProbeStart = performance.now();
        const codecPref = getScreenShareCodecPref();
        // Not raced away: if main answers after the 750 ms cut-off, the
        // overlay still gets it (patched in below) — only the codec decision
        // goes without it.
        const mainDiagPromise: Promise<ReturnType<typeof parseMainDiagnostics>> =
            window.electronAPI?.getScreenShareDiagnostics?.(options.sourceId)
                .then(parseMainDiagnostics)
                .catch(() => null) ?? Promise.resolve(null);
        const [hwEncoders, mainDiag] = await Promise.all([
            probeHardwareEncoders(dims.width, dims.height, options.frameRate),
            Promise.race([
                mainDiagPromise,
                new Promise<null>(res => setTimeout(() => res(null), 750)),
            ]),
        ]);
        // After a renderer 0xC000001D (every report followed a live hardware encode) this machine shares in software for a while.
        const crashStruck = await rendererCrashStruck();
        // The admin's H.265 kill switch, freshly read (short, so a slow API never delays the share: the last known value stands).
        await Promise.race([refreshHevcKillSwitch(undefined, 1_200).catch(() => null), new Promise<null>(res => setTimeout(() => res(null), 1_300))]);
        const decision = crashStruckShareDecision(
            decideScreenShareCodec(codecPref, hwEncoders, mainDiag?.gpus, { h264HighFailed: hasH264HighFailed(), cbSoftware: hasH264CbSoftware() }),
            crashStruck,
        );
        // H.265 when the room negotiation says everyone can decode it and this
        // machine HW-encodes it (hevcNegotiation.ts); otherwise the normal choice,
        // which the republish loop also falls back to mid-share.
        const hevcShare = !crashStruck && hevcShareOkRef.current && hevcEncodeRef.current && !hasHevcFailed() && !hasHevcGpuLost();
        shareBaseCodecRef.current = decision.codec;
        shareBaseHighRef.current = decision.codec === 'h264' && decision.h264Profile === 'high';
        // Is the codec a move off H.265 lands on a HARDWARE one? (decideScreenShareCodec: H.264 High is
        // hardware-only; CB when the probe said so; VP9 when the probe said so; VP8 never.)
        shareBaseHwRef.current = (decision.codec === 'h264' && (decision.h264Profile === 'high' || !!hwEncoders?.h264))
            || (decision.codec === 'vp9' && !!hwEncoders?.vp9);
        // A hold belongs to the share whose hardware the app took away: another source starts clean.
        if (shareFallbackHoldRef.current && shareFallbackHoldRef.current.sourceId !== options.sourceId) shareFallbackHoldRef.current = null;
        const codec: ScreenShareCodec = hevcShare ? 'h265' : decision.codec;
        const h264High = codec === 'h264' && decision.h264Profile === 'high';
        // Hardware encode: the decision picked H.264 because the GPU has it
        // (CB probed HW, or High — which has no software encoder at all).
        shareHwH264Ref.current = decision.codec === 'h264' && (decision.h264Profile === 'high' || !!hwEncoders?.h264);
        const shareHw = codec === 'h265' || (codec === 'h264' && shareHwH264Ref.current);
        const lowerLayer = getShareLowLayerEnabled() && shareHw;
        wantH264HighRef.current = h264High;
        // What the software-encoder guard (shareSoftwareGuard.ts) needs to know
        // about THIS share's codec choice.
        shareSoftwareCtxRef.current = {
            sourceId: options.sourceId,
            ctx: {
                codec,
                profile: codec === 'h264' ? (decision.h264Profile ?? 'cb') : undefined,
                targetFps: options.frameRate,
                highHw: !!hwEncoders?.h264High,
                highFailed: hasH264HighFailed(),
            },
        };
        // Ask the capturer for headroom above the send rate (see
        // captureFrameRateFor); the encoder's maxFramerate stays at the target.
        // A capturer with a fixed ceiling (Linux Wayland/PipeWire: 60) is not
        // asked for more than it can deliver; `share_codec` records both.
        // Plus the Chromium path's own measured 60 when the native hardware path will not run (linuxShareDefaults.ts).
        const captureCeiling = mergeFpsCeiling(
            mainDiag?.captureFpsCeiling ?? null,
            chromiumPathFpsCap({ platform: window.electronAPI?.platform, nativeLikely: await nativeShareLikely() }),
        );
        // Through the Wayland portal the capture is opened at the quality picked, not at the monitor's maximum
        // (sharePlatformSupport.portalCaptureRequest). A later change re-opens it silently where the portal
        // restores a listed source, and only when it needs more elsewhere (utils/portalCapturePlan.ts).
        const viaPortalStart = await captureViaPortal();
        viaPortalRef.current = viaPortalStart;
        const portalCap = viaPortalStart ? portalCaptureRequest(options, captureCeiling, codec) : null;
        const captureFps = portalCap ? portalCap.frameRate : captureFrameRateFor(options.frameRate, captureCeiling);
        // The capture box, held to what THIS codec can encode (the Surround
        // 7680x1440 black screen: shareEncoderLimits.ts).
        const box = captureBoxFor(options.resolution, codec);
        // What the capture is asked for: the user's box (portal: the same, at the exact rate chosen).
        const captureBox = portalCap ? portalCap.box : box;
        if (portalCap) portalAskedRef.current = { fps: captureFps, width: captureBox.width, height: captureBox.height };
        // One screen of an ultra-wide display, cropped before the encoder
        // (utils/shareCrop.ts). Needs the WebCodecs breakout box; without it the
        // whole display is shared, scaled to fit.
        const wantsSlice = options.layout?.kind === 'slice' ? options.layout : null;
        const sliceLayout = wantsSlice && supportsCropPipeline() ? wantsSlice : null;
        if (wantsSlice && !sliceLayout) {
            setScreenShareNotice({ tone: 'warn', text: i18n.t('Sharing a single screen isn’t available in this build. Sharing the whole display, scaled to fit.') });
        }
        if (sliceLayout && options.audio && !useNativeAudio) {
            setScreenShareNotice({ tone: 'warn', text: i18n.t('Sharing a single screen sends video only on this system (no system audio).') });
        }
        const tProbed = performance.now();
        setScreenShareSession({
            sourceId: options.sourceId,
            requestedFps: options.frameRate,
            resolution: options.resolution,
            captureFps,
            codecPref,
            codec,
            h264Profile: codec === 'h264' ? (decision.h264Profile ?? 'cb') : undefined,
            codecReason: hevcShare ? 'H.265 (everyone can decode)' : decision.reason,
            hw: hwEncoders,
            main: mainDiag,
        });
        let mainRefinedByPortal = false;   // a native share's Hz came from the portal stream's own rectangle: a late answer must not overwrite it with a guess
        if (!mainDiag) {
            void mainDiagPromise.then(late => {
                if (late && !mainRefinedByPortal) updateScreenShareSession(options.sourceId, { main: late });
            });
        }
        const publishOptions = buildScreenSharePublishOptions(options.resolution, options.frameRate, codec, { lowerLayer });
        logCallEvent('share_codec', {
            codec, profile: h264High ? 'high' : codec === 'h264' ? 'cb' : 'none', hardware: shareHw,
            reason: hevcShare ? 'h265-negotiated' : decision.reason, res: options.resolution, fps: options.frameRate,
            lighter_copy: publishOptions.simulcast,
            backend: mainDiag?.capturer.backend ?? 'unknown', ceiling: captureCeiling ?? 0,
            // What a move off H.265 lands on, and whether this publish is a frame-rate hold after one.
            base_hw: shareBaseHwRef.current, hold: shareHoldActive(options.sourceId, codec),
        });
        const maxBitrate = publishOptions.screenShareEncoding.maxBitrate;
        console.info(
            `[ScreenShare] codec=${codec}${h264High ? ' (High)' : ''} (pref=${codecPref}, ${decision.reason}, hw=${hwEncoders ? JSON.stringify(hwEncoders) : 'n/a'}) ` +
            `maxBitrate=${Math.round(maxBitrate / 1e6)}Mbps maxFramerate=${options.frameRate} captureFps=${captureFps}` +
            (mainDiag
                ? ` source=${mainDiag.sourceKind} displayHz=${mainDiag.displayHz ?? '?'} capturer=${mainDiag.capturer.backend} (${mainDiag.capturer.why})` +
                  ` gpus=${mainDiag.gpus.map(g => g.vendor).join('+') || '?'} videoEncode=${mainDiag.videoEncode ?? '?'}`
                : ' (no main diagnostics)')
        );

        console.log(
            `[ScreenShare] handleScreenShareSelect: sourceId=${options.sourceId.slice(0, 30)}` +
            ` audio=${options.audio} nativeAudioSupported=${nativeAudioSupported}` +
            ` nativeReady=${nativeReady} useNativeAudio=${useNativeAudio}` +
            ` pendingAudio=${useNativeAudio ? false : options.audio}`
        );

        // Non-Windows / no-addon path trade-offs. These are enforced on the
        // Electron main side too (desktop-capturer-resolve chooses
        // loopbackWithMute vs undefined) — we mirror the decision here for
        // clarity and to drive the user-facing notice.
        const fallbackWindowAudioUnsupported =
            options.audio && !nativeReady && isWindowSource;
        const fallbackFullScreenAudioMuted =
            options.audio && !nativeReady && !isWindowSource;

        if (options.audio && !nativeReady) {
            console.warn('[ScreenShare] Native audio capture addon not available — falling back to Chromium getDisplayMedia loopback.',
                isWindowSource
                    ? 'Per-window audio is NOT supported on this path; share will be silent.'
                    : 'Full-screen audio will use loopbackWithMute (Cipherline output will be muted locally while sharing).');
        }
        // macOS never reaches the loopback fallback with sound (Electron has no
        // loopback there), so the only way to land here is macOS older than 13,
        // where the native ScreenCaptureKit capture is unavailable.
        const onMac = window.electronAPI?.platform === 'mac';
        if (options.audio && !nativeReady && onMac) {
            setScreenShareNotice({
                tone: 'warn',
                text: i18n.t('Sharing audio needs macOS 13 or later. Sharing without audio.'),
            });
        } else if (fallbackWindowAudioUnsupported) {
            setScreenShareNotice({
                tone: 'warn',
                text: i18n.t('Per-window audio sharing requires Windows or macOS. Sharing this window without audio.'),
            });
        } else if (fallbackFullScreenAudioMuted) {
            setScreenShareNotice({
                tone: 'info',
                text: i18n.t('Sharing all system audio. Cipherline\'s own output will be muted locally while sharing to prevent echo.'),
            });
        }

        // Always tell Electron's displayMedia handler to use video-only when we're
        // handling audio natively, so we don't stack Electron's 'loopback' stream
        // on top of the native capture.
        // (A re-used capture asks for nothing: no grant, no handshake with main.)
        if (!reusedCapture) {
            await mintShareGrant(options);
            pendingScreenShareRef.current = pendingShare(options, useNativeAudio ? false : options.audio);
        }

        // The share's ceiling, for its start bitrate (installShareStartBitrate
        // arms on the sender LiveKit creates inside this publish).
        shareMaxBitrateRef.current = maxBitrate;
        shareParamsCtxRef.current = { options, codec };
        // An HDR screen goes through our own tone-mapped capture (see
        // tryStartHdrShare); anything else - every SDR screen - costs one IPC.
        let hdrPipe: HdrSharePipeline | null = null;
        // Linux hardware share: on unless switched off, used only when a GPU encoder works; any failure inside falls through to the normal path below.
        let nativePipe: NativeSharePipeline | null = null;
        if (!sliceLayout && !reusedCapture) {
            nativeGrantSpentRef.current = false;
            // Next on Windows: the host encodes at exactly the asked rate: the 1.25x capture headroom of the normal path made the
            // encoder outrun the page's stand-in track (a key frame every second). Linux keeps its rate (unchanged, untested there).
            nativePipe = await tryStartNativeShare(box, !viaPortalStart && window.electronAPI?.platform === 'windows' ? options.frameRate : captureFps, maxBitrate, viaPortalStart, options.resolution, options.sourceId,
                fresh === true && currentShareRef.current?.sourceId === options.sourceId);
            if (!nativePipe && nativeGrantSpentRef.current) {
                // Next's native start failed after spending the grant (like an HDR attempt): the normal path gets a fresh one.
                await mintShareGrant(options);
                pendingScreenShareRef.current = pendingShare(options, useNativeAudio ? false : options.audio);
            }
            nativeGrantSpentRef.current = false;
        }
        if (!nativePipe && !sliceLayout && !isWindowSource && !carriedCapture) {
            const hdr = await tryStartHdrShare(options, box, captureFps);
            hdrPipe = hdr.pipe;
            if (!hdrPipe && hdr.spent) {
                await mintShareGrant(options);
                pendingScreenShareRef.current = pendingShare(options, useNativeAudio ? false : options.audio);
            }
        }
        // A single screen of the display, native size: capture the WHOLE display
        // ourselves (the same getDisplayMedia -> main-process handler handshake
        // LiveKit would do), crop each frame before the encoder ever sees it,
        // and publish the cropped track as the screen share. To LiveKit it is an
        // ordinary video track: E2EE, the sender-codec pin and the H.264 High
        // preference all apply to it exactly as to a captured one.
        let sliceStartSize: { width: number; height: number } | undefined;
        let sliceCapture: { width: number; height: number } | undefined;
        // The display capture for a cropped share: asked for here, or (capturedFirst) already
        // in hand from acquireCaptureFirst, in which case there is no grant and no handshake.
        // `captureOptions`: what is captured - the share's own source, or (a window Windows would not capture,
        // windowShareFallback.ts) the screen holding that window, video only.
        const captureDisplayForCrop = async (capturedFirst?: MediaStreamTrack | null, captureOptions: ScreenShareOptions = options): Promise<MediaStreamTrack | undefined> => {
            if (capturedFirst) {
                // Only the rate is held to what this capturer can deliver.
                // (Not through the portal: it was asked for its maximum already, and a changed constraint
                // is a new portal session.)
                if (!portalCap) try { await capturedFirst.applyConstraints({ frameRate: { max: captureFps } }); } catch { /* the capture's own rate stands */ }
                return capturedFirst;
            }
            await mintShareGrant(captureOptions);
            pendingScreenShareRef.current = pendingShare(captureOptions, false);
            const handshakeMs = captureHandshakeMs(await captureViaPortal());
            const mediaPromise = navigator.mediaDevices.getDisplayMedia({
                // Far above any display: the capturer never upscales, so this is
                // "the display's own size" - the crop needs the real pixels.
                video: { width: 16384, height: 8640, frameRate: captureFps },
                audio: false,
            });
            let stream: MediaStream;
            try {
                stream = await Promise.race([
                    mediaPromise,
                    new Promise<never>((_, rej) => setTimeout(() => rej(new Error('getDisplayMedia handshake timed out')), handshakeMs)),
                ]);
            } catch (err) {
                // Losing the race does not cancel the request: stop whatever it yields.
                void mediaPromise
                    .then(st => st.getTracks().forEach(t => { try { t.stop(); } catch { /* gone */ } }))
                    .catch(() => { /* the request itself failed */ });
                throw err;
            }
            return stream.getVideoTracks()[0];
        };
        const publishCroppedShare = async (layout: CropLayout, capturedFirst?: MediaStreamTrack | null, captureOptions?: ScreenShareOptions) => {
            const capTrack = await captureDisplayForCrop(capturedFirst, captureOptions);
            if (!capTrack) throw new Error('getDisplayMedia returned no video track');
            capTrack.contentHint = 'motion';
            const capSettings = capTrack.getSettings();
            if (capSettings.width && capSettings.height) {
                sliceCapture = { width: capSettings.width, height: capSettings.height };
                cropSourceSizeRef.current = sliceCapture;
                const r = cropRectFor(layout, capSettings.width, capSettings.height)
                    ?? { x: 0, y: 0, width: capSettings.width, height: capSettings.height };
                sliceStartSize = { width: r.width, height: r.height };
                cropOutSizeRef.current = sliceStartSize;
                setShareDisplayAspect(aspectOf(capSettings.width, capSettings.height));
            }
            const pipe = createCropPipeline(capTrack, layout);
            cropPipelineRef.current = pipe;
            pipe.onSize(size => {
                cropSourceSizeRef.current = { width: size.sourceWidth, height: size.sourceHeight };
                cropOutSizeRef.current = { width: size.outWidth, height: size.outHeight };
                setShareDisplayAspect(aspectOf(size.sourceWidth, size.sourceHeight));
                void reapplyShareSenderParams();
            });
            pipe.onSourceEnded(() => {
                console.info('[ScreenShare] the shared display went away - ending the share');
                stopCropPipeline();
                void localParticipant.setScreenShareEnabled(false).catch(() => { /* already unpublished */ });
            });
            const croppedTrack = new LocalVideoTrack(pipe.track, undefined, true);
            await localParticipant.publishTrack(croppedTrack, { source: Track.Source.ScreenShare, ...publishOptions });
            if (reuseCloneRef.current === capTrack) reuseCloneRef.current = null; // the crop owns it now
            // Where the crop runs and whether frames go through it (the
            // worker reports every 5 s): the record that says, next time a
            // single-screen share is black, whether the capture or the crop
            // stage is the one that stopped (share_crop).
            setTimeout(() => {
                if (cropPipelineRef.current !== pipe) return;
                try {
                    const st = pipe.stats();
                    const dg = pipe.diag();
                    const s = cropSourceSizeRef.current;
                    const o = cropOutSizeRef.current;
                    logCallEvent('share_crop', {
                        mode: dg.mode, why: dg.fallback ?? '', wk_err: dg.workerError ?? false,
                        crop_in: st.framesIn, crop_out: st.framesOut, crop_err: st.errors,
                        src: s ? `${s.width}x${s.height}` : '', res: o ? `${o.width}x${o.height}` : '',
                    });
                } catch { /* diagnostics only */ }
            }, 6_000);
        };
        // ── A WINDOW Windows would not capture (utils/windowShareFallback.ts) ───────────────
        // The ordinary capture below failing for a window (a game in fullscreen: report of
        // stable 0.1.2, AbortError the moment the share started) is not the end of the share:
        // the same window again at <= 1080p30, then its monitor cropped to it (the window's own
        // audio kept), and only then a notice offering the whole screen. Never silent; a refusal
        // by the USER is never routed around. Logged per step as `share_window_fallback`.
        const fallbackEligible = windowFallbackEligible({
            sourceId: options.sourceId, platform: window.electronAPI?.platform,
            viaPortal: viaPortalStart, slice: !!sliceLayout, reused: !!reusedCapture,
        });
        let settledStart: SettledCapture | null = null;
        let windowVia: 'safe' | 'monitor_crop' | null = null;
        let windowCropPlan: MonitorCropPlan | null = null;
        const lastResolveOutcome = async (): Promise<string | null> => {
            const p = resolveOutcomeRef.current;
            if (!p) return null;
            return Promise.race([p, new Promise<null>(res => setTimeout(() => res(null), 750))]);
        };
        const runWindowFallback = async (firstErr: unknown): Promise<{ ok: true } | { ok: false; outcome: ShareStartOutcome }> => {
            const r = await runWindowFallbackLadder(firstErr, {
                resolveOutcome: lastResolveOutcome,
                geometry: async () => parseWindowGeometry(await window.electronAPI?.getWindowShareGeometry?.(options.sourceId)),
                cropSupported: supportsCropPipeline(),
                sleep: ms => new Promise(res => setTimeout(res, ms)),
                cleanup: () => { pendingScreenShareRef.current = null; stopCropPipeline(); },
                log: (details, line) => { logCallEvent('share_window_fallback', details); console.warn(`[ScreenShare] ${line}`); },
                attemptSafe: async () => {
                    const safe = safeWindowCapture(captureBox, captureFps);
                    await mintShareGrant(options);
                    resolveOutcomeRef.current = null;
                    pendingScreenShareRef.current = pendingShare(options, useNativeAudio ? false : options.audio);
                    const safeCapture = {
                        resolution: { width: safe.box.width, height: safe.box.height, frameRate: safe.fps },
                        audio: useNativeAudio ? false : (options.audio ? { ...SCREEN_SHARE_AUDIO_CAPTURE } : false),
                        contentHint: 'motion' as const,
                    };
                    settledStart = await publishScreenShareSettled(localParticipant, safeCapture, publishOptions, {
                        onSettled: st => {
                            logCallEvent('share_clamp', { codec, phase: 'pre', via: 'window_safe', ...settleEventDetails(st) });
                            if (st.how === 'ended') throw captureEndedError();
                        },
                    });
                },
                attemptCrop: async (plan) => {
                    // The screen that holds the window, cropped to the window. Video only: the window's
                    // own audio starts after the publish as for any window share, on a grant minted now,
                    // close to the click (capture-consent: a window's audio may ride on a live screen share).
                    windowAudioGrantRef.current = options.audio && useNativeAudio ? await mintCaptureGrant(options.sourceId, true) : null;
                    resolveOutcomeRef.current = null;
                    await publishCroppedShare(plan.region, null,
                        { ...options, sourceId: plan.screenSourceId, audio: false, layout: undefined, appAudio: null });
                },
            });
            if (r.kind === 'published') {
                windowVia = r.via;
                windowCropPlan = r.plan;
                return { ok: true };
            }
            if (r.kind === 'give_up') return { ok: false, outcome: reportShareStartError(r.err) };
            // Nothing of the window could be captured: say why, and offer the whole screen.
            stopCropPipeline();
            windowAudioGrantRef.current = null;
            const failedWhy = r.failure.name; // the DOMException type only, like reportShareStartError
            logCallEvent('share_start', { verdict: 'failed', why: failedWhy, kept: false });
            // The whole screen keeps the WINDOW's audio (audioWindowId), not all of the system's.
            const screenShare: ScreenShareOptions | null = r.screenId ? {
                ...options, sourceId: r.screenId, layout: undefined, appAudio: null,
                ...(options.audio && useNativeAudio ? { audioWindowId: options.sourceId } : {}),
            } : null;
            setScreenShareNotice({
                tone: 'warn',
                text: windowCaptureFailedText(r.win, !!screenShare),
                ...(screenShare ? {
                    action: {
                        label: i18n.t('Share the whole screen instead'),
                        run: () => {
                            logCallEvent('share_window_fallback', { from: 'offer_screen', to: 'screen_accepted' });
                            republishShareRef.current?.(screenShare);
                        },
                    },
                } : {}),
            });
            return { ok: false, outcome: 'failed' };
        };
        const tPublish = performance.now();
        let defaultCapturePath = false;
        try {
          if (nativePipe) {
            // The display the person picked in the portal chooser is known now (its rectangle): read ITS refresh rate instead of the primary's.
            const sharedRect = nativePipe.portalStream?.()?.rect ?? null;
            if (sharedRect) {
                mainRefinedByPortal = true;
                try {
                    const refined = parseMainDiagnostics(await Promise.race([
                        window.electronAPI?.getScreenShareDiagnostics?.(options.sourceId, sharedRect) ?? Promise.resolve(null),
                        new Promise<null>(res => setTimeout(() => res(null), 750)),
                    ]));
                    if (refined) updateScreenShareSession(options.sourceId, { main: refined });
                } catch { /* keep what the first query said */ }
            }
            const ns = await publishNativeShare(nativePipe, options);
            sliceCapture = ns.srcSize;
            sliceStartSize = ns.outSize;
          } else if (reusedCapture && !sliceLayout) {
            // The live capture, kept (see where it was cloned): a fresh sender and encoder on the
            // same frames. A failure here is a failed start like any other publish failure; the
            // clone is stopped by handleScreenShareSelect's finally.
            const clone = reusedCapture;
            clone.contentHint = 'motion';
            // Through the portal the kept capture is re-opened only where that is silent, or when the new quality needs
            // more than it was asked for (portalCapturePlan): a changed constraint is a new portal session - a dialog
            // in front of whoever is there on a desktop that does not restore (this is a restart the app makes by
            // itself). The new size and rate are also the new sender's (shareSenderParamOpts, applyScreenShareSenderParams).
            const cloneWant: CaptureAsk = { fps: captureFps, width: captureBox.width, height: captureBox.height };
            if (!portalCap || portalRetuneTouchesCapture({ restoreListed: restoreListedRef.current, asked: portalAskedRef.current, want: cloneWant })) {
                try {
                    await clone.applyConstraints({
                        width: { max: captureBox.width }, height: { max: captureBox.height }, frameRate: { max: captureFps },
                    });
                    if (portalCap) portalAskedRef.current = cloneWant;
                } catch (err) { console.warn('[ScreenShare] re-sizing the kept capture failed, publishing it as it is:', err); }
            }
            const settled = await settleCaptureSize(clone, captureBox);
            logCallEvent('share_clamp', { codec, phase: 'pre', reused: true, how: reusedHow, ...settleEventDetails(settled) });
            try {
                await localParticipant.publishTrack(new LocalVideoTrack(clone, undefined, true), { source: Track.Source.ScreenShare, ...publishOptions });
            } finally { settled.release(); }
            settledStart = settled;
            reuseCloneRef.current = null; // LiveKit owns it now
          } else if (sliceLayout) {
            await publishCroppedShare(sliceLayout, reusedCapture); // (a capture asked for first is the crop's from here)
          } else if (hdrPipe) {
            const pipe = hdrPipe;
            hdrPipelineRef.current = pipe;
            pendingScreenShareRef.current = null; // no getDisplayMedia handshake follows
            sliceCapture = { width: pipe.info.srcWidth, height: pipe.info.srcHeight };
            sliceStartSize = { width: pipe.info.width, height: pipe.info.height };
            cropSourceSizeRef.current = sliceCapture;
            cropOutSizeRef.current = sliceStartSize;
            setShareDisplayAspect(aspectOf(pipe.info.srcWidth, pipe.info.srcHeight));
            pipe.onSourceEnded((reason) => {
                console.info(`[ScreenShare] the HDR capture ended (${reason}) - ending the share`);
                if (reason === 'not_hdr') setScreenShareNotice({ tone: 'info', text: i18n.t('HDR was turned off on the shared screen. Share it again to continue.') });
                stopCropPipeline();
                void localParticipant.setScreenShareEnabled(false).catch(() => { /* already unpublished */ });
            });
            pipe.track.contentHint = 'motion';
            await localParticipant.publishTrack(new LocalVideoTrack(pipe.track, undefined, true), { source: Track.Source.ScreenShare, ...publishOptions });
          } else {
            defaultCapturePath = true;
            resolveOutcomeRef.current = null;
            settledStart = await publishScreenShareSettled(localParticipant, {
                resolution: {
                    width: captureBox.width,
                    height: captureBox.height,
                    frameRate: captureFps,
                },
                // Share audio is NEVER voice-processed (owner rule): the
                // Chromium loopback fallback is asked explicitly for no AEC /
                // NS / AGC rather than trusting display-capture defaults.
                audio: useNativeAudio ? false : (options.audio ? { ...SCREEN_SHARE_AUDIO_CAPTURE } : false),
                // Set at CAPTURE time, not after publishing. WebRTC reads
                // contentHint when it first configures the encoder, so applying
                // it post-publish (which we also still do defensively below)
                // leaves the opening seconds encoded as 'detail' — the
                // still-image profile that trades frame rate for sharpness,
                // exactly backwards for the motion content 90 fps exists for.
                contentHint: 'motion',
            },
                // Everything the SENDER needs, handed to LiveKit up front so its own
                // stored encoding is ours (see buildScreenSharePublishOptions):
                // one full-res layer, the chosen codec, maxFramerate = the
                // requested rate, a generous bitrate ceiling, maintain-framerate.
                //
                // Codec history: this was hard-wired VP9 for "best quality per
                // bit". VP9 is also the codec with no hardware encoder on NVIDIA
                // or AMD, and LiveKit forces it to L1T3 for screen shares — so on
                // most gaming PCs every share was libvpx VP9 in software, the
                // single largest reason 90 fps never materialised. The old note
                // that "H.264 HW encoders fall back to SW at 4K90" may well still
                // hold on some GPUs; that is why the codec is now chosen per
                // machine, overridable, and visible (encoder + HW/SW) in the
                // stream-stats overlay rather than assumed.
                publishOptions,
                // The capture's first real frame is waited for BEFORE anything
                // is published: until then the track reports the constraint box
                // (cap_res 3840x2160 on a 2560x1440 display) and livekit-client
                // sizes the encodings from it (shareFirstFrame.ts). Logged here,
                // before the publish, so a crash during it still leaves the
                // numbers in the perf log's breadcrumbs.
                {
                    onSettled: st => {
                        logCallEvent('share_clamp', { codec, phase: 'pre', ...settleEventDetails(st) });
                        // Through the portal the first frame is the user's answer to the desktop's chooser (it
                        // opens when the first sink attaches, not when getDisplayMedia resolves). None - the
                        // dialog was closed, the track ended - is a cancelled start, not a share that is "not
                        // capturing anything"; publishScreenShareSettled stops the tracks when this throws.
                        if (portalCap && !st.first) throw portalChooserClosedError();
                        // A window capturer that failed permanently right after starting ENDS the track
                        // instead of rejecting: publishing it would be a share of nothing.
                        if (fallbackEligible && st.how === 'ended') throw captureEndedError();
                    },
                    ...(portalCap ? { waitOptions: PORTAL_FIRST_FRAME_WAIT } : {}),
                    // A share that was live was torn down above and this re-acquires the same source: the OS capturer
                    // can still be letting go, and one NotReadableError there used to END the share (utils/shareCaptureRetry.ts).
                    // The grant the failed attempt spent is renewed before each retry.
                    retryDelaysMs: isAdjustment ? CAPTURE_RETRY_DELAYS_MS : [],
                    beforeRetry: async () => {
                        await mintShareGrant(options);
                        pendingScreenShareRef.current = pendingShare(options, useNativeAudio ? false : options.audio);
                    },
                    onRetry: (n, err) => {
                        // The DOMException type only, like reportShareStartError.
                        const errType = String((err as { name?: unknown } | null)?.name ?? 'unknown').slice(0, 40);
                        logCallEvent('share_start', { verdict: 'retry', why: errType, n });
                    },
                },
            );
          }
        } catch (err) {
            pendingScreenShareRef.current = null;
            if (!(fallbackEligible && defaultCapturePath)) return reportShareStartError(err);
            const fb = await runWindowFallback(err);
            if (!fb.ok) return fb.outcome;
        }
        onPublished();
        const tPublished = performance.now();
        // Where a start's time goes, so a "share is slow to start" report can be
        // attributed from the call log instead of re-derived: the codec probe
        // (encodingInfo + main-process diagnostics, ≤ 750 ms), then acquire +
        // publish — the OS capture with the Electron resolve handshake, and the
        // SFU addTrack + SDP negotiation; setScreenShareEnabled owns both.
        // (Starting the capture alongside the probe was tried and measured: no
        // consistent gain — the two contend for the browser process — so the
        // order is unchanged.)
        const ms = (a: number, b: number) => Math.max(0, Math.round(b - a));
        console.info(
            `[ScreenShare] started in ${ms(tStart, tPublished)}ms from selection ` +
            `(codec probe ${ms(tProbeStart, tProbed)}ms, acquire+publish ${ms(tPublish, tPublished)}ms)`
        );
        // share_ref: a short digest of the track SID, so this report and a viewer's
        // can be matched without naming anything (shareRef.ts). '' = unavailable.
        const publishedRef = await resolveShareRef(localParticipant.getTrackPublication(Track.Source.ScreenShare)?.trackSid);
        logCallEvent('share_start', {
            verdict: 'published',
            ms: ms(tStart, tPublished),
            probe_ms: ms(tProbeStart, tProbed),
            publish_ms: ms(tPublish, tPublished),
            res: options.resolution,
            share_ref: publishedRef ?? '',
            // How a window Windows refused was shared after all (windowShareFallback.ts); absent = as asked.
            ...(windowVia === 'safe' ? { via: 'window_safe' } : windowVia === 'monitor_crop' ? { via: 'monitor_crop' } : {}),
        });
        updateScreenShareSession(options.sourceId, { startedAt: performance.now() });
        if (windowVia === 'monitor_crop' && windowCropPlan) {
            setScreenShareNotice({ tone: 'info', text: i18n.tDynamic(MONITOR_CROP_NOTICE) });
            followWindowCrop(options.sourceId, windowCropPlan);
        }

        // H.264 High has no software encoder in Chromium: if the hardware one
        // does not start, the share would sit at 0 fps. Watch the first
        // seconds and, if nothing was encoded, republish the same source as
        // VP8 (never unencrypted — it is an ordinary E2EE republish).
        if (codec === 'h265' && !nativePipeRef.current) {   // a native share's stand-in is H.264 and has its own watchdog
            // H.265 has no software encoder in Chromium either: same watch, and
            // on failure a make-before-break switch to the normal codec.
            const ssSender = (localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track as
                { sender?: RTCRtpSender } | undefined)?.sender;
            if (ssSender) {
                void watchH264HighStart(() => ssSender.getStats()).then(async result => {
                    logCallEvent('share_start_check', { codec: 'h265', verdict: result });
                    if (result !== 'failed') return;
                    const cur = currentShareRef.current;
                    if (!cur || cur.sourceId !== options.sourceId) return;
                    // Nothing ever reached the encoder: the capture, not H.265.
                    const d = await diagnoseShareNoFrames(() => ssSender.getStats());
                    if (d.cause === 'capture') { handleCaptureStall(options, codec, d, 'h265'); return; }
                    markHevcFailed();
                    logCallEvent('share_fallback', { from: 'h265', to: decision.codec, reason: 'no-frames' });
                    wantH264HighRef.current = shareBaseHighRef.current;
                    const holdBudget = noteShareFallback(cur.sourceId, 'hw_encoder_no_frames', 'h265', decision.codec);
                    const swapped = await swapShareCodec(localParticipant as unknown as ShareParticipantLike, decision.codec, cur, {
                        makeTrack: t => new LocalVideoTrack(t, undefined, true),
                        lowerLayer: getShareLowLayerEnabled() && shareHwH264Ref.current,
                        ...(viaPortalRef.current ? { box: captureBoxFor(cur.resolution, decision.codec) } : {}),
                        ...(holdBudget ? { pixelRateBudget: holdBudget } : {}),
                        reason: i18n.t('H.265 encoder produced no frames'),
                        announce: () => announceShareSwap(localParticipant),
                    });
                    if (swapped) announceShareFallback(cur.sourceId, decision.codec, cur.frameRate, liveShareCaptureSize(localParticipant));
                });
            }
        }
        if (h264High && !nativePipeRef.current) {   // a native share's stand-in is Constrained Baseline on purpose: there is no High encoder to check
            const ssSender = (localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track as
                { sender?: RTCRtpSender } | undefined)?.sender;
            if (ssSender) {
                void watchH264HighStart(() => ssSender.getStats()).then(async result => {
                    console.info(`[ScreenShare] H.264 High start check: ${result}`);
                    logCallEvent('share_start_check', { codec: 'h264', profile: 'high', verdict: result });
                    if (result !== 'failed') return;
                    const cur = currentShareRef.current;
                    if (!cur || cur.sourceId !== options.sourceId) return; // share changed meanwhile
                    // The owner's Surround share: no frame ever reached the
                    // encoder, and blaming High cost every later share that
                    // session its hardware encoder. The capture is the problem.
                    const d = await diagnoseShareNoFrames(() => ssSender.getStats());
                    if (d.cause === 'capture') { handleCaptureStall(options, codec, d, 'h264_high'); return; }
                    logCallEvent('share_fallback', { from: 'h264-high', to: 'restart', reason: 'no-frames' });
                    markH264HighFailed();
                    console.warn('[ScreenShare] H.264 High hardware encoder produced no frames — republishing without it');
                    setScreenShareNotice({
                        tone: 'warn',
                        text: i18n.t('The GPU’s H.264 encoder did not start. Restarting the share with the software encoder.'),
                    });
                    // Fresh: a hot swap would keep the High sender that did not start.
                    republishShareRef.current?.({ ...cur }, { fresh: true });
                });
            }
        }

        // Post-publish RTP override: setScreenShareEnabled's resolution option only
        // threads frameRate through getDisplayMedia constraints — it does NOT set the
        // sender's maxFramerate / maxBitrate encoding params. Without this block, the
        // "high" (60fps) preset would renegotiate down to ~15fps at the default bitrate.
        // This mirrors the working pattern from CustomConference.tsx lines 111–146.
        try {
            const ssPub = localParticipant.getTrackPublication(Track.Source.ScreenShare);
            // Screenshares are always tuned for motion (games, video, animated UIs).
            // contentHint='motion' enables VP9 inter-frame prediction and
            // degradationPreference='maintain-framerate' tells the sender to drop
            // RESOLUTION (not framerate) under congestion. The old 'detail' +
            // 'maintain-resolution' combo caused games to render at 6 fps while
            // maintaining a crisp 1080p — exactly backwards for any moving content.
            const ssMsTrack = ssPub?.track?.mediaStreamTrack;
            if (ssMsTrack) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                (ssMsTrack as any).contentHint = 'motion';
            }
            const sender = (ssPub?.track as { sender?: RTCRtpSender } | undefined)?.sender;
            if (sender) {
                // The first real frame's size, when it was seen: getSettings()
                // may still be saying the box (a cropped / HDR share has its own size).
                const realSize = !cropPipelineRef.current && !hdrPipelineRef.current ? settledStart?.first : null;
                const paramOpts = {
                    ...shareSenderParamOpts(codec, options),
                    ...(realSize ? { sourceSize: realSize } : {}),
                };
                // The ceiling published above was sized before any frame existed;
                // now the real size is known, a 'source' share is held to its own
                // pixels' tier (computeSSBitrate) instead of the label's.
                const sizedBitrate = computeSSBitrate(options.resolution, options.frameRate, codec, senderCaptureSize(sender, paramOpts.sourceSize));
                if (sizedBitrate !== maxBitrate) {
                    console.info(`[ScreenShare] 'source' sized by its captured pixels: maxBitrate ${Math.round(maxBitrate / 1e6)} -> ${Math.round(sizedBitrate / 1e5) / 10}Mbps`);
                }
                shareMaxBitrateRef.current = sizedBitrate;
                await applyScreenShareSenderParams(sender, options.frameRate, sizedBitrate, paramOpts);
                // A republish after the app took the hardware encoder away (a codec drift): say what it landed on.
                announceShareFallback(options.sourceId, codec, options.frameRate, senderCaptureSize(sender, paramOpts.sourceSize));
            } else {
                console.warn('[ScreenShare] RTP sender not available — framerate override skipped');
            }
        } catch (err) {
            console.warn('[ScreenShare] setParameters override failed:', err);
        }

        // What the encoder was actually handed, and what it was held to
        // (share_clamp): the record that says whether a share was scaled to fit
        // its codec, and which screen of an ultra-wide display it is.
        try {
            const st = localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack?.getSettings();
            const capSize = sliceCapture ?? (st?.width && st?.height ? { width: st.width, height: st.height } : undefined);
            // What the encoder is really handed: the crop / HDR size, else the
            // first real frame, else whatever the track reports now.
            const sent = sliceStartSize ?? settledStart?.first ?? capSize;
            const plan = planEncode(codec, sent?.width, sent?.height, shareResStepRef.current);
            const capRes = capSize ? `${capSize.width}x${capSize.height}` : '';
            const outRes = plan.width ? `${plan.width}x${plan.height}` : '';
            const layoutKind = cropPipelineRef.current ? 'slice' : 'whole';
            logCallEvent('share_clamp', {
                codec, cap_res: capRes, res: outRes, scale: plan.scale, layout: layoutKind,
                step: shareResStepRef.current, over: plan.overLimit, phase: 'post',
                ...(settledStart ? {
                    ask: fmtSize(settledStart.asked), first_frame: fmtSize(settledStart.first),
                    settle: settledStart.how === 'frame' ? (settledStart.pinned ? 'pinned' : 'ok') : settledStart.how,
                } : {}),
            });
            if (!cropPipelineRef.current && capSize) setShareDisplayAspect(aspectOf(capSize.width, capSize.height));
        } catch { /* diagnostics must never break publishing */ }

        // Black-screen safety net for every share the two watchers above do not
        // cover (they handle H.264 High and H.265 with a codec fallback): if no
        // layer has encoded a frame after 3 s, republish smaller, and say so.
        if (!h264High && codec !== 'h265') {
            const wdSender = (localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track as { sender?: RTCRtpSender } | undefined)?.sender;
            if (wdSender) armEncoderWatchdog(options, codec, wdSender);
        }

        // ── Frame-rate diagnostics ────────────────────────────────────────────
        // "90 fps doesn't actually give 90" has four possible causes and they
        // need completely different fixes, so measure instead of guessing:
        //
        //   capture-bound   actual ≈ display refresh, limitation 'none'
        //                   → the monitor can't produce more frames. Nothing
        //                     downstream can fix it.
        //   cpu-bound       limitation 'cpu' → the encoder can't keep up
        //                     (VP9 software encode at high resolution).
        //   bandwidth-bound limitation 'bandwidth' → GCC is starving it; with
        //                     maintain-framerate this should shrink resolution
        //                     rather than frame rate, so seeing fps drop here
        //                     means the bitrate cap is too low.
        //   throttled       capture below the request with limitation 'none' →
        //                     Chromium's capture CPU cap: next grab no sooner
        //                     than 2 × the last grab's duration, hard-coded
        //                     in Chromium 150 (no switch lifts it — see
        //                     electron/capture-flags.ts). The stream-stats
        //                     overlay's "limited" row names it, and with
        //                     the capture timing log on, measures it.
        //
        // Sampled twice: 4s in (past the initial ramp) and 12s in (steady state).
        try {
            const ssPub = localParticipant.getTrackPublication(Track.Source.ScreenShare);
            const sender = (ssPub?.track as { sender?: RTCRtpSender } | undefined)?.sender;
            if (sender?.getStats) {
                const sample = async (label: string) => {
                    try {
                        const report = await sender.getStats();
                        report.forEach(raw => {
                            const s = raw as ScreenShareSendStats;
                            if (s.type !== 'outbound-rtp' || s.kind !== 'video') return;
                            console.log(
                                `[ScreenShare] ${label}: requested=${options.frameRate}fps ` +
                                `actual=${s.framesPerSecond ?? '?'}fps ` +
                                `${s.frameWidth ?? '?'}x${s.frameHeight ?? '?'} ` +
                                `limitedBy=${s.qualityLimitationReason ?? '?'} ` +
                                `encoder=${s.encoderImplementation ?? '?'} ` +
                                `bitrateCap=${Math.round(maxBitrate / 1000)}kbps`
                            );
                        });
                    } catch { /* track may have ended — diagnostics only */ }
                };
                setTimeout(() => void sample('4s'), 4000);
                setTimeout(() => void sample('12s'), 12000);
            }
        } catch { /* diagnostics must never break publishing */ }

        if (useNativeAudio) {
            try {
                await startNativeWindowAudio(nativeMode, audioSourceId, options.appAudio?.handle);
            } catch (err) {
                console.error('[ScreenShare] startNativeWindowAudio threw unexpectedly:', err);
                logShareAudio({ step: 'failed', reason: 'error' });
                setScreenShareNotice({
                    tone: 'warn',
                    text: i18n.t('Screen share is active but audio capture failed. Video is still being shared.'),
                });
            }
        }

        // Record the active share so Change Source / Adjust Quality have the
        // sourceId + current quality long after the Electron handshake ref is nulled.
        const recorded: ScreenShareOptions = {
            sourceId:   options.sourceId,
            resolution: options.resolution,
            frameRate:  options.frameRate,
            audio:      options.audio,
            appAudio:   options.appAudio,
            layout:     sliceLayout ?? undefined,
            ...(options.audioWindowId ? { audioWindowId: options.audioWindowId } : {}),
        };
        currentShareRef.current = recorded;
        setCurrentShare(recorded);
        callMediaCarry.noteShare(recorded, localParticipant.getTrackPublication(Track.Source.ScreenShare)?.trackSid ?? null);
        return 'published';
    };
    React.useEffect(() => {
        republishShareRef.current = (o: ScreenShareOptions, opts?: { fresh?: boolean }) => { void handleScreenShareSelect(o, opts); };
    });
    // The last live share, kept after it ends so a capture that stopped by itself can be started again
    // (utils/mediaSelfStop.ts planShareAutoRestart). The user's own stop clears it (toggleScreenshare).
    const lastLiveShareRef = React.useRef<ScreenShareOptions | null>(null);
    React.useEffect(() => { if (currentShare) lastLiveShareRef.current = currentShare; }, [currentShare]);
    React.useEffect(() => {
        registerShareRestarter({
            sourceId: () => lastLiveShareRef.current?.sourceId ?? null,
            restart: () => { const o = lastLiveShareRef.current; if (o) republishShareRef.current?.({ ...o }, { fresh: true }); },
        });
        return () => registerShareRestarter(null);
    }, []);

    // GPU process crash during a NATIVE share: restart only the stand-in (utils/nativeShareRecovery.ts). The republish is the same one a
    // source change uses; the host re-opens the picked source by id, so no picker. Not a native share = false = the generic report-only step.
    React.useEffect(() => registerNativeShareRecovery(() => {
        const cur = currentShareRef.current;
        if (!nativePipeRef.current || !cur || !republishShareRef.current) return false;
        republishShareRef.current({ ...cur }, { fresh: true });
        return true;
    }), []);

    // GPU process crash left a CHROMIUM share on the CPU encoder: on Next, move it to the host's NVENC (utils/nativeShareRecovery.ts).
    React.useEffect(() => registerChromiumToNative({
        availability: () => {
            const cur = currentShareRef.current;
            if (nativePipeRef.current || !cur || !republishShareRef.current) return 'none';
            if (!(window.electronAPI?.platform === 'windows' && window.electronAPI?.isRustHost === true)) return 'none';
            if (!nextNativeShareProven() || nativeShareHeldOff() || nativeFailedRef.current) return 'none';
            return nextNativeShareExplicitlyOff() ? 'offer' : 'auto';
        },
        run: () => {
            const cur = currentShareRef.current;
            if (nativePipeRef.current || !cur || !republishShareRef.current) return false;
            republishShareRef.current({ ...cur }, { fresh: true });
            return true;
        },
    }), []);

    React.useEffect(() => { adjustScreenShareQualityRef.current = adjustScreenShareQuality; });

    const toggleDeafen = () => {
        if (!localParticipant) return;
        const newState = !isLocalDeafened;
        if (newState) {
            // While server-muted the track is down regardless of the user, so
            // "was I muted" is their own choice, not the track.
            wasMutedBeforeDeafenRef.current = serverMuteGate && metadataServerMuted(localParticipant.metadata)
                ? serverMuteGate.isSelfMuted()
                : !localParticipant.isMicrophoneEnabled;
        }
        setLocalDeafened(newState);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
        let meta: any = {};
        try { if (localParticipant.metadata) meta = JSON.parse(localParticipant.metadata); } catch { /* malformed or missing JSON is treated as absent */ }
        meta.deafened = newState;
        // Same as the avatar sync above — swallow SignalRequestError timeouts.
        // Remote-participant deafened icon may be out of date for a few seconds
        // until the next toggle, but that's preferable to a console error spam.
        localParticipant.setMetadata(JSON.stringify(meta)).catch(() => { /* cosmetic */ });
        playSound(newState ? 'deafen' : 'undeafen', soundsPrefs());
    };

    // A deafen pressed while joining is local state above; tell the room too
    // (the deafened icon others see), once. Self-healing on metadataKey: the
    // avatar sync writes the same blob at mount, and whichever write lands
    // second wins — re-run until `deafened` sticks or the user undeafens.
    const joinDeafenPendingRef = React.useRef(!!initialDeafened);
    React.useEffect(() => {
        if (!joinDeafenPendingRef.current || !localParticipant) return;
        if (!localDeafened) { joinDeafenPendingRef.current = false; return; }
        let meta: Record<string, unknown> = {};
        try { if (localParticipant.metadata) meta = JSON.parse(localParticipant.metadata); } catch { /* corrupt blob — rewrite */ }
        if (meta.deafened === true) { joinDeafenPendingRef.current = false; return; }
        meta.deafened = true;
        localParticipant.setMetadata(JSON.stringify(meta)).catch(() => { /* cosmetic */ });
    }, [localParticipant, localDeafened, metadataKey]);

    React.useEffect(() => {
        if (!localParticipant) return;
        if (isLocalDeafened) {
            if (localParticipant.isMicrophoneEnabled) localParticipant.setMicrophoneEnabled(false);
        } else {
            // canPublishMicrophone: a listen-only member (CONNECT without SPEAK)
            // joined with the mic off on purpose; this effect runs on mount for
            // everyone and must not try to switch it on.
            if (!wasMutedBeforeDeafenRef.current && !localParticipant.isMicrophoneEnabled && canPublishMicrophone(localParticipant)) {
                localParticipant.setMicrophoneEnabled(true).catch(() => {});
            }
        }
    }, [isLocalDeafened, localParticipant]);

    // ── Voice processor (noise suppression, volume normalization, voice gate) ──
    // The processor itself is no longer owned here — it's created and attached
    // by CallPane's MicProcessorBridge the moment the mic publication exists
    // (see voiceProcessorManager.ts's doc comment for why: this component gets
    // unmounted and remounted mid-call whenever the call portal target moves,
    // e.g. navigating between servers, and destroying/rebuilding the processor
    // on every one of those remounts was a second source of "no NS" windows on
    // top of the join-time one). This effect's only remaining job is to push
    // live settings changes into whatever processor already exists.
    const liveProcessorKey = voice ? liveProcessorSettingsKey(voice.settings) : null;
    React.useEffect(() => {
        if (!voice) return;
        voiceProcessorManager.updateSettings(voice.settings);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- liveProcessorKey (voiceChain.ts) is the exact set of settings the processor reads, so only real changes push; voice itself is a new object every render
    }, [liveProcessorKey]);

    // Derive the mic track SID — still needed below by the mic-health watchdog
    // and RTP-priority-pin effects, which operate on the published track
    // itself rather than the voice processor.
    const micTrackSid = localParticipant
        ?.getTrackPublication(Track.Source.Microphone)?.trackSid ?? null;

    // ── Mic health watchdog ───────────────────────────────────────────────────
    // Covers the restart paths we don't initiate. LiveKit restarts the local mic
    // by itself on reconnect-republish, on device-ended, and on permission
    // regrant, and those paths rebuild getUserMedia constraints from a narrower
    // set than the one we published with:
    //
    //     streamConstraints.audio = deviceId ? { deviceId, ...otherConstraints } : true
    //
    // where `otherConstraints` comes from whatever that particular call site
    // passed. LiveKit's own device-ended recovery passes only {deviceId:'default'},
    // so our noiseSuppression/autoGainControl:false (and the echoCancellation
    // setting) silently revert to Chromium's defaults — browser NS+AGC stacked
    // on top of RNNoise and the gate, which is how a working mic turns
    // quiet-then-gated after an unplug rather than simply carrying on.
    //
    // Re-asserting on TrackEvent.Restarted catches every one of those paths
    // without having to enumerate them. NOT with applyConstraints: measured on
    // Chromium 153 it records the constraint and changes neither getSettings()
    // nor the audio for these three flags (which made this handler a silent
    // no-op). micDeviceSync.applyCapture compares what the capture REPORTS with
    // what is wanted and re-opens it only when they differ.
    React.useEffect(() => {
        if (!localParticipant || !micTrackSid) return;
        const micTrack = localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
        if (!(micTrack instanceof LocalAudioTrack)) return;

        // What the capture device delivers (rate, channels, the browser flags it got, device kind), for reports.
        logMicCapture(readCaptureTrack(micTrack as unknown as MicTrackLike) as (RawCaptureTrackLike & { label?: string }) | null);
        const onRestarted = () => {
            // A restart opens a new capture (device switch, recovery): log what that one delivers.
            logMicCapture(readCaptureTrack(micTrack as unknown as MicTrackLike) as (RawCaptureTrackLike & { label?: string }) | null);
            // Checked on the RAW capture track (readCaptureTrack inside the
            // follower), not `micTrack.mediaStreamTrack`: with the voice
            // processor attached that getter is the processor's WebAudio
            // output, where these flags mean nothing.
            void micSyncRef.current?.applyCapture();
            // A restart (ours or LiveKit's) swaps the capture track; keep the
            // follower listening for ended/mute on the new one.
            micSyncRef.current?.watchCapture();
            // ...and check it reopened the device the user picked: LiveKit's
            // own ended-recovery reopens `{deviceId:'default'}` regardless of
            // the pick, which used to leave the call there for good.
            micSyncRef.current?.verify();
        };
        micSyncRef.current?.watchCapture();
        // A new mic publication — the join, or a reconnect's republish: check
        // it is on the picked device (a stale stored id makes the join's
        // {exact} fail and livekit-client fall back to the default).
        micSyncRef.current?.verify();
        // ...and that it carries the CURRENT echo-cancellation setting: a mic
        // first published after a mid-call toggle (joined muted, unmuted later)
        // is opened from the Room's defaults. A no-op when it already does.
        void micSyncRef.current?.applyCapture();

        // LiveKit probes for digital silence right after a track is created or
        // restarted and emits this when it finds it — i.e. the device opened
        // successfully but is producing nothing, the exact failure that used to
        // require an app reload. One re-acquire attempt per track; if that
        // doesn't fix it we say so rather than looping.
        let recovered = false;
        const onSilence = () => {
            if (recovered) return;
            recovered = true;
            console.warn('[Mic] captured track is silent — re-acquiring');
            void micSyncRef.current?.sync('silence');
        };

        micTrack.on(TrackEvent.Restarted, onRestarted);
        micTrack.on(TrackEvent.AudioSilenceDetected, onSilence);
        return () => {
            micTrack.off(TrackEvent.Restarted, onRestarted);
            micTrack.off(TrackEvent.AudioSilenceDetected, onSilence);
        };
    }, [localParticipant, micTrackSid]);

    // ── Keep the screen-share encoder overrides attached ──────────────────────
    // They live on the RTCRtpSender, and LiveKit builds a new one every time it
    // republishes — which republishAllTracks() does for the screen share on
    // every reconnect. Re-applying whenever the publication's sid changes means
    // a network blip can't silently demote a 90 fps share back to WebRTC's
    // defaults. No-ops when the parameters already match.
    // STATE driven by LocalTrack{,Un}Published, not a render-time read: a
    // republish of our own track (H.265 switch, reconnect) causes no re-render,
    // and every effect below keyed on it stayed bound to the dead sender
    // (report dfda9c13) — see hooks/useLocalPublicationSid.ts.
    const ssTrackSid = useLocalPublicationSid(localParticipant, Track.Source.ScreenShare);
    React.useEffect(() => {
        if (!localParticipant || !ssTrackSid) return;
        // A native (hardware) share's track is a stand-in the encoder never sees: its sender is tuned once, by the pipeline.
        if (nativePipeRef.current) return;
        const share = currentShareRef.current;
        if (!share) return;
        const ssPub = localParticipant.getTrackPublication(Track.Source.ScreenShare);
        const sender = (ssPub?.track as { sender?: RTCRtpSender } | undefined)?.sender;
        if (!sender) return;
        const msTrack = ssPub?.track?.mediaStreamTrack;
        if (msTrack) msTrack.contentHint = 'motion';
        void applyScreenShareSenderParams(
            sender,
            share.frameRate,
            computeSSBitrate(share.resolution, share.frameRate, asScreenShareCodec(ssPub?.track?.codec), senderCaptureSize(sender)),
            {
                codec: asScreenShareCodec(ssPub?.track?.codec),
                // The portal's capture is the share's maximum, not the chosen size: the sender scales it.
                ...(viaPortalRef.current && !cropPipelineRef.current && !hdrPipelineRef.current
                    ? { box: captureBoxFor(share.resolution, asScreenShareCodec(ssPub?.track?.codec) ?? 'vp8') } : {}),
            },
        ).catch(err => console.warn('[ScreenShare] re-applying sender params failed:', err));
    }, [localParticipant, ssTrackSid]);

    // Lighter copy for viewers (shareLowLayer.ts): only when the share was
    // published with it (setting ON + hardware encoder); the gate keeps it OFF
    // unless enough viewers (≥ 1 on a heavy share, ≥ 2 otherwise —
    // shareIsHeavy), a verified hardware encoder, and no cost to the
    // sharer — and latches it off for the rest of the share on the first sign
    // of one. Re-installed for each new share publication.
    const shareViewersRef = React.useRef(0);
    const shareViewerCount = localShareViewers.length;
    React.useEffect(() => { shareViewersRef.current = shareViewerCount; }, [shareViewerCount]);
    const gameRunningRef = React.useRef(false);
    React.useEffect(() => {
        const api = window.electronAPI;
        const offA = api?.onGameDetected?.(() => { gameRunningRef.current = true; });
        const offB = api?.onGameStopped?.(() => { gameRunningRef.current = false; });
        return () => { try { offA?.(); offB?.(); } catch { /* gone */ } };
    }, []);
    React.useEffect(() => {
        const nativePipe = nativePipeRef.current;
        if (!localParticipant || !ssTrackSid || (nativePipe && !nativePipe.lowerLayer)) return;
        const track = localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track as unknown as ShareTrackLike | undefined;
        const share = currentShareRef.current;
        if (!track || !share) return;
        return installShareLowLayerControl(track, {
            settingOn: getShareLowLayerEnabled,
            viewers: () => shareViewersRef.current,
            gameRunning: () => gameRunningRef.current,
            targetFps: share.frameRate,
            onChange: (allow, reason) => logCallEvent('share_low_layer', { on: allow, reason, viewers: shareViewersRef.current }),
            // Linux hardware share: same gate, the helper runs the copy (nativeSharePipeline.ts).
            ...(nativePipe ? { native: {
                facts: () => { const f = nativePipe.lowLayerFacts(); return { hardware: f.hardware, topShort: f.topShort, topEncodeMs: f.encodeMs, blocked: f.blocked }; },
                setLow: (on: boolean) => nativePipe.setLowLayer(on),
            } } : {}),
        });
    }, [localParticipant, ssTrackSid]);

    // What the share does when Cipherline goes to the background
    // (utils/shareBackgroundProbe.ts): capture and send rates before vs. after,
    // whether the page was told it is hidden, and — with the capture timing
    // log on — Chromium's grab time / timer interval / 0 Hz ratio, as one
    // `share_background` call event per background episode. Owner report
    // 2026-10-11: "fps tanks to 1–2 when Cipherline is not focused". Nothing
    // is polled while the window is in the foreground. Keyed on the
    // currentShare STATE as well as the publication: handleScreenShareSelect
    // records the share only after its post-publish awaits, so on a fresh
    // share the publication re-render usually comes first (the ref would
    // still be null, or the previous source's options).
    React.useEffect(() => {
        if (!localParticipant || !ssTrackSid) return;
        const share = currentShare;
        const sender = (localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track as { sender?: RTCRtpSender } | undefined)?.sender;
        if (!share || !sender) return;
        const api = window.electronAPI;
        const probe = new ShareBackgroundProbe({
            getStats: () => sender.getStats(),
            getTiming: api?.getScreenCaptureTiming
                ? async frames => parseCaptureTiming(await api.getScreenCaptureTiming!(frames))
                : undefined,
            getForeground: () => fetchForegroundDiag(share.sourceId),
            docHidden: () => document.hidden,
            targetFps: share.frameRate,
            report: r => {
                console.info(`[ScreenShare] background (${r.cause}): sent ${r.before.sent ?? '?'} → ${r.after.sent ?? '?'} fps, ` +
                    `capture ${r.before.capture ?? '?'} → ${r.after.capture ?? '?'} fps, page hidden=${r.docHidden}, verdict=${r.verdict}`);
                // NaN = not measured: the log drops non-finite values.
                // 11 keys at most (the log keeps one slot for `repeat`): the fg_*
                // trio, what had the screen (foregroundInfo.ts), took the slots
                // of doc_hidden / target_fps / unchanged_pct - see
                // shareBackgroundProbe.ts. '' = unknown: the log drops it.
                const fgLog = foregroundLogFields(r.fg ?? null);
                logCallEvent('share_background', {
                    cause: r.cause,
                    verdict: r.verdict,
                    fg_state: fgLog.fg_state,
                    fg_exe: fgLog.fg_exe,
                    fg_cover: fgLog.fg_cover,
                    capture_before: r.before.capture ?? NaN,
                    sent_before: r.before.sent ?? NaN,
                    capture_after: r.after.capture ?? NaN,
                    sent_after: r.after.sent ?? NaN,
                    grab_ms: r.timing?.captureMs ?? NaN,
                    interval_ms: r.timing?.intervalMs ?? NaN,
                });
            },
        });
        // Shared while already in the background (picker → alt-tab): start there.
        if (isWindowBackground()) probe.setBackground(true, document.hidden ? 'hidden' : 'blur');
        const off = subscribeWindowBackground((bg, cause) => probe.setBackground(bg, cause));
        return () => { off(); probe.dispose(); };
    }, [localParticipant, ssTrackSid, currentShare]);

    // Codec drift (utils/shareCodecDrift.ts): the share's sender silently
    // switched to another codec than the one it was PUBLISHED with - libwebrtc's
    // encoder fallback when a hardware encoder fails to (re)open - and the SFU
    // forwards nothing of it to anyone (report e951243d: H.265 published, VP8
    // sent after a source swap; the owner, watching, got 0 kbps). Mark the
    // published codec failed for the session and republish, once per source per
    // cooldown, so the codec decision picks something that really encodes.
    React.useEffect(() => {
        if (!localParticipant || !ssTrackSid) return;
        const share = currentShare;
        const track = localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track as
            { sender?: RTCRtpSender; codec?: string } | undefined;
        const sender = track?.sender;
        const published = asScreenShareCodec(track?.codec) ?? shareParamsCtxRef.current?.codec;
        if (!share || !sender || !published) return;
        shareDriftRef.current = false;
        let encoderKey = '';
        const watch = new ShareCodecDriftWatch({
            getStats: () => sender.getStats(),
            published,
            // What the sender REALLY encodes (codec, implementation, hardware, top layer size), logged when it
            // changes - a silent hardware -> software swap shows in a report without reading every share_fps row.
            onSample: sent => {
                if (sent.codecs.length === 0) return;
                // A hardware encoder lost to a GPU process crash does not come back in this page: offer the restart (gpuRecovery.ts).
                noteShareEncoderForGpuLoss(nativePipeRef.current ? null : sent.hardware);   // a native share's stand-in is always software: never judged
                // Every sample, not only on a change: a reconnect hands LiveKit a NEW sender with the same
                // encoder key, and a software encoder must keep libwebrtc's CPU adaptation on that one too
                // (screenShare.noteShareEncoder).
                void noteShareEncoder(sender, { hardware: sent.hardware, encoder: sent.encoder }).then(changed => {
                    if (changed) logCallEvent('share_degradation', { to: 'maintain-framerate', why: 'software_encoder', enc: sent.encoder ?? '' });
                });
                const key = sentEncoderKey(published, sent);
                if (key === encoderKey) return;
                encoderKey = key;
                logCallEvent('share_encoder', {
                    published, sent: [...sent.codecs].sort().join('+'), enc: sent.encoder ?? '',
                    hw: sent.hardware ?? 'unknown', layers: sent.layers, res: sent.topRes ?? '',
                });
            },
            onDrift: d => {
                const cur = currentShareRef.current;
                if (!cur || cur.sourceId !== share.sourceId) return;
                shareDriftRef.current = true;
                const now = performance.now();
                // Per source AND published codec: a second drift of a DIFFERENT codec (H.265 -> High -> ...) is
                // republished too, instead of leaving viewers on nothing (shareCodecDrift.driftRepublishAllowed).
                const retry = driftRepublishAllowed(driftRepublishRef.current, cur.sourceId, published, now, DRIFT_REPUBLISH_COOLDOWN_MS);
                const high = published === 'h264' && wantH264HighRef.current;
                logCallEvent('share_codec_drift', {
                    published, sent: d.sent, layers: d.layers, enc: d.encoder ?? '',
                    profile: high ? 'high' : 'none', action: retry ? 'republish' : 'none',
                });
                // The encoder that failed is not chosen again this session.
                if (published === 'h265') markHevcFailed();
                else if (high) markH264HighFailed();
                if (!retry) {
                    setScreenShareNotice({ tone: 'warn', text: i18n.t('Your graphics card’s video encoder keeps failing, so viewers may not see your screen. Try a lower resolution or frame rate, or another codec in Settings → Advanced.') });
                    return;
                }
                driftRepublishRef.current = { sourceId: cur.sourceId, at: now, codec: published };
                // The republish's codec decision may land on software: then its sender holds the frame rate and
                // the post-publish step says so (announceShareFallback).
                if (published === 'h265' || high) shareFallbackHoldRef.current = { sourceId: cur.sourceId, cause: 'hw_encoder_failed', from: published };
                setScreenShareNotice({ tone: 'warn', text: codecDriftNotice(published) });
                republishShareRef.current?.({ ...cur }, { fresh: true });
            },
        });
        void watch.start();
        return () => watch.dispose();
    }, [localParticipant, ssTrackSid, currentShare]);

    // Camera codec drift (utils/shareCodecDrift.ts, cameraPublish.handleCameraDrift):
    // the same silent libwebrtc encoder fallback as the share's - a hardware
    // H.264 / H.265 camera encoder that fails to (re)open makes the sender send
    // VP8 while the SFU forwards only the published codec, so viewers get a
    // blank tile. Mark the codec failed, republish the camera FRESH (a new
    // sender), once per cooldown. Stands down while the camera is muted or a
    // deliberate republish is in flight. Software (VP8) cameras are not watched.
    const camTrackSid = useLocalPublicationSid(localParticipant, Track.Source.Camera);
    React.useEffect(() => {
        if (!localParticipant || !camTrackSid) return;
        const lp = localParticipant;
        const pub = lp.getTrackPublication(Track.Source.Camera);
        const track = pub?.track as
            { sender?: RTCRtpSender; publishOptions?: { videoCodec?: string }; isMuted?: boolean } | undefined;
        const sender = track?.sender;
        const published = asCameraCodec(track?.publishOptions?.videoCodec);
        if (!pub || !track || !sender || published === 'vp8') return;
        const watch = new CodecDriftWatch({
            getStats: () => sender.getStats(),
            published,
            paused: () => !!pub.isMuted || !!track.isMuted || isCameraRepublishing(lp),
            onDrift: d => {
                void handleCameraDrift(
                    asCameraParticipant(lp), asCameraTrack(track as unknown as LocalVideoTrack)!, d,
                    cameraDriftGateRef.current, cameraStartOptions(), performance.now(),
                    text => setScreenShareNotice({ tone: 'warn', text }),
                ).catch(err => console.warn('[Camera] codec drift recovery failed:', err));
            },
        });
        void watch.start();
        return () => watch.dispose();
    }, [localParticipant, camTrackSid, cameraStartOptions]);

    // Software camera + software share on Linux: hold the camera's top layer to 720p30 while the share is live and
    // put it back after (utils/cameraShareCap.ts). A sender parameter only; never for an explicit camera quality.
    React.useEffect(() => {
        if (!localParticipant) return;
        const camSender = (localParticipant.getTrackPublication(Track.Source.Camera)?.track as { sender?: RTCRtpSender } | undefined)?.sender;
        if (!camSender) return;
        const camState = getCameraPublishState();
        const plan = cameraShareCapPlan({
            platform: window.electronAPI?.platform,
            shareLive: !!ssTrackSid,
            shareSoftware: !liveShareIsHardware(),
            cameraLive: true,
            cameraSoftware: camState ? camState.codec.hardware === false : null,
            tier: getCameraQualityTier(),
            nativeShare: !!nativePipeRef.current,
        });
        let cancelled = false;
        void applyCameraShareCap(camSender, plan).then(did => {
            if (!cancelled && did !== 'none') logCallEvent('camera_share_cap', { to: did, height: plan?.maxHeight ?? 0, fps: plan?.maxFps ?? 0 });
        }).catch(() => { /* the sender went away with the camera */ });
        return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [localParticipant, ssTrackSid, camTrackSid]);

    // Frame-rate instrumentation (utils/shareHealth.ts): one `share_fps` call
    // event every ~10 s while sharing, and one 2 s after Cipherline gains or
    // loses focus - capture / source / encode / send rates, the encoder's limit
    // reason, which encoder and whether it is hardware, plus the window's focus
    // and visibility. Owner report 2026-10-13 (1 fps in a game, 50-60 when
    // focused, at 90 requested): the next test says which limit it hits.
    React.useEffect(() => {
        if (!localParticipant || !ssTrackSid) return;
        // Native (hardware) share: the sender carries a stand-in track, so its stats say nothing about the real encode. Report the helper's
        // own numbers instead (encoder name, encoded fps, resolution), and skip the sender-stats watchers below.
        const nat = nativePipeRef.current;
        if (nat) {
            const t = setInterval(() => {
                const st = nat.liveStats();
                logCallEvent('native_share_stats', { encoder: st.encoder, enc_fps: st.fps, eff_fps: st.effFps, w: st.width, h: st.height, kbps: st.kbps, dropped: st.dropped, enc_ms_p95: st.encMsP95, ...(st.nv !== undefined ? { nv: st.nv } : {}), ...(st.backend ? { backend: st.backend } : {}),
                    ...(st.flow ? { flow_max_out: st.flow.maxOut, flow_held: st.flow.heldFlow, peak_held: st.flow.heldPeak, flow_resets: st.flow.resets, limiter_drops: st.flow.limiterDrops } : {}) });
            }, 10_000);
            return () => clearInterval(t);
        }
        const share = currentShare;
        const track = localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track as
            { sender?: RTCRtpSender; mediaStreamTrack?: MediaStreamTrack } | undefined;
        const sender = track?.sender;
        if (!share || !sender) return;
        const num = (v: unknown): number => (typeof v === 'number' ? v : NaN);
        // A CB share that ran in software on a machine with a hardware High encoder is switched to it
        // (shareSoftwareGuard.ts); it never changes the user's resolution or frame rate.
        const swCtx = shareSoftwareCtxRef.current;
        const swGuard = swCtx && swCtx.sourceId === share.sourceId && !nativePipeRef.current   // a native share's stand-in is software on purpose (it carries no picture)
            ? new ShareSoftwareGuard({ ...swCtx.ctx, targetFps: share.frameRate })
            : null;
        const captureBound = new CaptureBoundWatch();
        // The encoder cannot keep up with this setting (shareEncoderOverload.ts):
        // measured on the TOP layer, said once per setting, never acted on without a click.
        if (!overloadRef.current || overloadRef.current.sourceId !== share.sourceId) {
            overloadRef.current = { sourceId: share.sourceId, watch: new EncoderOverloadWatch() };
        }
        const overload = overloadRef.current.watch;
        overload.restart(performance.now());
        // A game in front starves the share (shareGameStarve.ts): the capture collapses, or the
        // encoder drops frames the capture delivered, with libwebrtc saying nothing. Windows only
        // in practice (it needs foregroundInfo); never acted on without a click.
        if (!starveRef.current || starveRef.current.sourceId !== share.sourceId) {
            starveRef.current = { sourceId: share.sourceId, watch: new GameStarveWatch() };
        }
        const starve = starveRef.current.watch;
        starve.restart(performance.now());
        let captureBoundSaid = false;
        const keepAliveGate = new KeepAliveGate();
        let keepAliveFails = 0;
        const onStarved = (v: StarveVerdict) => {
            void (async () => {
                try { await loadGamingVideoMode(); } catch { /* the setting is simply unknown */ }
                const cur = currentShareRef.current;
                if (!cur || cur.sourceId !== share.sourceId) return;
                // The "While gaming" boost: only offered turned on if it is available, off, and the user has not said no to that offer.
                const snap = getGamingVideoSnapshot();
                const boost: BoostState = !snap.available ? 'na' : snap.enabled ? 'on'
                    : canOfferGamingBoost({ state: readGamingBoostOffer(), now: Date.now(), modeOn: false, shownThisCall: false }) ? 'off' : 'na';
                const pub = localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track as
                    { codec?: string; mediaStreamTrack?: MediaStreamTrack } | undefined;
                const st = pub?.mediaStreamTrack?.getSettings?.();
                const plan = planStarveOffer({
                    verdict: v, boost,
                    setting: { resolution: cur.resolution, frameRate: cur.frameRate },
                    codec: asScreenShareCodec(pub?.codec) ?? shareParamsCtxRef.current?.codec ?? 'h264',
                    source: cropOutSizeRef.current ?? (st?.width && st?.height ? { width: st.width, height: st.height } : null),
                    maxFps: maxShareFpsFor(cur.sourceId, cur.resolution),
                });
                logCallEvent('share_game_starve', starveEventDetail(plan ? 'shown' : 'none', v, plan, boost));
                if (!plan) return;
                if (!acquireCallOfferSlot(OVERLOAD_OFFER_SLOT)) return; // `suppressed` should have held this back
                const sug = plan.suggestion;
                setOverloadOffer({
                    title: plan.title, body: plan.body, acceptLabel: plan.acceptLabel, dismissLabel: plan.dismissLabel,
                    sizeChange: plan.sizeChange,
                    ...(plan.action === 'tip' ? {} : {
                        onSwitch: () => {
                            logCallEvent('share_game_starve', starveEventDetail('accepted', v, plan, boost));
                            closeOverloadOffer();
                            if (plan.action === 'lower' && sug) {
                                void adjustScreenShareQualityRef.current?.(sug.resolution, sug.frameRate as ScreenShareOptions['frameRate']);
                            } else if (plan.action === 'boost') {
                                writeGamingBoostOffer(answerGamingBoostOffer(readGamingBoostOffer(), 'turn-on', Date.now()));
                                void setGamingVideoMode(true)
                                    .then(after => {
                                        const restart = gamingVideoRestartCopy(true, after.restartPending);
                                        if (restart) setScreenShareNotice({ tone: 'info', text: restart });
                                    })
                                    .catch(() => setScreenShareNotice({ tone: 'warn', text: i18n.t('Couldn’t turn that on. It is in Settings → Voice & Video.') }));
                            }
                        },
                    }),
                    onDismiss: () => {
                        starve.dismiss(v.key);
                        if (plan.action === 'boost') writeGamingBoostOffer(answerGamingBoostOffer(readGamingBoostOffer(), 'not-now', Date.now()));
                        logCallEvent('share_game_starve', starveEventDetail('dismissed', v, plan, boost));
                        closeOverloadOffer();
                    },
                });
            })().catch(() => { /* the share ended mid-offer */ });
        };
        const onOverload = (v: OverloadVerdict) => {
            const cur = currentShareRef.current;
            if (!cur || cur.sourceId !== share.sourceId) return;
            const pub = localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track as
                { codec?: string; mediaStreamTrack?: MediaStreamTrack } | undefined;
            const codec = asScreenShareCodec(pub?.codec) ?? shareParamsCtxRef.current?.codec ?? 'h264';
            const st = pub?.mediaStreamTrack?.getSettings?.();
            const size = cropOutSizeRef.current ?? (st?.width && st?.height ? { width: st.width, height: st.height } : null);
            const setting = { resolution: cur.resolution, frameRate: cur.frameRate };
            const fit = suggestionInputs(v.evidence);
            const sug = size ? suggestSetting({
                current: setting, codec, source: size, maxFps: maxShareFpsFor(cur.sourceId, cur.resolution),
                budgetTop: fit.budgetTop, srcFpsCap: fit.srcFpsCap,
            }) : null;
            logCallEvent('share_encoder_overload', overloadEventDetail(sug ? 'shown' : 'none', v.key, v.evidence, sug));
            if (!sug || !size) return;
            const curOpt = resolveOption(setting, codec, size, fit.srcFpsCap);
            if (!acquireCallOfferSlot(OVERLOAD_OFFER_SLOT)) return; // `suppressed` below should have held this back
            setOverloadOffer({
                current: shortOption(curOpt),
                suggested: shortOption(sug),
                sizeChange: sizeChange(curOpt, sug),
                onSwitch: () => {
                    logCallEvent('share_encoder_overload', overloadEventDetail('accepted', v.key, v.evidence, sug));
                    closeOverloadOffer();
                    void adjustScreenShareQualityRef.current?.(sug.resolution, sug.frameRate as ScreenShareOptions['frameRate']);
                },
                onDismiss: () => {
                    overload.dismiss(v.key);
                    logCallEvent('share_encoder_overload', overloadEventDetail('dismissed', v.key, v.evidence, sug));
                    closeOverloadOffer();
                },
            });
        };
        // Window-share starvation (windowShareStarve.ts): the sharer's notice + viewers' flag.
        const isWindowShare = share.sourceId.startsWith('window:') && window.electronAPI?.platform === 'windows';
        let windowIdleOn = false;
        let windowIdleBusy = false;
        let idlePrev: ShareFpsSnapshot | null = null;
        const setIdleAttr = (on: boolean) => {
            void (localParticipant as unknown as { setAttributes?: (a: Record<string, string>) => Promise<unknown> })
                .setAttributes?.({ [SHARE_IDLE_ATTR]: on ? '1' : '' })?.catch?.(() => { /* cosmetic */ });
        };
        const clearWindowIdle = (why: 'recovered' | 'ended') => {
            if (!windowIdleOn) return;
            windowIdleOn = false;
            idlePrev = null;
            setIdleAttr(false);
            logCallEvent('share_window_starve', { phase: 'cleared', why });
        };
        const onWindowStarved = (fg: ForegroundDiag | null) => {
            if (windowIdleOn || windowIdleBusy) return;
            windowIdleBusy = true;
            void (async () => {
                try {
                    const geo = parseWindowGeometry(await window.electronAPI?.getWindowShareGeometry?.(share.sourceId));
                    const plan = planWindowStarve(geo);
                    const cur = currentShareRef.current;
                    if (!alive || !cur || cur.sourceId !== share.sourceId) return;
                    windowIdleOn = true;
                    idlePrev = null;
                    setIdleAttr(true);
                    logCallEvent('share_window_starve', windowStarveEventDetails('shown', plan, fullscreenClassInFront(fg)));
                    const screenId = plan.offerScreenId;
                    setScreenShareNotice({
                        tone: 'warn',
                        text: i18n.tDynamic(WINDOW_STARVE_SHARER_TEXT[plan.kind]),
                        ...(screenId ? {
                            action: {
                                label: i18n.tDynamic(WINDOW_STARVE_ACTION_LABEL),
                                run: () => {
                                    logCallEvent('share_window_starve', windowStarveEventDetails('accepted', plan, false));
                                    clearWindowIdle('ended');
                                    const now = currentShareRef.current;
                                    if (!now) return;
                                    republishShareRef.current?.({
                                        ...now, sourceId: screenId, layout: undefined, appAudio: null,
                                        ...(now.audio ? { audioWindowId: share.sourceId } : {}),
                                    });
                                },
                            },
                        } : {}),
                    });
                } catch { /* the share ended mid-check */ } finally { windowIdleBusy = false; }
            })();
        };
        const onStatsForOverload = (stats: ShareStatsLike, at: number, fg?: ForegroundDiag | null) => {
            const cur = currentShareRef.current;
            if (!cur || cur.sourceId !== share.sourceId) return;
            const setting = { resolution: cur.resolution, frameRate: cur.frameRate };
            // A start, swap or republish in flight; a codec-drift republish pending.
            const blocked = pendingScreenShareRef.current !== null || shareDriftRef.current;
            // Another notice is up, or something else already spoke about this share's frame rate.
            const suppressed = screenShareNoticeRef.current !== null || callOfferSlotHolder() !== null || !!swGuard?.hasActed || captureBoundSaid;
            let focused = false;
            try { focused = document.hasFocus(); } catch { /* unknown: treat as not focused */ }
            // A game in front owns a collapsed capture (shareGameStarve); with nothing in front, a collapsed capture
            // under a cpu-limited encoder is the whole machine out of CPU, which the overload card now speaks for.
            const verdict = overload.observe(at, stats, { setting, targetFps: cur.frameRate, blocked, suppressed, gameInFront: gameInFront(fg ?? null, focused) });
            // Why the watch stopped or could not judge (restart, blocked, layers, no_capture...): only changes, capped per share.
            for (const note of overload.takeNotes()) {
                logCallEvent('share_encoder_overload', overloadNoteDetail(note, settingKey(setting), cur.frameRate));
            }
            if (verdict) { onOverload(verdict); return; }
            // The encoder-overload card owns every window it calls overload; this one is for what it cannot see.
            const starved = starve.observe(at, stats, { setting, targetFps: cur.frameRate, fg: fg ?? null, focused, blocked, suppressed });
            if (starved) onStarved(starved);
            // The capturer has delivered (almost) nothing for a while: keep the stream alive for viewers, say so when a
            // fullscreen-class program is the reason (a still screen is not an alarm). Every desktop OS, only on a plain
            // display capture (the crop / HDR pipelines already own the track), never while a change is in flight.
            const gateFired = keepAliveGate.observe(at, stats);
            // A WINDOW share that stopped getting pictures (game clicked away from): say so, offer the
            // screen when that can help, and flag it to viewers (windowShareStarve.ts).
            if (gateFired && isWindowShare && !blocked) onWindowStarved(fg ?? null);
            if (windowIdleOn) {
                const snap = readShareFpsSnapshot(stats as never, at);
                const pf = idlePrev; idlePrev = snap;
                const cap = snap && pf ? ratesBetween(pf, snap).capture : undefined;
                if (typeof cap === 'number' && cap >= 10) clearWindowIdle('recovered');
            }
            if (gateFired) {
                const never = !!keepAliveRef.current || keepAliveBusyRef.current || !!cropPipelineRef.current || !!hdrPipelineRef.current
                    || !keepAlivePlatformOk(window.electronAPI?.platform) || !supportsKeepAlive() || keepAliveDisabled(k => secureLocalStore.getItem(k));
                if (never) {
                    // Already on, in flight, or not possible for this share: nothing to do and nothing to retry.
                } else if (blocked) {
                    // A start / swap / drift is in flight: ask again on the next window instead of spending the one-shot.
                    keepAliveGate.retry();
                } else {
                    keepAliveBusyRef.current = true;
                    const fgFull = fullscreenClassInFront(fg ?? null);
                    void (async () => {
                        try {
                            const pub = localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track as Parameters<typeof engageKeepAlive>[0] | undefined;
                            const handle = pub && currentShareRef.current?.sourceId === share.sourceId ? await engageKeepAlive(pub) : null;
                            if (!handle) {
                                logCallEvent('share_keepalive', { phase: 'failed', fg_full: fgFull });
                                if (++keepAliveFails < 4) keepAliveGate.retry();
                                return;
                            }
                            // The effect (or the share) may have ended while the swap was in flight.
                            if (!alive || currentShareRef.current?.sourceId !== share.sourceId) { await handle.stop(); return; }
                            keepAliveRef.current = { handle, sid: ssTrackSid };
                            logCallEvent('share_keepalive', { phase: 'engaged', fg_full: fgFull });
                            const text = isWindowShare ? null : starveNotice(fg ?? null, true, share.sourceId.startsWith('window:'));
                            if (text && (!shareRef || claimShareOnce('capture_starved', shareRef))) setScreenShareNotice({ tone: 'warn', text });
                        } catch {
                            logCallEvent('share_keepalive', { phase: 'failed', fg_full: fgFull });
                            if (++keepAliveFails < 4) keepAliveGate.retry();
                        } finally { keepAliveBusyRef.current = false; }
                    })();
                }
            }
        };
        const onEncoderSample = (hw: boolean | null, stats?: EncoderSampleStats) => {
            // A sender that silently switched codec is "software" for a reason
            // the encoder switch cannot fix - the codec-drift watch republishes it.
            if (shareDriftRef.current) return;
            const act = swGuard?.observe(hw, stats);
            if (!act) return;
            const cur = currentShareRef.current;
            if (!cur || cur.sourceId !== share.sourceId) return;
            // The only automatic action left is the CB -> High encoder switch: same resolution, same frame rate
            // (shareSoftwareGuard.ts). A slow CPU encoder is the encoder-overload suggestion's to say, once, and
            // changes nothing until the user clicks - the old software-encoder ladder (clamp to 30 fps, step the
            // picture down) silently changed the user's choice and is gone for every platform.
            logCallEvent('share_fallback', {
                from: `${swCtx!.ctx.codec}${swCtx!.ctx.profile ? `-${swCtx!.ctx.profile}` : ''}-software`,
                to: 'h264-high',
                reason: 'software-encoder',
            });
            setScreenShareNotice({ tone: 'warn', text: softwareShareNotice(act) });
            markH264CbSoftware();
            // Fresh: a hot swap would keep the CB sender (same codec, same encoder).
            republishShareRef.current?.({ ...cur }, { fresh: true });
        };
        // share_ref + the sharer's display refresh rate (share_display). The ref
        // resolves asynchronously (WebCrypto); the display facts come from the main
        // process's share diagnostics, which can land after the publish - so both
        // are retried until each is known, then logged once for this publication.
        let shareRef: string | undefined;
        let displayLogged = false;
        let alive = true;
        const logDisplay = () => {
            if (displayLogged || !shareRef) return;
            const sess = getScreenShareSession();
            const main = sess && sess.sourceId === share.sourceId ? sess.main : null;
            if (!main) return;
            displayLogged = true;
            // The effect re-runs for the same publication (a retune); log the display once per share.
            if (!claimShareOnce('share_display', shareRef)) return;
            logCallEvent('share_display', {
                share_ref: shareRef, role: 'sharer',
                hz: main.displayHz ?? NaN, hz_src: main.displayHzSource ?? 'unknown', share: main.sourceKind,
            });
        };
        const offSession = subscribeScreenShareSession(logDisplay);
        void resolveShareRef(ssTrackSid).then(r => { if (r && alive) { shareRef = r; logDisplay(); } });
        // The last ~10 s of this share, a row per second; written out only around a dip (see report below).
        const txRing = new ShareTxRing();
        const txGate = new TxRingGate();
        // Hold the share just under what the uplink was last seen to carry, so it does not saw between a good and a
        // blocky picture (utils/shareCeilingGovernor.ts). Never touches the sender while the link is clean.
        let ceilingCap = 0;
        try { ceilingCap = capKbpsFromEncodings(sender.getParameters().encodings) ?? 0; } catch { ceilingCap = 0; }
        let ceilingOff = false;
        try { ceilingOff = secureLocalStore.getItem('cipherline_share_ceiling') === 'off'; } catch { ceilingOff = false; }
        const ceilingGov = ceilingCap >= 6_000 && !ceilingOff ? new ShareCeilingGovernor(ceilingCap) : null;
        // The send estimate can collapse mid-share on a link that is fine (ping and loss clean): re-apply the start
        // bitrate and floor through a renegotiation (utils/shareCollapseWatch.ts, rearmShareFloor). Off with
        // localStorage cipherline_share_rearm = 'off'.
        let rearmOff = false;
        try { rearmOff = secureLocalStore.getItem('cipherline_share_rearm') === 'off'; } catch { rearmOff = false; }
        const collapseWatch = ceilingCap >= 6_000 && !rearmOff ? new ShareCollapseWatch(ceilingCap) : null;
        let txBusy = false;
        const txTick = async () => {
            if (txBusy || !alive) return;
            txBusy = true;
            try {
                const report = await sender.getStats();
                txRing.observe(report, performance.now());
                if (collapseWatch) {
                    const net = readShareNetSnapshot(report, performance.now());
                    const hit = net ? collapseWatch.observe({ availKbps: typeof net.availBps === 'number' ? net.availBps / 1000 : undefined, lossPct: net.lossPct }, Date.now()) : null;
                    if (hit && alive && localParticipant && rearmShareFloor(localParticipant as unknown as StartBitrateParticipant, sender, ceilingCap * 1000, hit.peakKbps)) {
                        logCallEvent('share_floor_rearm', { avail_kbps: hit.availKbps, peak_kbps: hit.peakKbps, cap_kbps: ceilingCap, share_ref: shareRef ?? '' });
                    }
                }
                if (ceilingGov) {
                    const snap = readShareNetSnapshot(report, performance.now());
                    const dec = snap ? ceilingGov.observe(snap, Date.now()) : null;
                    if (dec && alive && await applyShareCeiling(sender, dec.kbps)) {
                        logCallEvent('share_ceiling', { to: dec.kbps, reason: dec.reason, kbps: dec.sentKbps, rtt_ms: dec.rttMs ?? NaN, loss_pct: dec.lossPct ?? NaN, cap_kbps: ceilingCap });
                    }
                }
            } catch { /* the share ended mid-read */ } finally { txBusy = false; }
        };
        const txIv = setInterval(() => { void txTick(); }, 1000);
        void txTick();
        const sampler = new ShareStatsSampler({
            getStats: () => sender.getStats(),
            onStats: onStatsForOverload,
            getShareRef: () => shareRef,
            getCapKbps: () => { try { return capKbpsFromEncodings(sender.getParameters().encodings); } catch { return undefined; } },
            // NaN / '' = not measured: the log drops them.
            reportNet: d => {
                if (typeof d.avail_kbps === 'number') recordUplinkSample(k => secureLocalStore.getItem(k), (k, v) => secureLocalStore.setItem(k, v), d.avail_kbps, Date.now());
                logCallEvent('share_net', {
                    share_ref: d.share_ref, kbps: d.kbps, cap_kbps: d.cap_kbps, avail_kbps: d.avail_kbps,
                    rtt_ms: d.rtt_ms, loss_pct: d.loss_pct, enc_ms: d.enc_ms,
                });
            },
            getCaptureFps: () => {
                try { return (cropPipelineRef.current?.captureSettings() ?? hdrPipelineRef.current?.captureSettings() ?? track?.mediaStreamTrack?.getSettings())?.frameRate; } catch { return undefined; }
            },
            focused: () => { try { return document.hasFocus(); } catch { return false; } },
            visible: () => { try { return !document.hidden; } catch { return true; } },
            targetFps: share.frameRate,
            getForeground: () => fetchForegroundDiag(share.sourceId),
            report: (d, fg) => {
                // NaN / '' = not measured: the log drops them. At most 11 keys
                // (the log keeps one slot for `repeat`): the fg_* trio took the
                // slots of cap_fps / vis / res (the encoded size is in share_clamp).
                const src_fps = num(d.src_fps);
                const enc_fps = num(d.enc_fps);
                const sent_fps = num(d.sent_fps);
                const limit = typeof d.limit === 'string' ? d.limit : '';
                const enc = typeof d.enc === 'string' ? d.enc : '';
                // act = active layers: 0 is a dynacast pause (nobody watching), > 0 with enc_fps 0 is an encoder that stopped.
                // It took the slot of `hw` (enc names the implementation; share_codec carries `hardware`).
                const act = num(d.act);
                const fgLog = foregroundLogFields(fg);
                logCallEvent('share_fps', {
                    src_fps, enc_fps, sent_fps, limit, enc, act,
                    target: share.frameRate, focus: d.focus === true,
                    fg_state: fgLog.fg_state, fg_exe: fgLog.fg_exe, fg_cover: fgLog.fg_cover,
                });
                // A dip under half the target: write the last ~10 s, a row per second (shareSecondRing.ts).
                const dip = shareFpsDip({ target: share.frameRate, src: src_fps, enc: enc_fps, sent: sent_fps, act });
                if (txGate.shouldLog(performance.now(), dip) && dip) {
                    const summary = txRing.summary();
                    if (summary) logShareTxRing({ shareRef, why: dip, target: share.frameRate, summary });
                }
                onEncoderSample(typeof d.hw === 'boolean' ? d.hw : null, { encFps: enc_fps, srcFps: src_fps, limit });
                // The capture itself is the limit (a game's own 56 fps): say so,
                // once per share (utils/shareCaptureBound.ts, reports 884b6045 / 438f97a1).
                // An ultra-wide picture (Surround, 5.33:1) is capture-bound with no game in front too.
                const trackSettings = sender.track?.getSettings?.();
                const wide = isUltrawide(aspectOf(trackSettings?.width, trackSettings?.height));
                const bound = captureBound.observe({
                    targetFps: share.frameRate, srcFps: src_fps, encFps: enc_fps, limit,
                    fgCover: fgLog.fg_cover, focused: d.focus === true, wide,
                    inputIdleMs: getInputIdleMs(),
                });
                if (bound) captureBoundSaid = true;
                if (bound && (!shareRef || claimShareOnce('capture_bound', shareRef))) {
                    const cur = currentShareRef.current;
                    if (cur && cur.sourceId === share.sourceId) {
                        setScreenShareNotice({ tone: 'info', text: captureBoundNotice(bound.fps, share.frameRate, shareKindOf(share.sourceId), wide, window.electronAPI?.platform, bound.cause) });
                    }
                }
            },
        });
        sampler.start();
        const off = subscribeWindowBackground(() => sampler.noteFocusChange());
        return () => { alive = false; clearWindowIdle('ended'); clearInterval(txIv); offSession(); off(); sampler.dispose(); };
    }, [localParticipant, ssTrackSid, currentShare]);

    // ── A moderator's move keeps the share and camera (utils/callMediaCarry.ts) ──
    // The record of the live share survives this component's remounts (portal moves),
    // keyed to its publication so a stale record is never mistaken for the live one.
    React.useEffect(() => {
        if (currentShare && ssTrackSid) callMediaCarry.noteShare(currentShare, ssTrackSid);
    }, [currentShare, ssTrackSid]);
    // What is live right now, for the Dashboard's force_move flow to snapshot just
    // before this call's pane unmounts. Re-registered every render: always this render's refs.
    React.useEffect(() => callMediaCarry.register(() => {
        const lp = localParticipant;
        if (!lp) return null;
        let share: LiveMediaSnapshot['share'] = null;
        const ssPub = lp.getTrackPublication(Track.Source.ScreenShare);
        const options = lp.isScreenShareEnabled
            ? (currentShareRef.current ?? callMediaCarry.notedShareFor(ssPub?.trackSid))
            : null;
        if (options) {
            let capture: MediaStreamTrack | null = null;
            // A generated track (Linux hardware path, HDR tone-map) dies with its pipeline: capture again instead.
            if (!nativePipeRef.current && !hdrPipelineRef.current) {
                if (cropPipelineRef.current) {
                    capture = cropPipelineRef.current.cloneSource();
                } else {
                    const live = ssPub?.track?.mediaStreamTrack;
                    if (live && live.readyState === 'live') { try { capture = live.clone(); } catch { capture = null; } }
                }
            }
            share = { options: { ...options }, capture };
        }
        return { share, camera: lp.isCameraEnabled };
    }));
    // The destination side: collect what a move carried here, once, and publish it under
    // this room's key - or stop it and say why. Never in the clear (decideCarriedMedia).
    const carryCheckedRef = React.useRef(false);
    React.useEffect(() => {
        if (carryCheckedRef.current || !localParticipant || !sessionId) return;
        carryCheckedRef.current = true;
        const carry = callMediaCarry.take(sessionId);
        if (!carry) return;
        const lp = localParticipant;
        const e2eeActive = lp.isE2EEEnabled === true;
        const callName = carry.toCallName;
        if (carry.camera) {
            const d = decideCarriedMedia({
                e2eeActive, channelAllows: canVideo, moderatorDisabled: localServerMutedVideo,
                grantAllows: canPublishSource(lp, PROTO_SOURCE_CAMERA),
            });
            console.info(`[MoveCarry] camera: ${d.action === 'publish' ? 'publish' : `stop (${d.reason})`}`);
            if (d.action === 'publish') {
                // After this commit, like a press of the camera button (not a render-time state cascade).
                queueMicrotask(() => {
                    setIsCameraEnabling(true);
                    setCameraError(null);
                    startCamera(asCameraParticipant(lp), {
                        ...cameraStartOptions(),
                        single: initialLayering(remotePeopleCount) === 'single',
                    }).catch(err => {
                        console.warn('[MoveCarry] camera restart failed:', err);
                        setIsCameraEnabling(false);
                        toast.push(carryStoppedToast('camera', 'failed', callName));
                    });
                });
            } else {
                toast.push(carryStoppedToast('camera', d.reason, callName));
            }
        }
        if (carry.share) {
            const share = carry.share;
            const d = decideCarriedMedia({
                e2eeActive, channelAllows: canScreenShare, moderatorDisabled: localServerMutedScreenShare,
                grantAllows: canPublishSource(lp, PROTO_SOURCE_SCREEN_SHARE),
            });
            console.info(`[MoveCarry] share: ${d.action === 'publish' ? 'publish' : `stop (${d.reason})`} (capture ${share.capture ? 'kept' : 'to re-acquire'})`);
            if (d.action === 'publish' && lp.isScreenShareEnabled) {
                stopCapture(share.capture); // already sharing here: the live share stays as it is
            } else if (d.action === 'publish') {
                void (async () => {
                    try { await handleScreenShareSelect(share.options, { fresh: true, carried: share.capture }); }
                    catch (err) { console.warn('[MoveCarry] share restart threw:', err); }
                    if (!lp.isScreenShareEnabled) toast.push(carryStoppedToast('share', 'failed', callName));
                })();
            } else {
                stopCapture(share.capture);
                toast.push(carryStoppedToast('share', d.reason, callName));
            }
        }
    // Once per mounted call UI: the carry is single-use and bound to this call id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [localParticipant, sessionId]);

    // A suggestion made for a setting that has since changed (or a share that ended) is stale.
    React.useEffect(() => () => { closeOverloadOffer(); }, [ssTrackSid, currentShare]);
    // The keep-alive stage goes with the publication / setting it was engaged for (a republish, a swap, the share's end).
    React.useEffect(() => () => { void stopKeepAliveRef.current(); }, [ssTrackSid, currentShare]);

    // Pin mic sender RTP priority HIGH — explicitly tells WebRTC's congestion
    // controller not to steal the mic's bitrate to feed screenshare video.
    // Without this, GCC's default allocation can still trim voice below the
    // audioPreset when outbound bandwidth is tight, reintroducing tin-can
    // artifacts. Runs whenever the mic track is (re)published.
    React.useEffect(() => {
        if (!localParticipant || !micTrackSid) return;
        const micPub = localParticipant.getTrackPublication(Track.Source.Microphone);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
        const sender = (micPub?.track as any)?.sender as RTCRtpSender | undefined;
        if (!sender) return;
        try {
            const params = sender.getParameters();
            if (!params.encodings || params.encodings.length === 0) {
                params.encodings = [{}];
            }
            for (const enc of params.encodings) {
                enc.maxBitrate = micPublishBitrate(getCallStereo()); // match publishDefaults.audioPreset
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                (enc as any).priority = 'high';
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                (enc as any).networkPriority = 'high';
            }
            sender.setParameters(params).then(() => {
                // Log the final state after LiveKit / Chromium's own normalization
                // so we can confirm the values actually stuck. If they didn't,
                // that's the next thing to investigate.
                const finalParams = sender.getParameters();
                console.log('[Mic] RTP parameters applied:', {
                    encodings: finalParams.encodings?.map(e => ({
                        maxBitrate: e.maxBitrate,
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                        priority: (e as any).priority,
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                        networkPriority: (e as any).networkPriority,
                    })),
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                    degradationPreference: (finalParams as any).degradationPreference,
                });
            }).catch(err => {
                console.warn('[Mic] setParameters override failed:', err);
            });
        } catch (err) {
            console.warn('[Mic] priority pin failed:', err);
        }
    }, [localParticipant, micTrackSid]);

    // No processor cleanup effect here anymore — voiceProcessorManager's
    // lifetime is tied to CallPane (destroyForCall on room disconnect / unmount),
    // not to this component, precisely so this component's OWN unmount/remount
    // (portal target moving) doesn't tear the processor down. See the comment
    // on the settings-push effect above.

    // ── Push to Talk / Push to Mute ───────────────────────────────────────────
    // Two HOLD keys, one state machine (utils/holdMic.ts):
    //  - push-to-talk (PTT mode on): the mic stays muted unless the key is held;
    //  - push-to-mute (PTT mode off): the mic is muted while the key is held, and returns to what it was.
    //
    // Each key is watched TWICE, on purpose:
    //  - system-wide, by the main process (electron/global-ptt.ts): works while another program has focus,
    //    the window is minimized or in the tray (Windows and Linux X11 through a native key-state watcher,
    //    native Wayland through the GlobalShortcuts portal's press/release). This is the one that matters -
    //    a renderer keydown listener only ever sees keys while this window is focused, which is why
    //    push-to-talk used to die the moment you alt-tabbed to a game;
    //  - by window keydown/keyup: covers sessions with no system-wide path (macOS, XWayland, older builds).
    // Both feed the same idempotent press/release calls, so a key seen by both is harmless. A bare modifier
    // (the default PTT key, Alt) is a valid key. Nothing is intercepted: the key still goes to whatever app
    // has focus.
    const pttOn = !!voice?.settings.pushToTalk;
    const pttKeySetting = voice?.settings.pushToTalkKey || null;
    const muteKeySetting = voice?.settings.pushToMuteKey || null;
    const localParticipantRef = React.useRef(localParticipant);
    localParticipantRef.current = localParticipant;
    const deafenedRef = React.useRef(isLocalDeafened);
    deafenedRef.current = isLocalDeafened;
    const soundsPrefsRef = React.useRef(soundsPrefs);
    soundsPrefsRef.current = soundsPrefs;
    const holdMicRef = React.useRef<HoldMicController | null>(null);
    if (!holdMicRef.current) {
        holdMicRef.current = new HoldMicController({
            isEnabled: () => !!localParticipantRef.current?.isMicrophoneEnabled,
            set: (on) => localParticipantRef.current?.setMicrophoneEnabled(on),
            canOpen: () => !!localParticipantRef.current && canPublishMicrophone(localParticipantRef.current),
            canRestore: () => !!localParticipantRef.current && !deafenedRef.current && !wasMutedBeforeDeafenRef.current && canPublishMicrophone(localParticipantRef.current),
            // Push-to-mute plays the Mute button's own sounds (press = mute, release = unmute), respecting the
            // user's notification-sound prefs. Read through a ref: this controller is created once.
            cue: (kind) => playSound(kind, soundsPrefsRef.current()),
        });
    }
    React.useEffect(() => {
        if (!pttOn || !localParticipant) {
            // PTT turned off — restore mic unless deafened, unless the user was
            // manually muted before they deafened (wasMutedBeforeDeafenRef), or
            // unless they pressed Mute while in push-to-talk (that was deliberate).
            const mutedOnPurpose = getPttUiState().manualMuted;
            holdMicRef.current?.pttRelease();
            resetPttUiState();
            if (!pttOn && localParticipant && !isLocalDeafened && !mutedOnPurpose) {
                if (!localParticipant.isMicrophoneEnabled && !wasMutedBeforeDeafenRef.current && canPublishMicrophone(localParticipant)) {
                    localParticipant.setMicrophoneEnabled(true).catch(() => {});
                }
            }
            return;
        }

        // PTT enabled — mute mic to start
        if (localParticipant.isMicrophoneEnabled) {
            localParticipant.setMicrophoneEnabled(false);
        }

        const pttKey = pttKeySetting;
        // From here the key, not Mute, decides when the mic is open: the call UI reads this to show
        // "waiting for the key" (grey) / "transmitting" (green) instead of "muted" (red). With NO key bound
        // it is the same grey and the mic simply stays closed: it can never be left hot.
        setPttUiState({ active: true, keyDown: false });
        holdMicRef.current?.enteredPttMode();
        if (!pttKey) return;

        const press = () => {
            // A surface that owns the keyboard has claimed this combo (the Home game plays on Space;
            // utils/keyClaims): never open the mic for it. Key-up still closes it, which is always safe.
            if (isKeyComboClaimed(pttKey)) return;
            holdMicRef.current?.pttPress();
        };
        const release = () => holdMicRef.current?.pttRelease();
        // Without a system-wide watcher a key-up that happens in another window is never seen.
        let systemWide = false;
        // Keys by physical position and Mouse 4 / 5 / middle (utils/holdKeys); never swallowed.
        const detachFocused = attachFocusedHoldKey(window, pttKey, { press, release, systemWide: () => systemWide });

        const api = window.electronAPI;
        let unsubGlobal: (() => void) | undefined;
        let unsubElevation: (() => void) | undefined;
        let stopFocusWait: (() => void) | undefined;
        if (api?.setGlobalHoldKey && api.onGlobalHoldState) {
            unsubGlobal = api.onGlobalHoldState((slot, isDown) => { if (slot === 'push-to-talk') { if (isDown) press(); else release(); } });
            api.setGlobalHoldKey('push-to-talk', pttKey).then((r) => {
                systemWide = r.ok && r.watching;
                // Say so ONCE per call when the key only works while Cipherline is focused (Settings says why too).
                const note = holdKeyFocusNote(supportFromSetResult(r));
                if (note && firstTimeThisCall(room, 'ptt-focused-only')) {
                    toast.push({ kind: 'info', title: i18n.t('Push to talk'), message: note, durationMs: 12_000 });
                }
            }).catch(() => { systemWide = false; });
            // Windows: the focused game runs elevated, so the key poll reads nothing in it. Shown once per call,
            // when the user is back in Cipherline (a toast raised while a game is in front would go unseen).
            unsubElevation = api.onHoldKeyElevation?.((blocked) => {
                if (!blocked || stopFocusWait) return;
                const show = () => {
                    stopFocusWait?.();
                    if (firstTimeThisCall(room, 'ptt-elevated-game')) {
                        toast.push({ kind: 'warning', title: i18n.t('Push to talk'), message: i18n.tDynamic(ELEVATED_GAME_HINT), durationMs: 20_000 });
                    }
                };
                if (document.hasFocus()) { show(); return; }
                window.addEventListener('focus', show);
                stopFocusWait = () => { window.removeEventListener('focus', show); };
            });
        }

        return () => {
            detachFocused();
            unsubGlobal?.();
            unsubElevation?.();
            stopFocusWait?.();
            api?.setGlobalHoldKey?.('push-to-talk', null).catch(() => {});
            release();
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- room and toast are stable for the call; re-running would re-bind the key
    }, [pttOn, pttKeySetting, localParticipant, isLocalDeafened]);

    // Push-to-mute: only in normal (voice-activity) mode. Inert while push-to-talk is on.
    React.useEffect(() => {
        if (pttOn || !muteKeySetting || !localParticipant) return;
        const muteKey = muteKeySetting;
        const press = () => { if (!isKeyComboClaimed(muteKey)) holdMicRef.current?.mutePress(); };
        const release = () => holdMicRef.current?.muteRelease();
        let systemWide = false;
        const detachFocused = attachFocusedHoldKey(window, muteKey, { press, release, systemWide: () => systemWide });
        const api = window.electronAPI;
        let unsubGlobal: (() => void) | undefined;
        if (api?.setGlobalHoldKey && api.onGlobalHoldState) {
            unsubGlobal = api.onGlobalHoldState((slot, isDown) => { if (slot === 'push-to-mute') { if (isDown) press(); else release(); } });
            api.setGlobalHoldKey('push-to-mute', muteKey).then((r) => { systemWide = r.ok && r.watching; }).catch(() => { systemWide = false; });
        }
        return () => {
            detachFocused();
            unsubGlobal?.();
            api?.setGlobalHoldKey?.('push-to-mute', null).catch(() => {});
            release();   // a key held while the setting changes must not leave the mic muted
        };
    }, [pttOn, muteKeySetting, localParticipant]);
    // The call ended: push-to-talk's display state (and a deliberate Mute) must not leak into the next call.
    React.useEffect(() => () => { resetPttUiState(); holdMicRef.current?.reset(); }, []);

    // No speaker-volume effect here — removed as part of the call-audio
    // reliability pass. This used to run a MutationObserver on the whole
    // document body, on every DOM mutation anywhere in the app for the
    // entire call, forcing `el.volume` on every <audio> element it found.
    // That directly fought useParticipantAudio.ts's design: remote tracks
    // are deliberately attached at `volume = 0` (see buildMicInternals) —
    // actual playback goes entirely through the WebAudio master gain
    // (getMasterGain/setMasterVolume), not HTMLAudioElement.volume. Two
    // independent, uncoordinated implementations of the same "speaker
    // volume" slider is itself a bug (one clamps at 1.0 = no real boost
    // past 100%, the other applies a ^1.5 perceptual curve up to ~3×) — and
    // had LiveKit's playback-unlock path ever appended one of its dummy
    // `<audio>` elements to the DOM (it does, transiently, in some browsers)
    // while this observer was live, this would have forced that element's
    // volume up off of 0, doubling that participant's audio at full element
    // volume on top of the WebAudio chain. The Settings speaker slider
    // already routes correctly through setMasterVolume in
    // VoiceVideoSettings.tsx.

    // ── Camera processor (picture settings: brightness / contrast / saturation) ──
    const cameraProcessorRef = React.useRef<CipherlineCameraProcessor | null>(null);

    React.useEffect(() => {
        if (!localParticipant || !voice) return;

        const camPub   = localParticipant.getTrackPublication(Track.Source.Camera);
        const camTrack = camPub?.track;
        const shouldProcess = camTrack instanceof LocalVideoTrack &&
            localParticipant.isCameraEnabled &&
            isCameraProcessingNeeded(voice.settings);

        if (shouldProcess && camTrack instanceof LocalVideoTrack) {
            if (!cameraProcessorRef.current) {
                const processor = new CipherlineCameraProcessor(voice.settings, setCameraError);
                cameraProcessorRef.current = processor;
                // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
                camTrack.setProcessor(processor as any).catch(err => {
                    console.warn('[CameraProcessor] Failed to attach:', err);
                    cameraProcessorRef.current = null;
                });
            } else {
                cameraProcessorRef.current.updateSettings(voice.settings);
            }
        } else if (!shouldProcess && cameraProcessorRef.current) {
            const track = camPub?.track;
            if (track instanceof LocalVideoTrack) track.stopProcessor().catch(() => {});
            cameraProcessorRef.current = null;
        } else if (cameraProcessorRef.current) {
            cameraProcessorRef.current.updateSettings(voice.settings);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the individual camera-processing settings are the dependency list; voice itself is a new object every render and would re-attach the processor
    }, [
        localParticipant,
        localParticipant?.isCameraEnabled,
        voice?.settings.cameraBrightness,
        voice?.settings.cameraContrast,
        voice?.settings.cameraSaturation,
    ]);

    // Clean up camera processor on unmount
    React.useEffect(() => {
        return () => {
            if (cameraProcessorRef.current) {
                cameraProcessorRef.current.destroy().catch(() => {});
                cameraProcessorRef.current = null;
            }
        };
    }, []);

    // ── Global keybind event listeners ──────────────────────────────────────
    // Dashboard dispatches custom DOM events when a keybind fires for a call
    // action. We listen here because this component owns the LiveKit participant.
    React.useEffect(() => {
        const handlers: Record<string, () => void> = {
            'keybind:toggle-mute':        toggleMic,
            'keybind:toggle-deafen':      toggleDeafen,
            'keybind:toggle-camera':      () => toggleCamera(),
            'keybind:toggle-screenshare': toggleScreenshare,
            'keybind:leave-call':         handleUserLeave,
            'keybind:quick-screenshare':  () => {
                // Quick share: toggle on/off. When starting fresh, resolve the
                // best source without the picker — a detected game window,
                // else the window that was in front when the shortcut was
                // pressed, else the primary display. Always default
                // preset (1080p/30fps) with audio.
                if (!localParticipant) return;
                if (shareStartRef.current?.starting) return;
                if (localParticipant.isScreenShareEnabled) {
                    noteDeliberateShareChange();
                    lastLiveShareRef.current = null; // the person stopped it: nothing to start again
                    shareRepublishSignal.cancel(localParticipant);
                    stopNativeWindowAudio();
                    localParticipant.setScreenShareEnabled(false);
                    stopCropPipeline();
                    currentShareRef.current = null;
                    setCurrentShare(null);
                    shareFallbackHoldRef.current = null;
                    return;
                }
                void (async () => {
                    const api = window.electronAPI;
                    // Wayland (portal): there is nothing to look for - a window list is the desktop's own
                    // dialog, and the capture after it would be a second one. The share starts and its capture
                    // asks the desktop once (utils/portalSource.ts); a closed dialog is a cancelled start.
                    if (await captureViaPortal()) {
                        await handleScreenShareSelect({
                            sourceId: newPortalSourceId(), resolution: '1080p', frameRate: 30, audio: true,
                        });
                        return;
                    }
                    if (!api?.getDesktopSources) {
                        // No IPC available — fall back to the picker.
                        setIsScreenSharePickerOpen(true);
                        return;
                    }
                    try {
                        // Enumeration is the whole cost of "quick" share, and it is
                        // NOT uniform. Measured on Electron 43.2.0 / Linux x64 under
                        // Xvfb: getSources({types:['screen']}) returns in ~16ms,
                        // while ANY request including 'window' takes a flat ~3.0s —
                        // even when it returns zero sources, so it is a fixed wait
                        // inside the window capturer, not per-window work. Thumbnails
                        // cost another ~110-200ms for a single source on top, and
                        // this path discards every one of them.
                        //
                        // The old code called api.getDesktopSources() with no args,
                        // which the main handler defaults to ['window','screen'] WITH
                        // thumbnails — i.e. the most expensive enumeration available,
                        // awaited before anything else could happen, with every
                        // thumbnail thrown away. That is the bulk of "quick share
                        // takes much longer than it used to".
                        //
                        // Caveat for whoever reads this next: the ~3s is a Linux
                        // measurement and the shipping client is Windows. The shape
                        // of the fix (don't ask for windows unless a window is
                        // actually wanted; never ask for thumbnails you discard)
                        // holds on every platform; the constant may not.
                        //
                        // So: resolve the game FIRST (a cheap local probe), and only
                        // pay for the window list when there is actually a game name
                        // to match against. With no game detected — the common case —
                        // we go straight to the screen-only enumeration that the old
                        // code reached anyway, having already paid for windows.
                        const currentGame = api.getCurrentGame
                            ? await api.getCurrentGame().catch(() => null)
                            : null;

                        type Src = { id: string; name: string; thumbnailDataUrl: string };
                        let sources: Src[] = [];

                        // Pick order (owner decision 2026-10-20; src/utils/quickShareTarget.ts):
                        //   1. A detected game whose window is in the list -> that
                        //      window, whatever is focused.
                        //   2. Else the window that was in FRONT when the shortcut was
                        //      pressed. Main read it natively in the shortcut callback
                        //      (electron/quick-share-foreground.ts) and returns only a
                        //      source id from its own window list; null for Cipherline
                        //      itself, the desktop, an unknown window, a non-Windows OS
                        //      or an older addon.
                        //   3. Else the first `screen:` source (primary display), then
                        //      the first source of any kind.
                        if (currentGame) {
                            sources = await api.getDesktopSources(['window', 'screen'], { thumbnails: false }) ?? [];
                        }
                        const gameHit = pickGameWindow(sources, currentGame?.name) !== null;
                        const foregroundSourceId = !gameHit && api.getQuickShareForegroundSource
                            ? await api.getQuickShareForegroundSource().catch(() => null)
                            : null;
                        if (!gameHit && !foregroundSourceId && !sources.some(s => s.id.startsWith('screen:'))) {
                            // Neither a game window nor a foreground window: all we
                            // need now is a display, so ask for displays only.
                            sources = await api.getDesktopSources(['screen'], { thumbnails: false }) ?? [];
                        }
                        const picked = chooseQuickShareSource({
                            gameName: currentGame?.name,
                            sources,
                            foregroundSourceId,
                        });
                        // Which rule chose, never what it chose (no titles in logs).
                        if (picked) console.log(`[quick-screenshare] target=${picked.why}`);
                        if (!picked) {
                            setIsScreenSharePickerOpen(true);
                            return;
                        }

                        await handleScreenShareSelect({
                            sourceId:    picked.id,
                            resolution:  '1080p',
                            frameRate:   30,
                            audio:       true,
                            // Motion tuning is applied globally in handleScreenShareSelect —
                            // the sender gets contentHint='motion' and
                            // degradationPreference='maintain-framerate' regardless of
                            // entry point, so keybind-triggered shares benefit too.
                        });
                    } catch (err) {
                        console.warn('[quick-screenshare] resolve-source failed, falling back to picker:', err);
                        setIsScreenSharePickerOpen(true);
                    }
                })();
            },
        };
        const listener = (e: Event) => {
            const handler = handlers[e.type];
            if (handler) handler();
        };
        for (const event of Object.keys(handlers)) {
            window.addEventListener(event, listener);
        }
        return () => {
            for (const event of Object.keys(handlers)) {
                window.removeEventListener(event, listener);
            }
        };
    });

    // Filter out the focused stream from sidebar (it renders in the FocusedStreamBanner instead)
    const focusedStream = callCtx?.focusedStream;
    const isFocusedInSidebar = (identity: string, source: Track.Source) =>
        focusedStream?.identity === identity && focusedStream?.source === source;

    // Which tiles the voice-channel video strip (portalled to #call-video-root)
    // will ACTUALLY draw. The focused stream is portalled elsewhere (the banner),
    // so when it was the only video, `anyVideo` was still true but every tile was
    // skipped — and the strip's wrapper (px-2 pt-2 pb-2, gap-2, plus the 1px
    // overflow sentinel and an empty cam-strip div each costing a gap) rendered
    // as ~33px of dead space above the panel's search bar. The camera strip now
    // mounts only when it has something to show, and the wrapper's padding eases
    // to 0 (rather than the wrapper unmounting) so the panel glides up.
    const hasLocalShareTile = !!localShareTile && !!localParticipant
        && !isFocusedInSidebar(localParticipant.identity, Track.Source.ScreenShare);
    const hasRemoteShareTile = visibleScreenShareParticipants
        .some(p => !isFocusedInSidebar(p.identity, Track.Source.ScreenShare));
    const hasCamStripTile =
        (!!localCam && !!localParticipant && !isFocusedInSidebar(localParticipant.identity, Track.Source.Camera))
        || sortedVisibleRemoteCamParticipants.some(p => !isFocusedInSidebar(p.identity, Track.Source.Camera));
    const hasPortalVideoTile = hasLocalShareTile || hasRemoteShareTile || hasCamStripTile;
    // With a chat window in the lower part of the panel the tiles are a grid that fits the room above it.
    const portalTiles = (hasLocalShareTile ? 1 : 0)
        + visibleScreenShareParticipants.filter(p => !isFocusedInSidebar(p.identity, Track.Source.ScreenShare)).length
        + (localCam && localParticipant && !isFocusedInSidebar(localParticipant.identity, Track.Source.Camera) ? 1 : 0)
        + sortedVisibleRemoteCamParticipants.filter(p => !isFocusedInSidebar(p.identity, Track.Source.Camera)).length;
    // A server call's tiles are in #call-video-root (px-2), a DM or group call's in its own list.
    const [inlineTiles, setInlineTiles] = React.useState<HTMLDivElement | null>(null);
    const tilesRef = React.useCallback((el: HTMLDivElement | null) => { videoTilesRef.current = el; setInlineTiles(el); }, []);
    // Who has no camera tile there. A share is not a face: somebody who only shares is in the line too.
    const onCamera = new Set([...(localCam ? [localCam] : []), ...sortedVisibleRemoteCamParticipants].map(p => p.identity).filter(id => !isFocusedInSidebar(id, Track.Source.Camera)));
    const offCamera = audioOnlyParticipantsBase.filter(p => !onCamera.has(p.identity));
    const above = useTileFit(noRinging ? videoRoot : inlineTiles, portalTiles, offCamera.length + (isRinging ? 1 : 0), noRinging ? 16 : 0);
    const tileFit = above?.tile ?? null;
    const tileFitVars = tileFit ? { '--tile-w': `${tileFit.width}px`, '--tile-gap': `${TILE_FIT_GAP_PX}px` } as React.CSSProperties : null;
    const smallTiles = tileFit && tileFit.width < SMALL_TILE_PX ? '' : undefined;
    const portalGlide = { layout: { duration: above && (above.live || presenceReducedMotion) ? 0 : SIDEBAR_GLIDE_S, ease: SIDEBAR_GLIDE_EASE } };

    const DummyRingingTile = ({ compact }: { compact: boolean }) => {
        const size = compact ? 'w-9 h-9' : 'w-24 h-24';
        const nameTrunc = compact ? 'max-w-[60px]' : 'max-w-[100px]';

        return (
            <div className={`flex flex-col items-center ${compact ? 'gap-0.5' : 'gap-2'} relative`}>
                <div className="relative isolate">
                    <div className={`${size} relative z-10 rounded-full overflow-hidden flex items-center justify-center transition-all p-0 border-none ring-1 ring-white/10`}>
                        <EncryptedAvatar
                            attachmentId={activeChatAvatarUrl ?? null}
                            userId={activeChatUserId ?? null}
                            isGroup={isGroup && !activeChatUserId}
                            token={token}
                            className="w-full h-full object-cover"
                            fallbackSize={compact ? 14 : 32}
                            bypassFriendGate
                        />
                    </div>
                    <div className="absolute inset-0 z-0 bg-cl-lume/20 rounded-full animate-ping pointer-events-none" style={{ animationDuration: '2s' }}></div>
                    <div className="absolute inset-[-10px] z-[0] border border-cl-lume/20 rounded-full animate-[ping_2s_cubic-bezier(0,0,0.2,1)_infinite] pointer-events-none" style={{ animationDelay: '0.5s' }}></div>
                </div>
                <span className={`flex items-center gap-1.5 text-[10px] font-semibold text-cl-muted px-2 py-0.5 rounded-full bg-white/5 truncate max-w-[150px]`}>
                    <span className={`truncate ${nameTrunc}`}>{activeChatTitle || i18n.t('User')}</span>
                    <span className="text-cl-lume-text tracking-widest uppercase animate-pulse" style={{ fontSize: '9px' }}>{i18n.t('Calling...')}</span>
                </span>
            </div>
        );
    };

    // Sound apps in a server call are in it like members: a row each, under the people.
    const appCards = (className?: string) => noRinging && callServerId
        ? <CallAppCards token={token} serverId={callServerId} canServerMute={canServerMute} isLocalDeafened={isDeafenedForUi} className={className} />
        : null;
    const stageProps: React.ComponentProps<typeof FullscreenOverlay> = {
        budgetHiddenVideoIds,
        token,
        isLocalDeafened,
        localMutedParticipantIds,
        onToggleLocalMute: toggleParticipantLocalMute,
        isGroup,
        fallbackAvatars,
        localAvatarUrl,
        remoteAvatarUrl: activeChatAvatarUrl,
        hiddenVideoIds,
        hiddenScreenShareIds,
        onHideVideoChange: toggleHideVideo,
        onHideScreenShareChange: toggleHideScreenShare,
        subscribedScreenshares,
        onSubscribeScreenshare: handleSubscribeScreenshare,
        onStopWatchingScreenshare: handleStopWatchingScreenshare,
        canServerMute,
        onServerMuteTrack,
        appCards: appCards('flex flex-col w-56 max-h-64 overflow-y-auto rounded-xl bg-cl-abyss/90 border border-cl-border/30'),
    };
    // The call's controls, in the panel and in the call's own window: the same buttons for the same call.
    const controlBar = (there?: Partial<React.ComponentProps<typeof ControlBar>>) => (
        <ControlBar
            localParticipant={localParticipant}
            pingStats={callStats}
            encryption={unencryptedNames.length > 0 ? 'mixed' : encryptionIndicatorMode === 'degraded' ? 'degraded' : 'encrypted'}
            isLocalDeafened={isDeafenedForUi}
            onToggleMic={toggleMic}
            onToggleDeafen={toggleDeafen}
            onToggleCamera={toggleCamera}
            onToggleScreenshare={toggleScreenshare}
            onOpenScreenSharePicker={openScreenSharePicker}
            onScreenShareIntent={warmScreenSharePicker}
            onAdjustScreenShareQuality={adjustScreenShareQuality}
            onToggleScreenShareAudio={shareAudioUnavailableReason(window.electronAPI?.platform, nativeAudioSupported) ? undefined : toggleScreenShareAudio}
            currentShareResolution={currentShare?.resolution}
            currentShareFrameRate={currentShare?.frameRate}
            currentShareSourceId={currentShare?.sourceId ?? null}
            currentShareAudio={currentShare?.audio}
            shareLayoutChoices={layoutChoices(shareDisplayAspect)}
            currentShareLayout={currentShare?.layout}
            onChangeShareLayout={switchShareLayout}
            screenShareStarting={shareStarting}
            onLeave={handleUserLeave}
            showFullscreenButton={anyVideo}
            localPreviewHidden={ownShareHidden}
            onToggleLocalPreview={localScreenShare ? () => { void toggleHideScreenShare(localScreenShare.identity, !ownShareHidden); } : undefined}
            canSpeak={canSpeak}
            canVideo={canVideo}
            canScreenShare={canScreenShare}
            timeoutUntil={listeningOnlyUntil}
            serverMutedAudio={localServerMutedAudio}
            selfMutedChoice={selfMutedChoice}
            serverMutedVideo={localServerMutedVideo}
            serverMutedScreenShare={localServerMutedScreenShare}
            isServerDeafened={baseServerDeafened}
            voice={voice}
            {...there}
        />
    );
    const encryptionWarning = (
        <>
            {unencryptedNames.length > 0 ? (
                <CallEncryptionIndicator mode="mixed" unencryptedNames={unencryptedNames} />
            ) : undecryptableNames.length > 0 ? (
                <CallEncryptionIndicator mode="undecryptable" unencryptedNames={undecryptableNames} />
            ) : encryptionIndicatorMode === 'degraded' ? (
                <CallEncryptionIndicator mode="degraded" />
            ) : null}
        </>
    );
    // The share picker is the app's, so asking for it in the call's own window brings the app forward.
    const popoutControls = (
        <>
            {encryptionWarning}
            {controlBar({
                showFullscreenButton: true,
                onToggleScreenshare: () => { if (!localParticipant?.isScreenShareEnabled) callPopout().showApp(); toggleScreenshare(); },
                onOpenScreenSharePicker: () => { callPopout().showApp(); openScreenSharePicker(); },
            })}
        </>
    );

    // Under the tiles where the chat window leaves no room for the list of people (hooks/useTileFit).
    const peopleLine = above?.people === 'line' && (
        <CallPeopleLine
            people={offCamera}
            promote={applyPromotion}
            localIdentity={localParticipant?.identity}
            token={token}
            localAvatarUrl={localAvatarUrl}
            remoteAvatarUrl={activeChatAvatarUrl}
            isGroup={isGroup}
            fallbackAvatars={fallbackAvatars}
            alone={!tileFit}
            ringingElement={isRinging ? <DummyRingingTile compact={true} /> : undefined}
            localMutedParticipantIds={localMutedParticipantIds}
            onToggleLocalMute={toggleParticipantLocalMute}
            hiddenVideoIds={hiddenVideoIds}
            hiddenScreenShareIds={hiddenScreenShareIds}
            onHideVideoChange={toggleHideVideo}
            onHideScreenShareChange={toggleHideScreenShare}
            canServerMute={canServerMute}
            onServerMuteTrack={onServerMuteTrack}
        />
    );

    return (
        // Auto-sizes to the height of its tile content. The chat panel hosts this
        // inside a single scroll container, so SidebarConference itself does NOT
        // own a flex-1 / overflow-hidden frame — it just stacks tiles vertically
        // and lets the parent scroll. This is what makes the call section grow
        // with the number of participants instead of staying a fixed slot.
        <motion.div
            className="call-no-select w-full flex flex-col relative"
            initial={instantEnter ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
        >
            <ScreenChoiceDialog
                choice={overlayStatus.kind === 'choose' ? overlayStatus.choice : null}
                preselectId={overlayStatus.kind === 'choose' ? overlayStatus.preselect ?? null : null}
                onPick={answerScreenChoice}
                onDecline={() => answerScreenChoice(null)}
            />
            {/* Ping / packet-loss pill — server/voice-channel calls only.
                Portals into `#call-stats-root` when a stream is focused so
                it stays visible inside the focused banner. DM and group calls
                show no pill here; ping is shown next to the local user's name
                in their ParticipantCard row instead. */}
            {/* Focused stream banner (portalled to #call-focus-root) */}
            <CallViewOverride view={videoAway ? NOTHING_LARGE_HERE : AS_IT_IS}>
            <FocusedStreamBanner
                token={token}
                callSessionId={sessionId}
                isLocalDeafened={isLocalDeafened}
                localMutedParticipantIds={localMutedParticipantIds}
                onToggleLocalMute={toggleParticipantLocalMute}
                isGroup={isGroup}
                fallbackAvatars={fallbackAvatars}
                localAvatarUrl={localAvatarUrl}
                remoteAvatarUrl={activeChatAvatarUrl}
                hiddenVideoIds={hiddenVideoIds}
                hiddenScreenShareIds={hiddenScreenShareIds}
                onHideVideoChange={toggleHideVideo}
                onHideScreenShareChange={toggleHideScreenShare}
                onFocusedStreamChange={onFocusedStreamChange}
                onStopWatchingScreenshare={handleStopWatchingScreenshare}
            />
            </CallViewOverride>

            {/* Fullscreen overlay (portalled to body); the same view again in the call's own window, and the talking person's
                video over a full-screen app. All three draw this room's tracks. */}
            <FullscreenOverlay {...stageProps} />
            <CallPopout title={activeChatTitle ?? ''} overlay={stageProps} controls={popoutControls} onFocused={setAwayFocus} />
            <TalkingVideo callId={sessionId ?? ''} overlay={stageProps} promotedIds={promotedIds} speakOrder={speakOrder} onShown={setAwayFocus} />

            {/* Reconnecting indicator — LiveKit is actively retrying (ICE
                restart, resumed session) after a network blip. No dismiss
                button: it clears itself the moment RoomEvent.Reconnected
                fires, and there's nothing useful for the user to act on
                while it's up other than wait. */}
            {isReconnecting && (
                <motion.div
                    variants={sidebarPillVariants}
                    initial="initial"
                    animate="animate"
                    className="mx-3 mb-1 flex items-center gap-2 px-3 py-2 bg-cl-deep border border-cl-flash/40 rounded-xl text-[11px] text-cl-muted"
                >
                    <WifiOff className="w-3 h-3 text-cl-flash-text shrink-0" />
                    <span className="text-cl-text">{i18n.t('Reconnecting…')}</span>
                </motion.div>
            )}

            {/* Easter egg: alone in the call for a few minutes → Keys echoes.
                Same pill row as Reconnecting; see components/call/AloneEcho.tsx. */}
            <AloneEcho alone={peopleCount === 1 && !isReconnecting} sessionId={sessionId} />

            {/* "Connected but silent" watchdog banner — sustained mismatch
                between what our own pipeline thinks it's producing and what's
                actually reaching the wire (see audioSilenceWatchdog.ts). Not
                dismissable: it clears itself the moment outbound audio
                actually recovers, same as the reconnecting pill above. */}
            {isPipelineSilent && (
                <motion.div
                    variants={sidebarPillVariants}
                    initial="initial"
                    animate="animate"
                    className="mx-3 mb-1 flex items-center gap-2 px-3 py-2 bg-cl-deep border border-cl-flash/40 rounded-xl text-[11px] text-cl-muted"
                >
                    <Mic className="w-3 h-3 text-cl-flash-text shrink-0" />
                    <span className="text-cl-text">
                        {(silenceCause === 'no_rtp' ? i18n.t('Your microphone isn\'t sending any audio — try toggling your mic off and on.') : i18n.t('You appear to be talking, but nothing is being sent — try toggling your mic off and on.'))}
                    </span>
                </motion.div>
            )}

            {/* Mic failure banner — the recovery paths in micDeviceSync all
                fell through, so the mic really is dead. Not auto-dismissed:
                unlike the "Switched to X" notice this is a state the user has
                to act on. */}
            {micError && (
                <motion.div
                    variants={sidebarPillVariants}
                    initial="initial"
                    animate="animate"
                    className="mx-3 mb-1 flex items-center gap-2 px-3 py-2 bg-cl-deep border border-cl-flash/40 rounded-xl text-[11px] text-cl-muted"
                >
                    <Mic className="w-3 h-3 text-cl-flash-text shrink-0" />
                    <span className="text-cl-text">{micError}</span>
                    <ClButton
                        icon
                        variant="ghost"
                        size="sm"
                        onClick={() => setMicError(null)}
                        className="ml-auto"
                    >✕</ClButton>
                </motion.div>
            )}

            {/* Echo detected (utils/echoDetector.ts): small and non-blocking; never shown with echo
                cancellation on, while muted / deafened, or after a dismissal in this call. */}
            {echo.prompt && (
                <motion.div
                    variants={sidebarPillVariants}
                    initial="initial"
                    animate="animate"
                    role="status"
                    className="mx-3 mb-1 flex flex-wrap items-center gap-2 px-3 py-2 bg-cl-deep border border-cl-flash/40 rounded-xl text-[11px] text-cl-muted"
                >
                    <Mic className="w-3 h-3 text-cl-flash-text shrink-0" />
                    <span className="text-cl-text flex-1 min-w-[10rem]">
                        <strong>{ECHO_PROMPT_COPY.title}</strong> — {ECHO_PROMPT_COPY.body}
                    </span>
                    <ClButton size="sm" onClick={echo.accept}>{ECHO_PROMPT_COPY.turnOn}</ClButton>
                    <ClButton size="sm" variant="ghost" onClick={echo.dismiss}>{ECHO_PROMPT_COPY.dismiss}</ClButton>
                    {echo.prompt.offerNever && (
                        <ClButton size="sm" variant="ghost" onClick={echo.neverAskAgain}>{ECHO_PROMPT_COPY.never}</ClButton>
                    )}
                </motion.div>
            )}

            {/* Camera failure banner — the recovery paths in syncCameraDevice
                all fell through. Same pattern as the mic banner above; the
                camera path had none of this before (LiveKit's own recovery
                excludes video from its fallback-device logic, so an
                unplugged/revoked/exclusively-grabbed camera used to converge
                on a silent mute with only a console.warn). */}
            {cameraError && (
                <motion.div
                    variants={sidebarPillVariants}
                    initial="initial"
                    animate="animate"
                    className="mx-3 mb-1 flex items-center gap-2 px-3 py-2 bg-cl-deep border border-cl-flash/40 rounded-xl text-[11px] text-cl-muted"
                >
                    <VideoOff className="w-3 h-3 text-cl-flash-text shrink-0" />
                    <span className="text-cl-text">{cameraError}</span>
                    <ClButton
                        icon
                        variant="ghost"
                        size="sm"
                        onClick={() => setCameraError(null)}
                        className="ml-auto"
                    >✕</ClButton>
                </motion.div>
            )}

            {overloadOffer && <ShareOverloadOffer {...overloadOffer} />}
            {sharerOverlayCard && sharerOverlayCardUp && (
                <ShareOverloadOffer
                    title={sharerOverlayCard.title}
                    body={sharerOverlayCard.body}
                    dismissLabel="Got it"
                    icon={<PenOff size={17} />}
                    cue={false}
                    onDismiss={dismissSharerOverlayCard}
                />
            )}

            {/* Screenshare notice (platform limits, capture failures, codec drift...):
                the same note family as the picker's disclaimers (ShareNotice / ClNote). */}
            {screenShareNotice && (
                <motion.div
                    variants={sidebarPillVariants}
                    initial="initial"
                    animate="animate"
                    className="mx-3 mb-1"
                >
                    <ShareNotice tone={screenShareNotice.tone}
                        onDismiss={() => setScreenShareNotice(null)}
                        action={screenShareNotice.action ? {
                            label: screenShareNotice.action.label,
                            onClick: () => { const run = screenShareNotice.action?.run; setScreenShareNotice(null); run?.(); },
                        } : undefined}
                    >
                        {screenShareNotice.text}
                    </ShareNotice>
                </motion.div>
            )}


            {/* ── Video tiles ────────────────────────────────────────────────────
                In voice-channel mode (noRinging=true) with active video, the tiles
                are portaled to #call-video-root which lives at the very top of the
                ServerContextPanel — above the channel header. This lets the panel's
                own scroll area keep showing the voice-channel list + members while
                the video floats above everything.

                In normal DM/group call mode the tiles render inline in the scroll
                container below (videoTilesRef div), where they're measured for
                the isScrollable → compact-strip decision.

                Visual gap in normal mode:
                  LEFT  = divider2El (4 px) + pl-1 (4 px) = 8 px
                  RIGHT = pr-2 (8 px)                     = 8 px
                In voice-channel mode we use px-2 (8 px each side) to match the
                ServerContextPanel's panel-wide gutter (which mirrors the DM panel),
                keeping the tiles centered. */}

            {/* Portal: video tiles to panel top when camera/screenshare is on in
                voice-channel mode.  The portal is always mounted (when noRinging
                + videoRoot), so AnimatePresence inside can run the exit spring
                when anyVideo flips false — slides the panel content back up too. */}
            {noRinging && videoRoot && ReactDOM.createPortal(<>
                {videoAway && <CallPopoutNote className="mx-2 mt-2" />}
                <AnimatePresence>
                {anyVideo && (
                <motion.div
                    key="video-tiles"
                    className={tileFit ? 'cl-tilefit px-2' : 'flex flex-col gap-2 px-2'}
                    data-small-tiles={smallTiles}
                    // The vertical padding is ANIMATED, not unmounted with the
                    // wrapper. When the only video is focused every tile leaves
                    // the strip (the focus banner has it); removing the wrapper
                    // outright made the whole panel snap up in 0.18 s, out of step
                    // with the tile fade and the banner. Mounted, with its padding
                    // easing to 0 over the same 0.4 s curve the tiles' layout
                    // moves use, everything below glides up with them. (Camera /
                    // share going away entirely still exits as before.)
                    initial={{ height: 0, opacity: 0, paddingTop: 0, paddingBottom: 0 }}
                    animate={{ height: 'auto', opacity: 1, paddingTop: hasPortalVideoTile ? 8 : 0, paddingBottom: hasPortalVideoTile ? 8 : 0 }}
                    exit={{ height: 0, opacity: 0, paddingTop: 0, paddingBottom: 0 }}
                    transition={{ duration: hasPortalVideoTile ? 0.18 : SIDEBAR_GLIDE_S, ease: hasPortalVideoTile ? [0.22, 1, 0.36, 1] : SIDEBAR_GLIDE_EASE }}
                    style={{ overflow: 'hidden', ...tileFitVars }}
                >
                    <LayoutGroup id="portal-video-tiles">
                    <AnimatePresence custom={presenceExit} initial={true}>
                    {/* Your own share — pinned first, same self-view treatment local
                        camera already gets. Confirms what's actually being sent, the
                        way every other call app shows your own share back to you. */}
                    {localShareTile && !isFocusedInSidebar(localParticipant!.identity, Track.Source.ScreenShare) && (
                        <motion.div key="local-screenshare" layout
                            variants={portalTileGlide} initial="initial" animate="animate" exit="exit"
                            transition={portalGlide}>
                            <LocalScreenShareTile
                                p={localParticipant!}
                                source={Track.Source.ScreenShare}
                                localParticipant={localParticipant}
                                token={token}
                                localAvatarUrl={localAvatarUrl}
                                remoteAvatarUrl={localAvatarUrl}
                                isLocalDeafened={isLocalDeafened}
                                isLocalMuted={localMutedParticipantIds.has(localParticipant.identity)}
                                onToggleLocalMute={(v) => toggleParticipantLocalMute(localParticipant.identity, v)}
                                isGroup={isGroup}
                                fallbackAvatars={fallbackAvatars}
                                canServerMute={canServerMute}
                                onServerMuteTrack={onServerMuteTrack}
                            />
                        </motion.div>
                    )}
                    {/* Screenshares — full-width stacked (best for presentations) */}
                    {visibleScreenShareParticipants.map(p => (
                        !isFocusedInSidebar(p.identity, Track.Source.ScreenShare) && (
                            subscribedScreenshares.has(p.identity) ? (
                                <PresenceMotion key={`ss-${p.identity}`} pid={p.identity} surface="share" tracker={presenceTracker} layout
                                    variants={portalTileGlide}
                                    transition={portalGlide}>
                                    <VideoTile
                                        p={p}
                                        source={Track.Source.ScreenShare}
                                        localParticipant={localParticipant}
                                        token={token}
                                        localAvatarUrl={localAvatarUrl}
                                        remoteAvatarUrl={activeChatAvatarUrl}
                                        isLocalDeafened={isLocalDeafened}
                                        isLocalMuted={localMutedParticipantIds.has(p.identity)}
                                        onToggleLocalMute={(v) => toggleParticipantLocalMute(p.identity, v)}
                                        isHiddenVideo={hiddenVideoIds.has(p.identity)}
                                        isHiddenScreenShare={hiddenScreenShareIds.has(p.identity)}
                                        onHideVideoChange={(v) => toggleHideVideo(p.identity, v)}
                                        onHideScreenShareChange={(v) => toggleHideScreenShare(p.identity, v)}
                                        isGroup={isGroup}
                                        fallbackAvatars={fallbackAvatars}
                                        canServerMute={canServerMute}
                                        onServerMuteTrack={onServerMuteTrack}
                                        onStopWatching={() => handleStopWatchingScreenshare(p.identity)}
                                    />
                                </PresenceMotion>
                            ) : (
                                <PresenceMotion key={`ssgate-${p.identity}`} pid={p.identity} surface="share" tracker={presenceTracker} layout
                                    variants={portalTileGlide}
                                    transition={portalGlide}>
                                    <ScreenShareGate
                                        p={p}
                                        localParticipant={localParticipant}
                                        token={token}
                                        // Per-identity, NOT activeChatAvatarUrl — that is the
                                        // CONVERSATION's avatar. In a 1:1 DM it coincides with the
                                        // other person's, which is why "I don't see the person's
                                        // profile picture in the 'watch' screen share button" only
                                        // showed up in groups and servers. fallbackAvatars is keyed
                                        // by identity and pre-seeded from the server member list
                                        // and each participant's own token metadata.
                                        avatarAttachmentId={fallbackAvatars[p.identity] ?? activeChatAvatarUrl}
                                        isLocalDeafened={isLocalDeafened}
                                        isLocalMuted={localMutedParticipantIds.has(p.identity)}
                                        onToggleLocalMute={(v) => toggleParticipantLocalMute(p.identity, v)}
                                        onSubscribed={handleSubscribeScreenshare}
                                        onHideScreenShare={() => toggleHideScreenShare(p.identity, true)}
                                    />
                                </PresenceMotion>
                            )
                        )
                    ))}
                    {/* Camera tiles — vertical stack, one tile per row at full panel
                        width. Matches DM-call layout for visual consistency. Active
                        speaker stays top-most when tiles overflow the visible panel
                        (sortedVisibleRemoteCamParticipants applies the speaker-promotion
                        order). */}
                    {hasCamStripTile && (
                        <motion.div
                            key="cam-strip"
                            layout
                            variants={portalTileGlide}
                            initial="initial"
                            animate="animate"
                            exit="exit"
                            className={tileFit ? 'cl-tilefit-cams' : 'flex flex-col gap-1.5'}
                            transition={portalGlide}
                        >
                            <AnimatePresence custom={presenceExit} initial={false}>
                            {localCam && !isFocusedInSidebar(localParticipant!.identity, Track.Source.Camera) && (
                                <PresenceMotion layout key="local-cam-portal" pid={localParticipant!.identity} surface="cam" tracker={presenceTracker} className="w-full"
                                    variants={camStripTileGlide}
                                    transition={portalGlide}>
                                    <VideoTile
                                        p={localParticipant!}
                                        source={Track.Source.Camera}
                                        localParticipant={localParticipant}
                                        token={token}
                                        localAvatarUrl={localAvatarUrl}
                                        remoteAvatarUrl={localAvatarUrl}
                                        isLocalDeafened={isLocalDeafened}
                                        isLocalMuted={localMutedParticipantIds.has(localParticipant.identity)}
                                        onToggleLocalMute={(v) => toggleParticipantLocalMute(localParticipant.identity, v)}
                                        isGroup={isGroup}
                                        fallbackAvatars={fallbackAvatars}
                                        videoCount={totalCamTiles}
                                        canServerMute={canServerMute}
                                        onServerMuteTrack={onServerMuteTrack}
                                    />
                                </PresenceMotion>
                            )}
                            {sortedVisibleRemoteCamParticipants.map((p) => (
                                !isFocusedInSidebar(p.identity, Track.Source.Camera) && (
                                    <PresenceMotion key={`cam-${p.identity}`} pid={p.identity} surface="cam" tracker={presenceTracker} layout className="w-full"
                                        variants={camStripTileGlide}
                                        transition={portalGlide}>
                                        <VideoTile
                                            p={p}
                                            source={Track.Source.Camera}
                                            localParticipant={localParticipant}
                                            token={token}
                                            remoteAvatarUrl={activeChatAvatarUrl}
                                            isLocalDeafened={isLocalDeafened}
                                            isLocalMuted={localMutedParticipantIds.has(p.identity)}
                                            onToggleLocalMute={(v) => toggleParticipantLocalMute(p.identity, v)}
                                            isHiddenVideo={hiddenVideoIds.has(p.identity)}
                                            isHiddenScreenShare={hiddenScreenShareIds.has(p.identity)}
                                            onHideVideoChange={(v) => toggleHideVideo(p.identity, v)}
                                            onHideScreenShareChange={(v) => toggleHideScreenShare(p.identity, v)}
                                            isGroup={isGroup}
                                            fallbackAvatars={fallbackAvatars}
                                            videoCount={totalCamTiles}
                                            canServerMute={canServerMute}
                                            onServerMuteTrack={onServerMuteTrack}
                                        />
                                    </PresenceMotion>
                                )
                            ))}
                            </AnimatePresence>
                        </motion.div>
                    )}
                    </AnimatePresence>
                    </LayoutGroup>
                    {/* Overflow sentinel for server/voice calls — 1 px div measured against
                        the visible scroll zone to detect a cut-off tile and enable speaker
                        promotion. */}
                    {noRinging && <div ref={videoBottomSentinelRef} style={{ height: 1, flexShrink: 0, pointerEvents: 'none', visibility: 'hidden' }} aria-hidden />}
                </motion.div>
                )}
                </AnimatePresence>
                {peopleLine}
                </>,
                videoRoot
            )}

            {/* Scrollable area: video tiles (non-portal mode) + audio-only cards.
                In voice-channel mode with video the scroll area still shows the
                audio-only participant rows; video tiles are portaled out above. */}
            {/* Horizontal insets, DM / group-DM branch: `px-0` + a scrollbar
                gutter reserved on BOTH edges, NOT the `pl-1 pr-2` this used to
                carry. `overflow-x-hidden` makes `overflow-y` compute to `auto`,
                and the app-wide `scrollbar-width: thin` (index.css) is a
                CLASSIC, space-consuming scrollbar — so once the panel scrolled,
                the content box lost 4px on the left and 8+10=18px on the right.
                That put every full-width video tile 7px left of the panel centre
                with its right edge stopping well short, while everything
                rendered outside this container (the composer, the search field)
                stayed centred — exactly the reported misalignment. Measured in
                Chromium at 280/320/420/560/760px, scrolling and not: before
                L=4/R=18 (off -7) and L=4/R=8 (off -2); after L=R=10, offset 0 in
                every case. `stable` also reserves the gutter when no scrollbar
                is showing, so the tiles do not shift as content grows past the
                fold. The huddle branch keeps its own insets: it portals its
                video tiles out to #call-video-root entirely, so nothing
                width-sensitive lives in here for it.

                Vertical, DM / group-DM branch: `pt-3` fixed the box's OWN
                top/bottom symmetry (it used to be unconditional `pt-0`
                regardless of branch, so this container had 0px above its
                content and 12px below, independent of and in addition to
                whatever #call-sidebar-root (Dashboard.tsx) contributed
                above it). But this box's own symmetry isn't what the user
                actually sees — the very next thing in the DOM after it is
                the search bar's `shrink-0 px-2 py-2` wrapper (Dashboard.tsx),
                which has its OWN 8px top inset stacking visually below the
                video with nothing analogous above it (nothing precedes the
                first tile the same way). `pb-1` (4px, not `pb-3`'s 12px)
                is that 8px deliberately subtracted back out: 4px here +
                8px from the search bar's own py-2 = 12px total below,
                matching pt-3's 12px above exactly. Live-measured down to
                the pixel across several rounds — this box being internally
                symmetric was never the actual goal; matching what renders
                immediately after it is.

                2026-12-12: back to pt-3. The 12-09 ping corner (and its
                8px strip) moved into the call controls' top row (ControlBar
                pingStats, the dock in index.css). */}
            <div
                ref={scrollContainerRef}
                className={`overflow-x-hidden flex flex-col ${noRinging ? 'pt-0 pb-0 px-0 gap-0' : 'pt-3 pb-1 px-0 gap-3'}`}
                style={{
                    display: callCtx?.isFullscreen ? 'none' : undefined,
                    ...(noRinging ? null : { scrollbarGutter: 'stable both-edges' }),
                    ...(!noRinging && peopleLine ? { minHeight: 'var(--cl-call-room)', gap: 0 } : null),
                }}
            >

                {/* Video tiles wrapper — only rendered in normal (non-portal) mode.
                    Measured by videoTilesRef for the isScrollable → compact-strip calc.
                    LayoutGroup scopes the `layout` animations so Framer Motion can
                    smoothly reposition tiles when the speaker-promotion sort fires. */}
                <div ref={tilesRef} className={tileFit && !noRinging ? `cl-tilefit${peopleLine ? ' my-auto' : ''}` : 'flex flex-col gap-3'} style={noRinging ? undefined : tileFitVars ?? undefined} data-small-tiles={noRinging ? undefined : smallTiles}>
                {!noRinging && videoAway && <CallPopoutNote />}
                {!(noRinging && anyVideo) && (
                    <LayoutGroup id="inline-video-tiles">
                    <AnimatePresence custom={presenceExit} initial={true}>
                    {/* Your own share — see the portal branch above for why. */}
                    {localShareTile && !isFocusedInSidebar(localParticipant!.identity, Track.Source.ScreenShare) && (
                        <motion.div key="local-screenshare" layout
                            variants={inlineTileGlide} initial="initial" animate="animate" exit="exit"
                            transition={{ layout: { duration: SIDEBAR_GLIDE_S, ease: SIDEBAR_GLIDE_EASE } }}>
                            <LocalScreenShareTile
                                p={localParticipant!}
                                source={Track.Source.ScreenShare}
                                localParticipant={localParticipant}
                                token={token}
                                localAvatarUrl={localAvatarUrl}
                                remoteAvatarUrl={localAvatarUrl}
                                isLocalDeafened={isLocalDeafened}
                                isLocalMuted={localMutedParticipantIds.has(localParticipant.identity)}
                                onToggleLocalMute={(v) => toggleParticipantLocalMute(localParticipant.identity, v)}
                                isGroup={isGroup}
                                fallbackAvatars={fallbackAvatars}
                                canServerMute={canServerMute}
                                onServerMuteTrack={onServerMuteTrack}
                            />
                        </motion.div>
                    )}
                    {/* Screenshares — always at top, never reorder */}
                    {visibleScreenShareParticipants.map(p => (
                        !isFocusedInSidebar(p.identity, Track.Source.ScreenShare) && (
                            subscribedScreenshares.has(p.identity) ? (
                                <PresenceMotion key={`ss-${p.identity}`} pid={p.identity} surface="share" tracker={presenceTracker} layout
                                    variants={inlineTileGlide}
                                    transition={{ layout: { duration: SIDEBAR_GLIDE_S, ease: SIDEBAR_GLIDE_EASE } }}>
                                    <VideoTile
                                        p={p}
                                        source={Track.Source.ScreenShare}
                                        localParticipant={localParticipant}
                                        token={token}
                                        localAvatarUrl={localAvatarUrl}
                                        remoteAvatarUrl={activeChatAvatarUrl}
                                        isLocalDeafened={isLocalDeafened}
                                        isLocalMuted={localMutedParticipantIds.has(p.identity)}
                                        onToggleLocalMute={(v) => toggleParticipantLocalMute(p.identity, v)}
                                        isHiddenVideo={hiddenVideoIds.has(p.identity)}
                                        isHiddenScreenShare={hiddenScreenShareIds.has(p.identity)}
                                        onHideVideoChange={(v) => toggleHideVideo(p.identity, v)}
                                        onHideScreenShareChange={(v) => toggleHideScreenShare(p.identity, v)}
                                        isGroup={isGroup}
                                        fallbackAvatars={fallbackAvatars}
                                        canServerMute={canServerMute}
                                        onServerMuteTrack={onServerMuteTrack}
                                        onStopWatching={() => handleStopWatchingScreenshare(p.identity)}
                                    />
                                </PresenceMotion>
                            ) : (
                                <PresenceMotion key={`ssgate-${p.identity}`} pid={p.identity} surface="share" tracker={presenceTracker} layout
                                    variants={inlineTileGlide}
                                    transition={{ layout: { duration: SIDEBAR_GLIDE_S, ease: SIDEBAR_GLIDE_EASE } }}>
                                    <ScreenShareGate
                                        p={p}
                                        localParticipant={localParticipant}
                                        token={token}
                                        // Per-identity, NOT activeChatAvatarUrl — that is the
                                        // CONVERSATION's avatar. In a 1:1 DM it coincides with the
                                        // other person's, which is why "I don't see the person's
                                        // profile picture in the 'watch' screen share button" only
                                        // showed up in groups and servers. fallbackAvatars is keyed
                                        // by identity and pre-seeded from the server member list
                                        // and each participant's own token metadata.
                                        avatarAttachmentId={fallbackAvatars[p.identity] ?? activeChatAvatarUrl}
                                        isLocalDeafened={isLocalDeafened}
                                        isLocalMuted={localMutedParticipantIds.has(p.identity)}
                                        onToggleLocalMute={(v) => toggleParticipantLocalMute(p.identity, v)}
                                        onSubscribed={handleSubscribeScreenshare}
                                        onHideScreenShare={() => toggleHideScreenShare(p.identity, true)}
                                    />
                                </PresenceMotion>
                            )
                        )
                    ))}

                    {/* Local camera — pinned above remotes, never promoted */}
                    {localCam && !isFocusedInSidebar(localParticipant!.identity, Track.Source.Camera) && (
                        <PresenceMotion key="local-cam" pid={localParticipant!.identity} surface="cam" tracker={presenceTracker} layout
                            variants={inlineTileGlide}
                            transition={{ layout: { duration: SIDEBAR_GLIDE_S, ease: SIDEBAR_GLIDE_EASE } }}>
                            <VideoTile
                                p={localParticipant!}
                                source={Track.Source.Camera}
                                localParticipant={localParticipant}
                                token={token}
                                localAvatarUrl={localAvatarUrl}
                                remoteAvatarUrl={localAvatarUrl}
                                isLocalDeafened={isLocalDeafened}
                                isLocalMuted={localMutedParticipantIds.has(localParticipant.identity)}
                                onToggleLocalMute={(v) => toggleParticipantLocalMute(localParticipant.identity, v)}
                                isGroup={isGroup}
                                fallbackAvatars={fallbackAvatars}
                                videoCount={totalCamTiles}
                                canServerMute={canServerMute}
                                onServerMuteTrack={onServerMuteTrack}
                            />
                        </PresenceMotion>
                    )}

                    {/* Remote cameras — sorted by active speaker when tiles overflow */}
                    {sortedVisibleRemoteCamParticipants.map((p) => (
                        !isFocusedInSidebar(p.identity, Track.Source.Camera) && (
                            <PresenceMotion key={`cam-${p.identity}`} pid={p.identity} surface="cam" tracker={presenceTracker} layout
                                variants={inlineTileGlide}
                                transition={{ layout: { duration: SIDEBAR_GLIDE_S, ease: SIDEBAR_GLIDE_EASE } }}>
                                <VideoTile
                                    p={p}
                                    source={Track.Source.Camera}
                                    localParticipant={localParticipant}
                                    token={token}
                                    remoteAvatarUrl={activeChatAvatarUrl}
                                    isLocalDeafened={isLocalDeafened}
                                    isLocalMuted={localMutedParticipantIds.has(p.identity)}
                                    onToggleLocalMute={(v) => toggleParticipantLocalMute(p.identity, v)}
                                    isHiddenVideo={hiddenVideoIds.has(p.identity)}
                                    isHiddenScreenShare={hiddenScreenShareIds.has(p.identity)}
                                    onHideVideoChange={(v) => toggleHideVideo(p.identity, v)}
                                    onHideScreenShareChange={(v) => toggleHideScreenShare(p.identity, v)}
                                    isGroup={isGroup}
                                    fallbackAvatars={fallbackAvatars}
                                    videoCount={totalCamTiles}
                                    canServerMute={canServerMute}
                                    onServerMuteTrack={onServerMuteTrack}
                                />
                            </PresenceMotion>
                        )
                    ))}
                    </AnimatePresence>
                    </LayoutGroup>
                )}
                {/* Overflow sentinel — 1 px invisible div at the bottom of video tiles.
                    Measured against the visible scroll zone to detect a cut-off
                    tile and enable active-speaker promotion.

                    marginTop: -13, not -12 — cancels BOTH this flex column's
                    own `gap-3` (12px, inserted before the sentinel same as
                    before any other tile) AND the sentinel's own 1px height,
                    pulling its box fully back onto the last real tile's own
                    bottom edge so it contributes zero net height to the flex
                    column's content box. -12 alone (first pass) canceled the
                    gap but left that last 1px measurably standing — live-
                    measured as an exact 1px remainder against the video's
                    own top gap. The sentinel still renders, still sits last
                    in the DOM, still 1px and hidden — the measurement
                    uses its own box regardless of margin, so its function
                    is untouched; it now visually claims exactly zero space,
                    matching there being nothing analogous above the first
                    tile at all. */}
                {!noRinging && <div ref={videoBottomSentinelRef} style={{ height: 1, marginTop: -13, flexShrink: 0, pointerEvents: 'none', visibility: 'hidden' }} aria-hidden />}
                </div>
                {!noRinging && peopleLine}

                {/* Audio-only cards — inside scroll area, naturally below video tiles.
                    Voice-channel mode (noRinging) uses compact row layout matching
                    the audio-only section; DM/group calls use the centred tile wrap. */}
                {anyVideo && !isScrollable && audioOnlyParticipants.length > 0 && (
                    noRinging ? (
                        /* Voice-channel / huddle mode: participant rows inside a MUI-style card */
                        <div className="rounded-b-xl overflow-hidden bg-white/[0.04] border-x border-b border-white/[0.07]">
                        <div ref={audioOnlyNormalRef} className="flex flex-col w-full">
                            {/* Sync mode, not popLayout: an exiting row collapses IN the
                                card (ROW_VARIANTS) instead of being popped out and clipped by
                                the card's overflow while the card snaps shorter. */}
                            <AnimatePresence initial={true} custom={presenceExit}>
                            {audioOnlyParticipants.map(p => (
                                <PresenceMotion key={p.identity} pid={p.identity} surface="audio" kind="row" tracker={presenceTracker} layout className="w-full"
                                    transition={{ layout: { duration: 0.38, ease: CALL_EASE_ENTER } }}>
                                    <ParticipantCard
                                        p={p}
                                        localParticipant={localParticipant}
                                        token={token}
                                        localAvatarUrl={localAvatarUrl}
                                        remoteAvatarUrl={activeChatAvatarUrl}
                                        isLocalDeafened={isLocalDeafened}
                                        compact={false}
                                        sizeMode="row"
                                        isLocalMuted={localMutedParticipantIds.has(p.identity)}
                                        onToggleLocalMute={(v) => toggleParticipantLocalMute(p.identity, v)}
                                        isHiddenVideo={hiddenVideoIds.has(p.identity)}
                                        isHiddenScreenShare={hiddenScreenShareIds.has(p.identity)}
                                        onHideVideoChange={(v) => toggleHideVideo(p.identity, v)}
                                        onHideScreenShareChange={(v) => toggleHideScreenShare(p.identity, v)}
                                        isGroup={isGroup}
                                        fallbackAvatars={fallbackAvatars}
                                        roleColor={memberRoleColors?.[p.identity] ?? undefined}
                                        roleSecondary={memberRoleSecondary[p.identity]}
                                        canServerMute={canServerMute}
                                        onServerMuteTrack={onServerMuteTrack}
                                        showLocalPing
                                    />
                                </PresenceMotion>
                            ))}
                            </AnimatePresence>
                            {appCards()}
                        </div>
                        </div>
                    ) : (
                    <div
                        ref={audioOnlyNormalRef}
                        data-call-cards=""
                        className="flex flex-row flex-wrap justify-center gap-4 pt-1 pb-1"
                    >
                        <AnimatePresence mode="popLayout" initial={true} custom={presenceExit}>
                        {audioOnlyParticipants.map(p => (
                            <PresenceMotion key={p.identity} pid={p.identity} surface="audio" tracker={presenceTracker} layout
                                variants={tileItemVariants}
                                transition={{ layout: { duration: 0.38, ease: CALL_EASE_ENTER } }}>
                                <ParticipantCard
                                    p={p}
                                    localParticipant={localParticipant}
                                    token={token}
                                    localAvatarUrl={localAvatarUrl}
                                    remoteAvatarUrl={activeChatAvatarUrl}
                                    isLocalDeafened={isLocalDeafened}
                                    compact={false}
                                    sizeMode="normal"
                                    isLocalMuted={localMutedParticipantIds.has(p.identity)}
                                    onToggleLocalMute={(v) => toggleParticipantLocalMute(p.identity, v)}
                                    isHiddenVideo={hiddenVideoIds.has(p.identity)}
                                    isHiddenScreenShare={hiddenScreenShareIds.has(p.identity)}
                                    onHideVideoChange={(v) => toggleHideVideo(p.identity, v)}
                                    onHideScreenShareChange={(v) => toggleHideScreenShare(p.identity, v)}
                                    isGroup={isGroup}
                                    fallbackAvatars={fallbackAvatars}
                                />
                            </PresenceMotion>
                        ))}
                        </AnimatePresence>
                    </div>
                    )
                )}

                {/* The list above is not drawn here: the apps still are. */}
                {anyVideo && (isScrollable || audioOnlyParticipants.length === 0)
                    && appCards('flex flex-col w-full rounded-b-xl overflow-hidden bg-white/[0.04] border-x border-b border-white/[0.07]')}

                {/* Audio-only area for when there are NO video participants.
                    Voice channels (noRinging) use a Discord-style compact list
                    (avatar row + name).  DM/group calls use the centered tile grid. */}
                {!anyVideo && (audioOnlyParticipants.length > 0 || isRinging) && (
                    noRinging ? (
                        /* ── Voice-channel / huddle list mode ───────────────── */
                        /* Participant rows share a single MUI-style card so they
                           "mesh together" with a unified rounded background. */
                        /* The card wrapper fades in after the outer height spring has
                           made room, so the user sees: dark blank space → participant
                           fades in.  initial={false} on the inner AnimatePresence lets
                           participants render at full opacity immediately (they are
                           hidden by the card's opacity:0), which means their height is
                           committed instantly — the spring measures the correct target
                           height on the first frame and the push-down is one motion. */
                        <motion.div
                            className="rounded-b-xl overflow-hidden bg-white/[0.04] border-x border-b border-white/[0.07]"
                            initial={instantEnter ? false : { opacity: 0 }}
                            animate={{ opacity: 1 }}
                            transition={{ duration: 0.3, delay: 0.2, ease: [0.22, 1, 0.36, 1] }}
                        >
                        <div className="flex flex-col w-full">
                            {/* Sync mode + ROW_VARIANTS — see the rows above. */}
                            <AnimatePresence initial={false} custom={presenceExit}>
                            {audioOnlyParticipants.map(p => (
                                <PresenceMotion key={p.identity} pid={p.identity} surface="audio" kind="row" tracker={presenceTracker} className="w-full">
                                    <ParticipantCard
                                        p={p}
                                        localParticipant={localParticipant}
                                        token={token}
                                        localAvatarUrl={localAvatarUrl}
                                        remoteAvatarUrl={activeChatAvatarUrl}
                                        isLocalDeafened={isLocalDeafened}
                                        compact={false}
                                        sizeMode="row"
                                        isLocalMuted={localMutedParticipantIds.has(p.identity)}
                                        onToggleLocalMute={(v) => toggleParticipantLocalMute(p.identity, v)}
                                        isHiddenVideo={hiddenVideoIds.has(p.identity)}
                                        isHiddenScreenShare={hiddenScreenShareIds.has(p.identity)}
                                        onHideVideoChange={(v) => toggleHideVideo(p.identity, v)}
                                        onHideScreenShareChange={(v) => toggleHideScreenShare(p.identity, v)}
                                        isGroup={isGroup}
                                        fallbackAvatars={fallbackAvatars}
                                        roleColor={memberRoleColors?.[p.identity] ?? undefined}
                                        roleSecondary={memberRoleSecondary[p.identity]}
                                        canServerMute={canServerMute}
                                        onServerMuteTrack={onServerMuteTrack}
                                        showLocalPing
                                    />
                                </PresenceMotion>
                            ))}
                            </AnimatePresence>
                            {appCards()}
                        </div>
                        </motion.div>
                    ) : (
                        /* ── DM / group call tile grid ───────────────────────── */
                        <div data-call-cards="" className="flex-1 flex flex-row flex-wrap justify-center items-center content-center gap-x-8 gap-y-6">
                            {/* `layout` on every tile: when someone joins, leaves, or the
                                ringing tile hands over to the person who answered, the
                                others FLIP to their new slots instead of jumping. */}
                            <AnimatePresence mode="popLayout" initial={!instantEnter} custom={presenceExit}>
                            {audioOnlyParticipants.map(p => (
                                <PresenceMotion key={p.identity} pid={p.identity} surface="audio" tracker={presenceTracker} layout
                                    variants={tileItemVariants}
                                    transition={{ layout: { duration: CALL_GLIDE_S, ease: CALL_EASE_GLIDE } }}>
                                    <ParticipantCard
                                        p={p}
                                        localParticipant={localParticipant}
                                        token={token}
                                        localAvatarUrl={localAvatarUrl}
                                        remoteAvatarUrl={activeChatAvatarUrl}
                                        isLocalDeafened={isLocalDeafened}
                                        compact={false}
                                        sizeMode="normal"
                                        isLocalMuted={localMutedParticipantIds.has(p.identity)}
                                        onToggleLocalMute={(v) => toggleParticipantLocalMute(p.identity, v)}
                                        isHiddenVideo={hiddenVideoIds.has(p.identity)}
                                        isHiddenScreenShare={hiddenScreenShareIds.has(p.identity)}
                                        onHideVideoChange={(v) => toggleHideVideo(p.identity, v)}
                                        onHideScreenShareChange={(v) => toggleHideScreenShare(p.identity, v)}
                                        isGroup={isGroup}
                                        fallbackAvatars={fallbackAvatars}
                                        roleColor={memberRoleColors?.[p.identity] ?? undefined}
                                        roleSecondary={memberRoleSecondary[p.identity]}
                                        canServerMute={canServerMute}
                                        onServerMuteTrack={onServerMuteTrack}
                                    />
                                </PresenceMotion>
                            ))}
                            {isRinging && (
                                <motion.div
                                    key="ringing-tile"
                                    layout
                                    transition={{ layout: { duration: CALL_GLIDE_S, ease: CALL_EASE_GLIDE } }}
                                    variants={tileItemVariants}
                                    initial="initial"
                                    animate="animate"
                                    exit="exit"
                                >
                                    <DummyRingingTile compact={false} />
                                </motion.div>
                            )}
                            </AnimatePresence>
                        </div>
                    )
                )}
            </div>

            {/* Compact strip — pinned below scroll area when video tiles need the space */}
            {anyVideo && isScrollable && (
                <motion.div
                    ref={audioOnlyStripRef}
                    variants={sidebarPillVariants}
                    initial="initial"
                    animate="animate"
                >
                    <AudioOnlyStrip
                        participants={audioOnlyParticipants}
                        localParticipant={localParticipant}
                        token={token}
                        localAvatarUrl={localAvatarUrl}
                        remoteAvatarUrl={activeChatAvatarUrl}
                        isLocalDeafened={isLocalDeafened}
                        isGroup={isGroup}
                        fallbackAvatars={fallbackAvatars}
                        localMutedParticipantIds={localMutedParticipantIds}
                        onToggleLocalMute={toggleParticipantLocalMute}
                        hiddenVideoIds={hiddenVideoIds}
                        hiddenScreenShareIds={hiddenScreenShareIds}
                        onHideVideoChange={toggleHideVideo}
                        onHideScreenShareChange={toggleHideScreenShare}
                        ringingElement={isRinging ? <DummyRingingTile compact={true} /> : undefined}
                        canServerMute={canServerMute}
                        onServerMuteTrack={onServerMuteTrack}
                    />
                </motion.div>
            )}

            {/* Pinned control bar — rendered via portal to the chat panel's
                bottom slot. The stats pill lives here too (right-aligned,
                above the controls) unless a focused stream has claimed the
                `#call-stats-root` slot.

                The encryption indicator lives in this SAME portal, right
                above the controls, rather than up with the other pills near
                the top of the call section: for a huddle call, the whole
                rest of this component's tree (`#call-sidebar-root`) is
                CSS-hidden — a dedicated participant list covers that case
                instead (ServerContextPanel / FloatingHuddleCard) — but
                `#call-controlbar-root` is its own separate portal target and
                stays visible regardless.

                Only 'degraded' actually renders here (2026-09-08, per owner
                feedback: the steady-state "Encrypted" pill was a duplicate —
                the Huddle channel row now carries that padlock, derived from
                this same gate, so a live call doesn't say it twice). The
                'connected' case renders nothing: it needs no action and no
                explanation, unlike 'degraded', which is the one state down
                here that still requires telling the user something (this
                device can't currently verify this room's key stayed
                current). See CallEncryptionIndicator.tsx. */}
            {(() => {
                const controlsEl = (
                    <div ref={controlBarRef}>
                        {/* Ordering is deliberate: 'mixed' outranks 'degraded'.
                            'degraded' means this device can't confirm the key
                            stayed current while the call IS encrypted; 'mixed'
                            means part of the call is genuinely in the clear.
                            Showing the milder one over the worse one would be
                            the exact overstatement this indicator exists to
                            stop. Both at once would be noise. */}
                        {encryptionWarning}
                        {localServerMutedAudio && <ServerMutedNotice selfMuted={selfMutedChoice} />}
                        {listeningOnlyUntil !== null && <ListeningOnlyPill until={listeningOnlyUntil} />}
                        <ProximityNotice />
                        <AppSoundNotice />
                        {/* Voice bots in this call (Calls channels in bot mode only; renders nothing otherwise). */}
                        <BotVoiceStrip isLocalDeafened={isDeafenedForUi} />
                        {controlBar()}
                    </div>
                );
                return activeControlsRoot ? ReactDOM.createPortal(controlsEl, activeControlsRoot) : controlsEl;
            })()}

            {/* Screen share picker */}
            {isScreenSharePickerOpen && (
                <ScreenSharePickerModal onSelect={(o) => { if (!o || o.sourceId !== currentShare?.sourceId) forgetScreenAnswer(); return handleScreenShareSelect(o); }} initialResolution={currentShare?.resolution} initialFrameRate={currentShare?.frameRate} initialAudio={currentShare?.audio === true} initialAppAudio={currentShare?.audio === true ? currentShare.appAudio ?? null : null} liveSourceId={currentShare && isPortalSourceId(currentShare.sourceId) ? currentShare.sourceId : null} />
            )}

            {/* Solo inactivity kick dialog — a LIVE countdown with a "Leave Now"
                escape hatch, distinct from SoloKickDialog.tsx (the static
                after-the-fact "you were removed" notice Dashboard.tsx shows on
                the server-authoritative soloKickEvent WS path). This one is the
                PRIMARY trigger (see the "Solo inactivity kick" effect above for
                why); onInactivityWarning tells Dashboard this is happening so
                it can suppress SoloKickDialog if the server's own kick for the
                same session arrives while this is showing/has already fired —
                otherwise the two could show back-to-back for one kick. Kept as
                its own hand-rolled overlay rather than ClModal — it's
                portal-rendered over the call chrome specifically, same shape
                as the other in-call overlays here — just the colors were
                still raw Tailwind. */}
            {inactivityCountdown !== null && (
                <InBothWindows><AloneLeaveDialog
                    minutes={aloneLeaveMinutes(aloneSetting)}
                    secondsLeft={inactivityCountdown}
                    onStay={() => aloneGuard.stay()}
                    onLeaveNow={() => { aloneGuard.disarm(); handleLeave(false); }}
                /></InBothWindows>
            )}
        </motion.div>
    );
};
