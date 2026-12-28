import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { useStableCallback } from '../hooks/useStableCallback';
import { createNsUnavailableHandler } from '../utils/nsUnavailableNotice';
import '@livekit/components-styles';
import {
    LiveKitRoom,
    useLocalParticipant,
    useRoomContext,
} from '@livekit/components-react';
import { VideoPresets, VideoPreset, Track, RoomEvent, DisconnectReason, LocalAudioTrack, type RemoteTrackPublication } from 'livekit-client';
import { annotationStore } from '../utils/annotationStore';
import { useAnnotationTransport } from '../hooks/useAnnotationTransport';
import { AnnotationRequestsDock } from './call/AnnotationRequestsDock';
import { EntranceSoundTransport } from './call/EntranceSoundTransport';
import type { RoomOptions, RoomConnectOptions, LocalTrackPublication, Room } from 'livekit-client';
// LiveKit's E2EE worker + the Annex-B canonicalizer in front of each sender
// stream (a 3-byte start code otherwise fails GCM on every receiver — see
// utils/e2eeAnnexB.ts). Same cryptor, same keys; workers/e2eeWorker.ts.
import e2eeWorkerUrl from '../workers/e2eeWorker?worker&url';
import ReactDOM from 'react-dom';
import { SidebarConference } from './SidebarConference';
import { RemoteE2EEWatcher } from './RemoteE2EEWatcher';
import { isDecryptKeyFailure } from '../utils/callKeyShare';
import { postPublishReady } from '../utils/publishProofApi';
import { EMPTY_REMOTE_ENCRYPTION, type RemoteEncryptionSnapshot } from '../utils/remoteE2EEWatch';
import type { CallEncryptionIndicatorMode } from './server/CallEncryptionIndicator';
import { useCallContextSafe } from '../contexts/CallContext';
import { useNotificationPrefs } from '../contexts/NotificationContext';
import { useEntranceSounds } from './call/useEntranceSounds';
import { useToast } from '../contexts/ToastContext';
import { playSound, playLoopingSound } from '../utils/notificationSounds';
import { micCaptureConstraints, resolveEchoCancellation, resolveMicDeviceId } from '../utils/audioInput';
import { micPublishBitrate, setCallStereo, wantsStereoMic } from '../utils/planMedia';
import { beginMicCall } from '../utils/micChannels';
import type { VoiceSettingsHook } from '../hooks/useVoiceSettings';
import * as voiceProcessorManager from '../utils/voiceProcessorManager';
import { NoiseFloorWatcher, noisePromptApplies, noisePromptAllowed, snoozeNoisePrompt } from '../utils/noiseFloorPrompt';
import { recordMicLevelSecond, resetMicLevelLog } from '../utils/micLevelLog';
import { publishGateCutSecond } from '../utils/gateCut';
import * as audioHealth from '../utils/audioHealth';
import { setCurrentPipelineDbfs, resetPipelineDbfs } from '../utils/micLevelRegistry';
import { decideDisconnectHandling, isDisplacedByOtherConnection } from '../utils/callTransition';
import { shouldPublishMicAtConnect } from '../utils/selfCallIntent';
import { beginActivity, trackActivity } from '../utils/freezeLog';
import { CallDiagnosticsRecorder } from './diagnostics/CallDiagnosticsRecorder';
import { stableE2EEOptions } from '../utils/e2eeRoomOptions';
import { IDR_PPS_CONFIG_KIND } from '../utils/e2eeAnnexB';
import { getE2eeIdrPpsRetryEnabled } from '../utils/streamDiagnosticsPrefs';
import { attachAnnexBStatsLog, attachDataPacketErrorLog, attachAudioLagLog } from '../utils/e2eeWorkerStats';
import { installE2EESenderCodecPin, e2eeWorkerOf, type CodecPinRoom } from '../utils/e2eeSenderCodec';
import { describeE2EEActivationFailure, type E2EEActivationFailure } from '../utils/e2eeActivation';
import { E2EEActivator } from './E2EEActivator';
import { RotatingKeyProvider } from '../utils/e2eeKeyRing';
import { PerIdentityKeyProvider } from '../utils/botVoice/perIdentityKeyProvider';
import { identityFromToken } from '../utils/botVoice/botVoiceKeys';
import { BotVoiceBridge, BotVoiceStore, BotVoiceStoreContext, type BotVoiceConfig } from './call/BotVoice';
import { TrackCueController, type CuePublication, type CueParticipant } from '../utils/callTrackCues';
import { shareHold, attachShareHoldToRoom, type ShareHoldRoom } from '../utils/shareHold';
import { ROSTER_ONLY } from '../utils/callRosterEvents';
import { useCallParticipants } from '../hooks/useCallParticipants';
import { noteRemoteVideoSubscribed } from '../utils/remoteVideoDemand';
import { GamingVideoGuard } from './call/GamingVideoGuard';
import { ShareBoostGuard } from './call/ShareBoostGuard';
import { LocalMediaStopGuard } from './call/LocalMediaStopGuard';
import { CallPerformanceGuard } from './call/CallPerformanceGuard';
import { CallMilestones } from './call/CallMilestones';
import { CallEventMonitor } from './call/CallEventMonitor';
import { GpuRecoveryController } from './call/GpuRecoveryController';
import { publishGrants } from '../utils/livekitPublishGrants';
import { isMediaDeviceUnavailableError, describeMediaDeviceUnavailable } from '../utils/callMediaDeviceErrors';
import { warnIfMacMediaBlocked } from '../utils/macMediaPermission';
import { markCallJoinTrace, finishCallJoinTrace } from '../utils/callJoinTrace';
import { releaseMicPrewarm } from '../utils/micPrewarm';
import { ringbackWanted, createRingbackDriver } from '../utils/ringback';
import { BetaCallMonitor } from './call/BetaCallMonitor';
import { ShareAvSync } from './call/ShareAvSync';
import { beginBetaCall, endBetaCall, noteBetaCallEnd } from '../utils/betaDiagnostics/callSession';
import { reportBeta } from '../utils/betaDiagnostics/reporter';
import { logCallEvent } from '../utils/callEventLog';
import { errorNameOf } from '../utils/betaDiagnostics/sanitize';
import { announceCallConnected } from '../utils/milestones';
import * as i18n from '../i18n';

/**
 * Bridge: attaches the CipherlineVoiceProcessor to the mic track as soon as
 * its publication exists. Must live inside <LiveKitRoom> for useRoomContext.
 *
 * Why an event bridge and not `audioCaptureDefaults.processor`: livekit's
 * module-level createLocalTracks() calls track.setProcessor() before the track
 * has any audioContext, and LocalAudioTrack.setProcessor() hard-throws without
 * one — failing the whole join (the 1.0.12-staging.92 "Call connection failed
 * / Audio context needs to be set on LocalAudioTrack" bug; unchanged through
 * livekit-client 2.22.1). Here the publication already exists, and we pre-seed
 * the guard context ourselves so the throw is impossible regardless of whether
 * the room's own acquireAudioContext() has run yet.
 *
 * Attach is idempotent: getProcessor() short-circuits repeat events (mute
 * cycles restart the same track and keep its processor; a genuinely new track
 * publication arrives processor-less and is bound here). Whether a processor
 * goes on at all is voiceProcessorManager's call: none while every voice stage
 * is off (utils/voiceChain.ts), attached/detached live as stages change.
 */
/**
 * Tells LiveKit's E2EE worker the codec of each of our published video
 * tracks, so its frame cryptor never has to guess where the clear header
 * ends. Without it an H.264 High camera or share is guessed as H.265 as soon
 * as a peer publishes, and the peer gets a keyframe-only slideshow (or
 * nothing). See utils/e2eeSenderCodec.ts. Renders nothing.
 */
/** The call's E2EE worker (module worker), with its Annex-B counts feeding the call event log. */
function makeE2EEWorker(): Worker {
    const w = new Worker(e2eeWorkerUrl, { type: 'module' });
    attachAnnexBStatsLog(w);
    attachDataPacketErrorLog(w);
    attachAudioLagLog(w);
    // Runtime kill switch for the H.264 IDR pps-id retry, read once here (default on); the worker applies it at each sender stream.
    try { w.postMessage({ kind: IDR_PPS_CONFIG_KIND, data: { enabled: getE2eeIdrPpsRetryEnabled() } }); } catch { /* worker gone: default on */ }
    return w;
}

const E2EESenderCodecPin = () => {
    const room = useRoomContext();
    useEffect(() => installE2EESenderCodecPin(
        room as unknown as CodecPinRoom,
        e2eeWorkerOf(room as unknown as Parameters<typeof e2eeWorkerOf>[0]),
        m => console.info(m),
    ), [room]);
    return null;
};

/**
 * Instant join, inside the room: closes out the join once the mic is up.
 *
 * - The first microphone publication ends the join trace and releases the
 *   mic warm-up capture (utils/micPrewarm.ts) — the call's own track now
 *   holds the device.
 * - A mute/deafen pressed on the joining controls AFTER LiveKit had already
 *   started publishing the mic (it starts on SignalConnected, from the
 *   `audio` prop as it stood then) is honoured here by switching that first
 *   publication off. Only that one: a later publish is the user unmuting on
 *   the real controls and must not be undone.
 */
const JoinIntentBridge = ({ audioRequested, silenced, onFirstMic }: { audioRequested: boolean; silenced: boolean; onFirstMic: () => void }) => {
    const room = useRoomContext();
    const latest = useRef({ audioRequested, silenced, onFirstMic });
    useEffect(() => { latest.current = { audioRequested, silenced, onFirstMic }; });
    useEffect(() => {
        let startedWithMic: boolean | null = null;
        let firstMicSeen = false;
        const onSignal = () => { if (startedWithMic === null) startedWithMic = latest.current.audioRequested; };
        const onPublished = (pub: LocalTrackPublication) => {
            if (pub.source !== Track.Source.Microphone || firstMicSeen) return;
            firstMicSeen = true;
            markCallJoinTrace('mic');
            releaseMicPrewarm();
            if (startedWithMic && latest.current.silenced) {
                room.localParticipant.setMicrophoneEnabled(false).catch(() => { /* surfaced by the controls */ });
            }
            latest.current.onFirstMic();
        };
        room.on(RoomEvent.SignalConnected, onSignal);
        room.on(RoomEvent.LocalTrackPublished, onPublished);
        return () => {
            room.off(RoomEvent.SignalConnected, onSignal);
            room.off(RoomEvent.LocalTrackPublished, onPublished);
        };
    }, [room]);
    return null;
};

const MicProcessorBridge = ({ token, voice }: { token: string; voice?: VoiceSettingsHook }) => {
    const room = useRoomContext();
    // Latest-value ref: settings only matter for the one-time constructor
    // (live updates flow through voiceProcessorManager.updateSettings()), so
    // the attach effect must not re-run on every settings render.
    const voiceRef = useRef(voice);
    useEffect(() => { voiceRef.current = voice; });
    const hasVoice = !!voice;

    useEffect(() => {
        if (!hasVoice) return;
        let cancelled = false;

        const attachTo = async (track: LocalAudioTrack) => {
            if (cancelled || track.getProcessor()) return;
            const v = voiceRef.current;
            if (!v) return;
            // The manager attaches the processor now — or, with every voice
            // stage off, leaves the raw capture published and attaches later
            // if one is turned on. A failed attach is logged there and the
            // call continues on the raw mic (the same philosophy as
            // voiceProcessor.init()'s internal hardening).
            await voiceProcessorManager.bindMicTrack(
                token,
                track,
                v.settings,
                (fn) => trackActivity('call:mic-processor', fn),
            );
        };

        const onPublished = (pub: LocalTrackPublication) => {
            if (pub.source === Track.Source.Microphone && pub.track instanceof LocalAudioTrack) {
                void attachTo(pub.track);
            }
        };

        // The mic usually publishes after this effect subscribes (connect +
        // getUserMedia are slow), but scan existing publications so a faster
        // publish can never slip through unattached.
        room.localParticipant.audioTrackPublications.forEach(pub => onPublished(pub));
        room.on(RoomEvent.LocalTrackPublished, onPublished);
        return () => {
            cancelled = true;
            room.off(RoomEvent.LocalTrackPublished, onPublished);
        };
    }, [room, token, hasVoice]);

    return null;
};

/** Bridge: must live inside <LiveKitRoom> to access LiveKit hooks */
const CallSpeakingReporter = ({
    onChange,
    onParticipantCount,
    onParticipantIdentities,
}: {
    onChange: (map: Record<string, boolean>) => void;
    onParticipantCount: (count: number) => void;
    onParticipantIdentities?: (identities: string[]) => void;
}) => {
    const participants = useCallParticipants();
    const { localParticipant } = useLocalParticipant();

    // Stable dependency string avoids excessive re-renders
    const speakingKey = participants.map(p => `${p.identity}:${p.isSpeaking}`).join(',');

    useEffect(() => {
        const map: Record<string, boolean> = {};
        participants.forEach(p => { map[p.identity] = p.isSpeaking; });
        // Include local participant (isSpeaking reflects mic activity)
        if (localParticipant) map[localParticipant.identity] = localParticipant.isSpeaking;
        onChange(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [speakingKey]);

    useEffect(() => {
        onParticipantCount(participants.length);
    }, [participants.length, onParticipantCount]);

    // Who is in the room (identity = user id), for the call-key rotation duty
    // (utils/callKeyShare.ts chooseRotator). Keyed on the sorted list so it
    // fires on joins and leaves only, not on every speaking-state render.
    const identitiesKey = participants.map(p => p.identity).sort().join('\n');
    useEffect(() => {
        onParticipantIdentities?.(identitiesKey ? identitiesKey.split('\n') : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the joined list; the callback is a stable ref-setter
    }, [identitiesKey]);

    return null;
};


interface CallPaneProps {
    livekitUrl: string;
    token: string;
    apiToken: string;
    e2eeKeyB64: string;
    /** The call-key store's epoch for `e2eeKeyB64` (DM/group calls); undefined otherwise. */
    e2eeKeyEpoch?: number;
    onDisconnect: (wasLastPerson?: boolean, deliberate?: boolean, displaced?: boolean) => void;
    /** Forwarded to SidebarConference's onInactivityWarning — see its doc
     *  comment for why Dashboard needs this to avoid a duplicate SoloKickDialog. */
    onInactivityWarning?: (active: boolean) => void;
    onVideoActive?: (active: boolean) => void;
    videoByDefault?: boolean;
    isCallInitiator?: boolean;
    onSpeakingChange?: (map: Record<string, boolean>) => void;
    onParticipantCount?: (count: number) => void;
    /** The room's participant identities (user ids), whenever someone joins or leaves. */
    onParticipantIdentities?: (identities: string[]) => void;
    /** The room cannot decrypt a remote participant's media (wrong or missing key). */
    onDecryptKeyFailure?: () => void;
    localAvatarUrl?: string;
    activeChatAvatarUrl?: string;
    activeChatUserId?: string;
    activeChatTitle?: string;
    sessionId?: string;
    isGroup?: boolean;
    /** Passed through to SidebarConference to skip the ringing state. */
    noRinging?: boolean;
    /** True for a Huddle call — see SidebarConference's isHuddle doc comment
     *  for why this must be forwarded (a huddle's sessionId has no matching
     *  call_sessions row; POSTing it to /calls/:id/end 404s). */
    isHuddle?: boolean;
    onFocusedStreamChange?: (active: boolean) => void;
    /** True while the call is still the active call (activeCall !== null).
     *  Becomes false during the callPaneActive grace window after leaving.
     *  Used to distinguish "root moved because of a view switch" (isActive=true,
     *  safe to re-find) from "root gone because the call ended" (isActive=false,
     *  apply the ghost-prevent guard). */
    isActive?: boolean;
    voice?: VoiceSettingsHook;
    /** userId → hex role colour, forwarded to SidebarConference → ParticipantCard. */
    memberRoleColors?: Record<string, string | null>;
    /** userId → avatar attachment ID for all server members. Pre-seeds fallbackAvatars in SidebarConference. */
    memberAvatarMap?: Record<string, string | null>;
    /** True when the local user has MUTE_MEMBERS in the active server call.
     *  Forwarded all the way to PopoverMenu to show server-mute controls. */
    canServerMute?: boolean;
    /** Forwarded to SidebarConference → ParticipantCard → PopoverMenu. */
    onServerMuteTrack?: (targetUserId: string, trackType: 'audio' | 'video' | 'screenshare' | 'deafen', muted: boolean) => void;
    /** Resolved channel-level permissions for the call's voice/huddle channel.
     *  Forwarded to SidebarConference → ControlBar so SPEAK / VIDEO / SCREEN_SHARE
     *  controls are pre-disabled when denied. Undefined for DM/group calls. */
    channelPermissions?: bigint;
    /** The server this call belongs to (null for DM / group calls): lets the call say "Listening only until..." while timed out there. */
    callServerId?: string | null;
    /** Small in-call encryption indicator, forwarded to SidebarConference.
     *  CallPane only ever mounts once a real key is in hand (Dashboard's mount
     *  gate refuses an empty one), so this is always 'connected' or 'degraded'
     *  — never a loading state, which renders separately, pre-mount, in
     *  Dashboard itself. See CallEncryptionIndicator.tsx. */
    encryptionIndicatorMode: Extract<CallEncryptionIndicatorMode, 'connected' | 'degraded'>;
    /** Fired whenever the set of REMOTE participants publishing unencrypted
     *  media changes. Lets Dashboard downgrade the channel-row padlock, which
     *  otherwise reports only this device's own key state and would stay green
     *  through a partly-plaintext call. See utils/remoteE2EEWatch.ts. */
    onRemoteEncryptionChange?: (snapshot: RemoteEncryptionSnapshot) => void;
    /** Instant join: mute / deafen pressed on Dashboard's joining controls
     *  while this call was still connecting. Until the room connects they are
     *  live (a muted join never asks LiveKit to publish the mic); at Connected
     *  they are latched and handed to SidebarConference to seed its state. */
    /** Heading for the toast shown when this call's connection fails. Dashboard
     *  sets it for a call we were MOVED into ("Couldn't move you to X") so a
     *  failed move says so, rather than a generic connection error. */
    failureTitle?: string;
    joinMuted?: boolean;
    joinDeafened?: boolean;
    /** Fired when the room first reports Connected — Dashboard swaps its
     *  joining controls for the real ones in the same commit. */
    onRoomConnected?: () => void;
    /** Voice bots may join this call (the API said `bot_voice: true` on spawn/join): connect in per-person key mode
     *  so a bot can be given a key that opens nothing but its own voice (spec 20). Fixed for the life of the pane:
     *  LiveKit reads the key mode once, when the Room is built. */
    botVoice?: BotVoiceConfig | null;
}

const CallAudioEffects = ({ isInitiator, noRinging, roomConnected }: { isInitiator?: boolean; noRinging?: boolean; roomConnected: boolean }) => {
    const participants = useCallParticipants(ROSTER_ONLY); // only .length is read — see utils/callRosterEvents.ts
    const prevCountRef = useRef(participants.length);
    const [hasConnectedOnce, setHasConnectedOnce] = useState(false);

    // P2-REND-5: route all cues through playSound so notification prefs are respected.
    const notifPrefs = useNotificationPrefs();
    const notifPrefsRef = useRef(notifPrefs);
    notifPrefsRef.current = notifPrefs;
    // useNotificationPrefs() returns { prefs, updatePrefs, resetPrefs } — the
    // sound settings are nested under .prefs, not flattened onto the hook
    // result. Reading them off the top level yielded undefined for all three,
    // and playSound's `if (prefs && !prefs.sounds_enabled) return` reads that
    // as "sounds are off" — so every call cue in this file was silently
    // no-op'ing. Identical mistake to the one fixed in SidebarConference;
    // TypeScript had been flagging both as TS2339 all along.
    //
    // Hands over the WHOLE prefs object rather than picking out the three
    // fields playSound needed at the time: NotificationPrefs is a superset of
    // SoundsPrefs, and the field-picking version silently dropped
    // `sound_groups` when sound groups were added — which un-gates every cue in
    // this file, all of which live in the collapsed "App sounds" group.
    const soundsPrefs = () => notifPrefsRef.current.prefs;

    useEffect(() => {
        if (participants.length > 1) {
            setHasConnectedOnce(true);
        }
    }, [participants.length]);

    // Play join sound on first mount — this is the "you just joined" cue for
    // DM and group calls (noRinging=false). Those calls start fast enough that
    // the component mounts while the browser still has a user-gesture context.
    //
    // Voice channels and huddles (noRinging=true) mount AFTER an async API
    // round-trip, which resets the autoplay gate. Dashboard.tsx plays the
    // sound immediately on click for those paths instead.
    useEffect(() => {
        if (noRinging) return;
        playSound('join', soundsPrefs());
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Gate participant-count join sounds for 2s after mount. When we join a
    // call that already has people in it, LiveKit discovers those participants
    // sequentially — each discovery increments the count and would otherwise
    // trigger a join sound for every existing member. The 2s window covers the
    // initial participant sync burst; genuine "someone joined after I settled"
    // events happen later and play correctly.
    const soundReadyRef = useRef(false);
    useEffect(() => {
        const t = setTimeout(() => { soundReadyRef.current = true; }, 2000);
        return () => clearTimeout(t);
    }, []);

    useEffect(() => {
        if (participants.length > prevCountRef.current && participants.length > 1) {
            // Someone else joined while we are already in the call.
            if (soundReadyRef.current) {
                playSound('join', soundsPrefs());
            }
        } else if (participants.length < prevCountRef.current) {
            playSound('leave', soundsPrefs());
        }
        prevCountRef.current = participants.length;
    }, [participants.length]);

    // Other people's entrance sounds as they join (listener rules, per-user
    // mute and the global switch live in utils/entranceSoundGate.ts and
    // utils/entrancePrefs.ts). Same 2 s settle window as the join cue above:
    // people already in the call when we arrive are not "joining".
    useEntranceSounds(
        participants.filter(p => !p.isLocal).map(p => p.identity),
        () => soundReadyRef.current,
        soundsPrefs,
    );

    // ── Screenshare + camera start/stop cues ────────────────────────────────
    // Bilateral by construction: every listener below is registered so the
    // SAME handler fires once for whoever performed the action AND once for
    // every other participant's own CallAudioEffects instance — nobody
    // double-hears their own cue, and nobody is left out. Two different
    // wirings make that true, because LiveKit's local/remote event split is
    // not consistent across event types:
    //  - TrackPublished/TrackUnpublished fire for REMOTE participants only —
    //    the Local* variants (LocalTrackPublished/LocalTrackUnpublished) are
    //    the local-only counterpart, so both are registered below.
    //  - TrackMuted/TrackUnmuted fire for BOTH local and remote through the
    //    same RoomEvent — there is no separate Local* variant to also
    //    register (registering one would double-fire the local user).
    // This is why toggleCamera in SidebarConference no longer calls
    // playSound directly (see its comment) — doing so here AND there would
    // double-fire for the actor.
    //
    // Play cue sounds IMMEDIATELY on real start/stop, and suppress them when
    // someone is just republishing (Change Source / Adjust Quality / toggle
    // audio). The sharer broadcasts a small `ss-adjust` data packet right
    // before republishing — we hold an `isAdjusting` flag per identity for a
    // short window after that, which both the TrackUnpublished and the
    // follow-up TrackPublished land inside. No debounce, no lag for genuine
    // events. (Camera has no republish-adjust concept — device switches use
    // restartTrack(), which never unpublishes — so isAdjusting is only ever
    // consulted for ScreenShare below.)
    const room = useRoomContext();
    // In-call annotations: strokes, grants, snapshots over LiveKit data
    // messages (docs/video-annotation-design.md). The hook owns the sockets;
    // nothing is published unless someone draws or asks.
    useAnnotationTransport(room);
    const callCtx = useCallContextSafe();
    // A remote video nobody puts on screen (other view, hidden video, the
    // panel scrolled) gets paused at the SFU instead of decrypted + decoded
    // for nothing; on-screen tiles resume it. See utils/remoteVideoDemand.ts.
    useEffect(() => {
        if (!room) return;
        const onSubscribed = (track: { kind: Track.Kind }, pub: RemoteTrackPublication) => {
            if (track.kind === Track.Kind.Video) noteRemoteVideoSubscribed(pub);
        };
        room.remoteParticipants.forEach(p => p.videoTrackPublications.forEach(pub => {
            if (pub.isSubscribed) noteRemoteVideoSubscribed(pub);
        }));
        room.on(RoomEvent.TrackSubscribed, onSubscribed);
        return () => { room.off(RoomEvent.TrackSubscribed, onSubscribed); };
    }, [room]);
    // Capture the adjusting helpers in a ref so the effect below only depends
    // on `room` — NOT on callCtx's object identity (which changes whenever
    // focus/fullscreen/etc. mutate). Without this, the effect would re-run
    // and reset its 500 ms ready timer every focus toggle, and legitimate
    // start/stop cues that happen to land inside those windows get eaten.
    const ctxRef = useRef(callCtx);
    ctxRef.current = callCtx;
    const readyRef = useRef(false);
    useEffect(() => {
        if (!room) return;

        const onData = (payload: Uint8Array, participant?: { identity: string }) => {
            try {
                const msg = JSON.parse(new TextDecoder().decode(payload));
                // `hold`: the sender also set the republish flag, which covers
                // this gap exactly (utils/shareHold.ts). The timed window here is
                // for publishers on an older build, and would only blur a real
                // stop that follows within it.
                if (msg?.type === 'ss-adjust' && !msg.hold && participant?.identity) {
                    // Grace window longer than the worst-case republish gap in
                    // handleScreenShareSelect (50 ms sleep + stop + start +
                    // native-audio restart ≈ a few hundred ms). 2s is generous
                    // without being long enough to mask genuine stop cues.
                    ctxRef.current?.markAdjusting(participant.identity, 2000);
                }
            } catch { /* ignore malformed packets */ }
        };

        // Mirror for the sharer themselves — LiveKit doesn't deliver a
        // participant's own data packets back, so SidebarConference fires
        // this window event alongside the data broadcast.
        const onLocalAdjust = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (detail?.identity && !detail.hold) ctxRef.current?.markAdjusting(detail.identity, 2000);
        };

        // Which cue each camera / share event plays lives in
        // callTrackCues.TrackCueController (unit-tested there):
        //  - share stop is delayed SHARE_STOP_DELAY_MS and cancelled by a
        //    ParticipantDisconnected (LiveKit unpublishes BEFORE it on a leave,
        //    which earns its own leave cue);
        //  - camera never cues on unpublish — turning a camera off is a mute
        //    (setCameraEnabled(false) never unpublishes); a camera unpublish is
        //    a leave or one of OUR republishes;
        //  - a republish (H.265 negotiation / the "Allow H.265" toggle, codec
        //    swap, hardware-encoder fallback, layering change) is a new
        //    publication of a source that was already on, recognised from
        //    what every listener sees — the old publication still present, or
        //    the same source unpublished moments ago — and plays nothing for
        //    anyone. Subscribing, pausing (remoteVideoDemand), layer and focus
        //    changes never publish, so they never cue.
        const cues = new TrackCueController({
            isReady: () => readyRef.current,
            isAdjusting: identity => !!ctxRef.current?.isAdjusting(identity) || shareHold.isGapExpected(identity),
            play: cue => playSound(cue, soundsPrefs()),
            now: () => Date.now(),
            setTimer: (fn, ms) => setTimeout(fn, ms),
            clearTimer: t => clearTimeout(t as ReturnType<typeof setTimeout>),
            sources: { camera: Track.Source.Camera, screenShare: Track.Source.ScreenShare },
        });
        // Your own camera cue is played on the press (SidebarConference's
        // toggleCamera), so the Room events skip the LOCAL camera; everyone
        // else's camera, and your own screen share, still cue from here.
        const isLocalCamera = (pub: CuePublication): boolean =>
            pub.source === Track.Source.Camera
            && !!room.localParticipant
            && room.localParticipant.getTrackPublication(Track.Source.Camera) === (pub as unknown);
        const onTrackPublished = (pub: CuePublication, participant: CueParticipant) => {
            if (isLocalCamera(pub)) return;
            cues.trackPublished(pub, participant);
        };
        const onTrackUnpublished = (pub: CuePublication, participant: CueParticipant) => cues.trackUnpublished(pub, participant);
        // RoomEvent.TrackMuted/TrackUnmuted fire for BOTH local and remote
        // participants through the same registration (no Local* variant to
        // add); the controller filters to Camera, which keeps a microphone
        // mute local-only (see SidebarConference's toggleMic).
        const onTrackMuted = (pub: CuePublication) => { if (!isLocalCamera(pub)) cues.trackMuted(pub); };
        const onTrackUnmuted = (pub: CuePublication) => { if (!isLocalCamera(pub)) cues.trackUnmuted(pub); };
        const onParticipantDisconnected = (participant: { identity: string }) => cues.participantDisconnected(participant);

        // Re-arm the ready gate around a full LiveKit reconnect. On a full
        // reconnect (as opposed to the common fast-resume path) the Room tears
        // down and re-adds every remote participant internally, which can
        // re-fire TrackPublished for tracks that were already on before the
        // blip — identical in shape to the join-storm this gate already
        // exists for. Closing the gate the instant reconnection starts, and
        // reopening it 500ms after the Room says it's back (same settle
        // window as the initial mount below), keeps a network hiccup from
        // replaying camera_on/screenshare_on cues for people who were already
        // there.
        let reconnectReadyTimer: ReturnType<typeof setTimeout> | undefined;
        const onReconnecting = () => {
            readyRef.current = false;
            if (reconnectReadyTimer) clearTimeout(reconnectReadyTimer);
        };
        const onReconnected = () => {
            reconnectReadyTimer = setTimeout(() => { readyRef.current = true; }, 500);
        };

        // `RoomEvent.*Published` fires for BOTH local and remote participants.
        // The LocalTrack* variants also exist — register those separately so
        // the sharer hears their own start/stop cues too.
        room.on(RoomEvent.DataReceived, onData);
        room.on(RoomEvent.TrackPublished,   onTrackPublished);
        room.on(RoomEvent.TrackUnpublished, onTrackUnpublished);
        room.on(RoomEvent.LocalTrackPublished,   onTrackPublished);
        room.on(RoomEvent.LocalTrackUnpublished, onTrackUnpublished);
        room.on(RoomEvent.TrackMuted,   onTrackMuted);
        room.on(RoomEvent.TrackUnmuted, onTrackUnmuted);
        room.on(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
        room.on(RoomEvent.Reconnecting, onReconnecting);
        room.on(RoomEvent.Reconnected,  onReconnected);
        window.addEventListener('cipherline:ss-adjust', onLocalAdjust);
        // After the cue listeners, which must see the state from before each event.
        const detachShareHold = attachShareHoldToRoom(room as unknown as ShareHoldRoom);
        // A hold that ended with no stream to resume is the stop the cue was held back for.
        const offHoldEnded = shareHold.onEnded((_identity, end) => {
            // 'stopped': a real stop right after a republish - its own unpublish cue was held back while the hold was open.
            if (end === 'timeout' || end === 'cancelled' || end === 'stopped') cues.shareHoldClosed();
        });

        // Defer enabling the cues past the first microtask so publications
        // already in progress at mount time don't play a spurious "started".
        const readyTimer = setTimeout(() => { readyRef.current = true; }, 500);

        return () => {
            clearTimeout(readyTimer);
            if (reconnectReadyTimer) clearTimeout(reconnectReadyTimer);
            readyRef.current = false;
            offHoldEnded();
            detachShareHold();
            // Flush any still-pending screenshare-end cues so we don't leak them.
            cues.dispose();
            room.off(RoomEvent.DataReceived, onData);
            room.off(RoomEvent.TrackPublished,   onTrackPublished);
            room.off(RoomEvent.TrackUnpublished, onTrackUnpublished);
            room.off(RoomEvent.LocalTrackPublished,   onTrackPublished);
            room.off(RoomEvent.LocalTrackUnpublished, onTrackUnpublished);
            room.off(RoomEvent.TrackMuted,   onTrackMuted);
            room.off(RoomEvent.TrackUnmuted, onTrackUnmuted);
            room.off(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
            room.off(RoomEvent.Reconnecting, onReconnecting);
            room.off(RoomEvent.Reconnected,  onReconnected);
            window.removeEventListener('cipherline:ss-adjust', onLocalAdjust);
        };
    }, [room]);

    // Outgoing ringback (utils/ringback.ts). With instant join this component
    // is up before the room is, so it no longer rings at mount: only once the
    // room is Connected AND we started the call (the start request created
    // the session and rang the callee — a failed start never reaches here).
    // Stops on answer (count > 1), after RINGBACK_MAX_MS, and when this unmounts
    // (declined / cancelled / left / failed all tear CallPane down).
    // playLoopingSound returns a no-op stopper when the category is muted.
    const ringWanted = ringbackWanted({
        isInitiator: !!isInitiator,
        noRinging: !!noRinging,
        roomConnected,
        participantCount: participants.length,
        hasConnectedOnce,
    });
    const [ringback] = useState(() => createRingbackDriver());
    useEffect(() => { ringback.update(ringWanted, () => playLoopingSound('ringing', soundsPrefs())); }, [ringback, ringWanted]);
    useEffect(() => () => ringback.dispose(), [ringback]);

    // The streamer's Allow / Decline, visible in every view (the per-tile
    // menu only exists on their own focused tile). Empty until someone asks.
    return <AnnotationRequestsDock me={room.localParticipant.identity} />;
};

export const CallPane = ({
    livekitUrl,
    token,
    apiToken,
    e2eeKeyB64,
    e2eeKeyEpoch,
    onDisconnect,
    onInactivityWarning,
    videoByDefault = false,
    isCallInitiator,
    onSpeakingChange,
    onParticipantCount,
    onParticipantIdentities,
    onDecryptKeyFailure,
    localAvatarUrl,
    activeChatAvatarUrl,
    activeChatUserId,
    activeChatTitle,
    sessionId,
    isGroup,
    noRinging,
    isHuddle,
    onFocusedStreamChange,
    voice,
    memberRoleColors,
    memberAvatarMap,
    canServerMute,
    onServerMuteTrack,
    isActive = true,
    channelPermissions,
    callServerId,
    encryptionIndicatorMode,
    onRemoteEncryptionChange,
    failureTitle,
    joinMuted = false,
    joinDeafened = false,
    onRoomConnected,
    botVoice = null,
}: CallPaneProps) => {
    // Per-person key mode needs our own LiveKit identity before connecting (keys are installed per identity).
    // VITE_BOT_VOICE=0 is a build-time kill switch back to the shared-key mode.
    const [botMode] = useState<{ provider: PerIdentityKeyProvider; myIdentity: string; store: BotVoiceStore } | null>(() => {
        if (!botVoice || import.meta.env.VITE_BOT_VOICE === '0') return null;
        const me = identityFromToken(token);
        if (!me) return null;
        return { provider: new PerIdentityKeyProvider(me, botVoice.channelId), myIdentity: me, store: new BotVoiceStore() };
    });
    const [keyProvider] = useState<RotatingKeyProvider | PerIdentityKeyProvider>(() => botMode?.provider ?? new RotatingKeyProvider());

    // ── Instant join ─────────────────────────────────────────────────────
    // The in-call UI (SidebarConference: tiles + the real ControlBar) mounts
    // when the room reports Connected. Until then Dashboard's joining
    // controls own the bar, so the two can never both show. SidebarConference
    // is already built to mount into a live room — it remounts mid-call every
    // time its portal target moves — so mounting it at Connected instead of
    // at CallPane mount changes nothing it depends on.
    const [roomConnected, setRoomConnected] = useState(false);
    /** The room reported Connected (before the UI handover — see handoverRef). */
    const [rtcConnected, setRtcConnected] = useState(false);
    const [latchedIntent, setLatchedIntent] = useState<{ muted: boolean; deafened: boolean } | null>(null);
    const joinIntent = latchedIntent ?? { muted: joinMuted, deafened: joinDeafened };
    // When the handover happens. Not at Connected itself: right then the mic
    // is still publishing, and the real entry would show "mic off" for that
    // moment (useIsMicMuted → muteBadge: connected + no mic track = muted)
    // and then drop it — a flicker on exactly the row the user is watching.
    // So: at Connected when no mic is coming (muted/deafened/listen-only
    // join), else at the first mic publication, else HANDOVER_MIC_WAIT_MS
    // after Connected at the latest (a slow device must not hold the call UI —
    // and with it the remote audio, which plays from SidebarConference — back).
    const handoverRef = useRef({ connected: false, micUp: false, done: false, timer: 0 });
    // What SidebarConference seeds its mute/deafen state from on its FIRST
    // mount only. Cleared once that mount has happened (CallSidebarPortal
    // reports it), so a later mid-call remount — the portal target moves on
    // navigation — starts from the live room state instead of re-applying a
    // join-time intent the user has since changed on the real controls.
    const [sidebarSeed, setSidebarSeed] = useState<{ muted: boolean; deafened: boolean } | null>(null);
    const clearSidebarSeed = useCallback(() => setSidebarSeed(null), []);

    // ── Render isolation from Dashboard ─────────────────────────────────────
    // Dashboard (the app-wide monolith) renders this component inline, so it
    // re-renders on EVERY Dashboard state change — a message arriving, a
    // typing indicator, a presence update, every navigation click. Each of
    // those used to cascade through <LiveKitRoom> into the whole call UI
    // (SidebarConference: every tile, card, control bar, focused banner),
    // because three of the props it forwards were fresh closures / fresh `{}`
    // on every Dashboard render. The call UI is memoized below; these make its
    // props actually stable: callbacks go through a latest-value ref (always
    // calls the newest Dashboard handler, identity never changes), and an
    // empty member map collapses to one shared constant.
    const latestCallbacksRef = useRef({ onDisconnect, onInactivityWarning, onServerMuteTrack });
    useLayoutEffect(() => {
        latestCallbacksRef.current = { onDisconnect, onInactivityWarning, onServerMuteTrack };
    });
    // `deliberate` only ever comes from SidebarConference's Leave button / hotkey;
    // every call made from this file (a LiveKit disconnect, a failed connect)
    // passes none, so those can never read as the user choosing to leave.
    const stableOnLeave = useCallback((wasLastPerson?: boolean, deliberate?: boolean) => {
        if (deliberate) noteBetaCallEnd('user');
        latestCallbacksRef.current.onDisconnect(wasLastPerson, deliberate);
    }, []);
    const stableOnInactivityWarning = useCallback((active: boolean) => {
        latestCallbacksRef.current.onInactivityWarning?.(active);
    }, []);
    const stableOnServerMuteTrack = useCallback((targetUserId: string, trackType: 'audio' | 'video' | 'screenshare' | 'deafen', muted: boolean) => {
        latestCallbacksRef.current.onServerMuteTrack?.(targetUserId, trackType, muted);
    }, []);
    const stableRoleColors = memberRoleColors && Object.keys(memberRoleColors).length > 0 ? memberRoleColors : EMPTY_MEMBER_MAP;
    const stableAvatarMap = memberAvatarMap && Object.keys(memberAvatarMap).length > 0 ? memberAvatarMap : EMPTY_MEMBER_MAP;

    // Which remote participants are sending in the clear (older build, no
    // call-E2EE support). Observed, never enforced — see RemoteE2EEWatcher.
    const [remoteEncryption, setRemoteEncryption] = useState<RemoteEncryptionSnapshot>(EMPTY_REMOTE_ENCRYPTION);
    // Annotations are call-scoped and never persisted: everything drawn on
    // any tile dies with the call. CallPane mounts/unmounts in lockstep with
    // activeCall (see Dashboard), so its unmount is "the call ended".
    useEffect(() => () => { annotationStore.reset(); }, []);
    // Closed-beta call summary: one per CallPane (= one per call). The end is
    // deferred a tick so React StrictMode's dev-only mount→unmount→mount probe
    // ends nothing (the remount begins a newer call, and the stale token is
    // ignored).
    const [betaCallType] = useState<'dm' | 'group' | 'channel'>(() => (noRinging ? 'channel' : isGroup ? 'group' : 'dm'));
    const [betaE2ee] = useState(() => !!e2eeKeyB64);
    useEffect(() => {
        const t = beginBetaCall({ callType: betaCallType, e2ee: betaE2ee });
        return () => { window.setTimeout(() => endBetaCall(t), 0); };
    }, [betaCallType, betaE2ee]);
    // Performance log (Settings → Advanced): label UI stalls that happen
    // while this call is joining / live, so a capture from a user's machine
    // says "during call join" or "in a call" instead of nothing.
    const endJoinActivityRef = useRef<(() => void) | null>(null);
    useEffect(() => {
        const endInCall = beginActivity('call:in-call');
        const endJoin = beginActivity('call:join');
        endJoinActivityRef.current = endJoin;
        const joinCap = window.setTimeout(endJoin, 20_000); // never label a whole call as "joining"
        return () => { window.clearTimeout(joinCap); endJoin(); endInCall(); };
    }, []);
    const toast = useToast();
    // One watcher per call (this component is keyed by the call): the prompt shows at most once per call.
    const noiseWatcherRef = useRef(new NoiseFloorWatcher());
    /** "Noise suppression unavailable" handler: shows its toast at most once per call (this pane = one call). */
    const nsUnavailableRef = useRef<(() => void) | null>(null);

    // ── Capture device ids, ONCE, at mount ────────────────────────────────────
    // These are deliberately NOT reactive and deliberately NOT in roomOptions'
    // dependency array. @livekit/components-react's useLiveKitRoom recreates the
    // whole Room whenever JSON.stringify(options) changes:
    //
    //     useEffect(() => { setRoom(passedRoom ?? new Room(options)) },
    //               [passedRoom, JSON.stringify(options, replacer)])
    //
    // and its sibling cleanup disconnects the outgoing room. So while
    // audioCaptureDefaults.deviceId tracked the live setting, picking a
    // different mic mid-call silently tore down the entire call — new
    // PeerConnection, full renegotiation, everyone saw you leave and rejoin —
    // rather than swapping the input.
    //
    // Live device changes are applied in place instead, by SidebarConference's
    // switchActiveDevice sync (which also handles unplugged devices and OS
    // default changes). Only the INITIAL capture device belongs here.
    // Lazy useState rather than a ref: same capture-once semantics, but reading
    // a ref during render is (correctly) flagged by react-hooks/refs.
    const [initialMicDeviceId] = useState(() => resolveMicDeviceId(voice?.settings.micDeviceId));
    // Echo cancellation is frozen the same way, for the same reason (a changed
    // roomOptions recreates the Room). Toggling it mid-call is applied to the
    // live capture by SidebarConference (micDeviceSync.applyCapture).
    const [initialEchoCancellation] = useState(() => resolveEchoCancellation(voice?.settings.echoCancellation));
    // Stereo mic (Ultra) is fixed at join too: the mic is published with it.
    const [initialStereo] = useState(() => {
        const stereo = wantsStereoMic(voice?.settings);
        setCallStereo(stereo);
        beginMicCall(voice?.settings.micDeviceId ?? '');
        return stereo;
    });
    useEffect(() => {
        setCallStereo(initialStereo);
        return () => setCallStereo(false);
    }, [initialStereo]);
    const [initialCameraDeviceId] = useState(() => voice?.settings.cameraDeviceId || undefined);

    // ── Connection-failure / timeout guard ────────────────────────────────
    // LiveKitRoom's `connect={true}` starts negotiating the instant this
    // component mounts. Two ways that can silently go nowhere: an explicit
    // WebRTC/signaling error (onError fires), or the connection just hangs
    // (bad NAT/firewall traversal, dead SFU) with neither onConnected nor
    // onError ever firing — the user would be stuck on "Connecting…"
    // forever with no feedback. Guard both: a hard timeout as a backstop,
    // plus onError for the cases that do report themselves.
    //
    // Refs (not state) so nothing here re-triggers a render or restarts the
    // timer on unrelated prop changes — this must fire exactly once per
    // mount. Dashboard gives CallPane a fresh `key={call.id}` per join, so
    // a new attempt is always a fresh mount or a fresh timer.
    const hasConnectedRef = useRef(false);
    const hasFailedRef = useRef(false);
    // Latest title, read at failure time: failConnection is also called from a
    // mount-time timer whose closure would otherwise see the first render's prop.
    const failureTitleRef = useRef(failureTitle);
    useLayoutEffect(() => { failureTitleRef.current = failureTitle; });
    const failConnection = (message: string, stage: 'ice' | 'connect' = 'connect', err?: unknown) => {
        if (hasFailedRef.current || hasConnectedRef.current) return;
        hasFailedRef.current = true;
        // Beta diagnostics: the stage and the error's NAME only, never its message.
        noteBetaCallEnd('error');
        const errName = errorNameOf(err);
        reportBeta('call_join_failed', { stage: errName === 'NotAllowedError' ? 'permission' : stage, ...(errName ? { name: errName } : {}) });
        toast.push({ kind: 'error', title: failureTitleRef.current ?? i18n.t('Call connection failed'), message });
        // stableOnLeave, not onDisconnect: this runs from a mount-time timer,
        // and the render-time closure it would capture is the FIRST render's.
        stableOnLeave();
    };
    // Fail CLOSED on any E2EE activation failure — before OR after connect
    // (unlike failConnection, this is not gated on hasConnectedRef: a worker
    // that never acknowledges, or a track that the server records as
    // plaintext, can only be observed once we are connected). Leaving the
    // call is the only honest option: the UI presents every keyed call as
    // end-to-end encrypted, and a call that continues unencrypted under that
    // badge is strictly worse than a dropped one the user can retry. There is
    // no plaintext fallback and there must never be one.
    const failEncryption = (failure: E2EEActivationFailure) => {
        if (hasFailedRef.current) return;
        hasFailedRef.current = true;
        noteBetaCallEnd('error');
        if (hasConnectedRef.current) reportBeta('call_e2ee_error', { stage: 'activation', reason: failure.kind });
        else reportBeta('call_join_failed', { stage: 'e2ee_key', reason: failure.kind });
        console.error('[CallPane] E2EE activation failed — leaving the call rather than continuing unencrypted:', failure);
        toast.push({ kind: 'error', title: i18n.t('Call not encrypted'), message: describeE2EEActivationFailure(failure) });
        stableOnLeave();
    };
    useEffect(() => {
        const CONNECT_TIMEOUT_MS = 15000;
        const timer = window.setTimeout(() => {
            // Reliability audit (Phase L): a hard timeout this early is the
            // signature of ICE never completing at all, not a slow-but-
            // working connection — the most common real cause is a firewall
            // (corporate/campus/hotel) blocking LiveKit's media ports
            // outright, which no amount of retrying fixes client-side (see
            // livekit.prod.yaml's `turn:` block for the server-side TURN
            // fallback this hints at, when the server has it configured).
            failConnection(i18n.t('Couldn\'t connect — check your network and try again. If you\'re on a restrictive network (corporate/hotel Wi-Fi, some VPNs), it may be blocking the call\'s connection.'), 'ice');
        }, CONNECT_TIMEOUT_MS);
        return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // The room key is installed on `keyProvider` by <E2EEActivator> below —
    // the SAME component that activates encryption — so "key installed" is a
    // promise activation awaits, not a separate effect it races. Nothing else
    // may put a key on the provider (pinned by e2eeActivationWiring.test.ts).

    // ── Voice processor callbacks ─────────────────────────────────────────
    // Cheap to re-point on every render — see voiceProcessorManager's
    // stableCallbacks indirection for why this doesn't need to be memoized
    // against the processor's own lifecycle.
    useEffect(() => {
        voiceProcessorManager.updateCallbacks({
            onVadProbability: voice?.setVadProbability,
            onInputLevel: (dbfs) => {
                voice?.setCurrentInputLevel(dbfs);
                setCurrentPipelineDbfs(dbfs);
            },
            onNsAutoBypass: (active) => {
                audioHealth.recordNsAutoBypass(active);
                toast.push(active ? {
                    key: 'call-ns-auto-bypass', // paused <-> resumed replace each other; never stack
                    kind: 'warning',
                    title: i18n.t('Noise suppression paused'),
                    message: i18n.t('Your device is under heavy load — background noise may come through until it recovers.'),
                    durationMs: 0, // sticky while active
                } : {
                    key: 'call-ns-auto-bypass',
                    kind: 'success',
                    title: i18n.t('Noise suppression resumed'),
                    message: i18n.t('Back to normal.'),
                });
            },
            // Once per call (the handler is created once per pane; see nsUnavailableNotice).
            onNsUnavailable: () => {
                (nsUnavailableRef.current ??= createNsUnavailableHandler({
                    recordTelemetry: () => audioHealth.recordNsUnavailable(),
                    push: (t) => toast.push(t),
                }))();
            },
            onNsLoadFallback: ({ underrunMs, underrunEvents }) => {
                audioHealth.recordNsLoadFallback();
                logCallEvent('ns_load_fallback', { from: 'strong', to: 'light', underrun_ms: underrunMs, underrun_events: underrunEvents });
                reportBeta('call_audio_overload', { action: 'ns_light', ns: 'strong', underrun_ms: underrunMs });
                toast.push({
                    key: 'call-audio-fallback', // "for the rest of this call" notices: the newest replaces the last
                    kind: 'info',
                    title: i18n.t('Switched to Light noise suppression'),
                    message: i18n.t('Your PC is too busy to run Strong noise suppression smoothly, so Light is on for the rest of this call. Pick a mode in Settings to change it.'),
                });
            },
            onEngineFallback: () => {
                logCallEvent('mic_engine', { engine: 'legacy', reason: 'fallback' });
                toast.push({
                    key: 'call-audio-fallback', // "for the rest of this call" notices: the newest replaces the last
                    kind: 'info',
                    title: i18n.t('Switched to basic audio processing'),
                    message: i18n.t('The audio engine hit a problem, so a simpler chain is on for the rest of this call. Your voice kept going the whole time.'),
                });
            },
            onNativeFallback: ({ reason }) => {
                logCallEvent('mic_engine', { engine: 'v2', engine_native: false, reason: 'native_fallback', native_reason: reason });
                toast.push({
                    key: 'call-audio-fallback', // "for the rest of this call" notices: the newest replaces the last
                    kind: 'info',
                    title: i18n.t('Strong has switched to Light'),
                    message: i18n.t('This PC could not keep up with Strong, so Light is on for the rest of this call. Your voice kept going the whole time.'),
                });
            },
            onAudioRender: ({ underrunMs, underrunEvents, windowS, ns }) => {
                audioHealth.recordRenderUnderrun(underrunMs);
                logCallEvent('audio_render', { underrun_ms: underrunMs, underrun_events: underrunEvents, window_s: windowS, ns });
            },
            onNoiseFloor: (minDb) => {
                const st = voice?.settings;
                if (!st) return;
                if (!noiseWatcherRef.current.observe(minDb, noisePromptApplies(st))) return;
                const now = Date.now();
                if (!noisePromptAllowed(now)) return;
                snoozeNoisePrompt(now);
                toast.push({
                    kind: 'info',
                    title: i18n.t('Lots of background noise'),
                    message: i18n.t('There\'s a lot of background noise. Switch to Strong noise suppression?'),
                    durationMs: 20000,
                    action: {
                        label: i18n.t('Switch'),
                        onClick: () => {
                            voice?.setNoiseSuppression(true);
                            voice?.setNoiseSuppressionMode('strong');
                        },
                    },
                });
            },
            onNsStats: (stats) => audioHealth.recordNsStats(stats),
            onAgcStats: (stats) => audioHealth.recordAgcStats(stats),
            onMicLevelStats: (stats) => recordMicLevelSecond(stats),
            // The gate's voice-vs-gate counts, for the "your voice gate may be cutting you off" prompt (useGateCutPrompt).
            onGateCut: (sec) => publishGateCutSecond(sec),
        });
    }, [voice, toast]);

    // ── Audio health diagnostics ────────────────────────────────────────────
    // Reset counters at the start of every call so a previous call's underrun/
    // bypass counts don't bleed into this one's — and log a one-line summary
    // on disconnect, so a regression in the fixes from this pass (repeated
    // underruns, auto-bypass trips, an unavailable pipeline) shows up in logs
    // even when nobody happened to notice it live.
    useEffect(() => {
        audioHealth.resetForCall();
        resetMicLevelLog();
        resetPipelineDbfs();
    }, []);

    // ── Voice processor teardown ──────────────────────────────────────────
    // Backstop for onDisconnected below — covers paths where the room
    // disconnects without that callback firing (e.g. an error before
    // connection) or the component unmounts directly.
    useEffect(() => {
        return () => { void voiceProcessorManager.destroyForCall(token); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // ICE config. Do NOT pass `iceServers` here, not even an empty array.
    // livekit-client only applies the SFU's JoinResponse ICE list when the
    // client config has NO `iceServers` key (RTCEngine.makeRTCConfiguration:
    // `if (serverResponse.iceServers && !rtcConfig.iceServers)`), and `![]` is
    // false, so `iceServers: []` silently discarded the server's STUN AND its
    // TURN relay (turn.cipherline.chat, 5349/TLS + 3478/UDP, enabled on prod).
    // Result: on any network where direct UDP to 7882 does not work (most VPNs,
    // reported on Linux 2026-12-20) there was no relay to fall back to, ICE
    // timed out at 15 s. livekit-client has no built-in public STUN default
    // (`rtcConfig = {}`), so omitting the key costs nothing; the dev-box LAN
    // `Failed to resolve stun...` console noise is Chromium-internal (main.ts)
    // and unrelated. Pinned by callPaneIceServers.wiring.test.ts.
    //
    // NOTE: rtcConfig lives on RoomConnectOptions (passed to Room.connect()),
    // not RoomOptions (passed to `new Room()`) — see connectOptions below.
    const connectOptions = useMemo((): RoomConnectOptions => ({
        rtcConfig: {},
    }), []);

    const roomOptions = useMemo((): RoomOptions => ({
        // adaptiveStream OFF: each tile picks its simulcast layer itself from its
        // rendered size × devicePixelRatio, its role and the tile count, and a
        // per-publication arbiter merges the tiles (upgrade now, downgrade after
        // 2.5 s) — utils/remoteVideoQuality.ts. Pausing off-screen video is
        // utils/remoteVideoDemand.ts.
        adaptiveStream: false,
        // dynacast ON (it was off): the SFU tells each publisher which layers
        // somebody is actually watching and the publisher stops ENCODING the
        // rest. It had been switched off on the belief that resuming a paused
        // top layer takes 2–5 s. Measured (harness: this Electron 43 +
        // livekit-client 2.18.8 + E2EE, LiveKit v1.9.12 with server defaults,
        // the same image as prod), a top layer that had been paused for 10 s
        // reached the viewer as a decoded full-resolution frame in 0.46–0.50 s
        // at 720p and 0.49–0.84 s at 1080p — the SFU grants the upgrade at
        // once and PLIs the publisher, whose encoder restarts with a keyframe.
        // Meanwhile dynacast OFF had a measurable cost: encoding all three
        // layers non-stop drove WebRTC's CPU adaptation to shrink EVERY layer
        // (720p top → 960×540, 1080p → 1280×720) for the rest of the call, so
        // "HIGH" was soft — and the publisher spent ~14% of a core on 720p
        // with nobody watching it vs ~2–3% with dynacast pausing h/f. Paused
        // layers come back within the 5 s server-side downgrade debounce
        // (dynacast_pause_delay), so a quick unfocus → refocus never pauses.
        dynacast: true,
        // Camera capture size and the simulcast ladder are decided per camera
        // from what it ACTUALLY delivers (utils/cameraQuality.ts +
        // cameraPublish.ts publish the camera themselves). These defaults only
        // apply if anything ever publishes a camera through LiveKit's own
        // setCameraEnabled first; they mirror the 720p ladder.
        videoCaptureDefaults: {
            resolution: VideoPresets.h720.resolution,
            deviceId: initialCameraDeviceId,
        },
        publishDefaults: {
            // simulcast: true is the gate that makes computeVideoEncodings() actually build
            // multiple RTCRtpEncodingParameters entries. Without it the function hits the
            // `if (!useSimulcast) return [videoEncoding]` early-exit and publishes a single
            // stream regardless of what videoSimulcastLayers / screenShareSimulcastLayers say.
            simulcast: true,
            // LiveKit uses only the first two entries (low + mid); the top layer is
            // the capture itself. Same 180/360 @30 as cameraLadder() for 720p.
            videoSimulcastLayers: [new VideoPreset(320, 180, 200_000, 30), new VideoPreset(640, 360, 600_000, 30)],
            // Screen shares carry their OWN publish options (codec, screenShareEncoding,
            // degradationPreference — utils/screenShare.ts buildScreenSharePublishOptions),
            // and the camera carries its own (cameraPublish.ts), so nothing
            // source-specific belongs here; note that leaving screenShareEncoding unset at BOTH
            // levels makes LiveKit publish a share at its default of 2.5 Mbps / 15 fps.
            // RED (RFC 2198 redundant audio) adds latency and bandwidth in
            // exchange for surviving BURST packet loss — a real tradeoff, not
            // an obviously-wrong one: production voice apps split roughly
            // along "prioritize latency + rely on Opus's built-in in-band FEC
            // for scattered loss" (this app's choice, and Discord's) vs.
            // "prioritize burst-loss resilience on genuinely lossy links" at
            // the cost of latency/bandwidth (RED). The setting that actually
            // matters most for the common case is Opus's in-band FEC
            // (`useinbandfec=1`), NOT RED — neither LiveKit nor this codebase
            // munges that fmtp parameter anywhere (verified: no SDP/codec
            // option touches it), so it rides on Chromium's own Opus default,
            // which has shipped `useinbandfec=1` since WebRTC's earliest
            // Opus support and has not changed across any Chromium version
            // since. Net effect: scattered loss (the common case on real
            // wifi/LTE) is already covered by FEC; RED stays off for the
            // burst-loss-on-a-genuinely-bad-link case, matching this app's
            // existing latency-over-redundancy stance elsewhere (see DTX
            // below). Confirm with a live SDP dump (chrome://webrtc-internals
            // equivalent, or console.log(pc.localDescription.sdp) once) if
            // this is ever in question — not verifiable from a static read.
            red: false,                       // RED redundancy adds latency, disable for gaming
            // DTX (discontinuous transmission) OFF for the mic. LiveKit defaults this
            // to true, but we already have our own silence suppressor — the voice-gate
            // worklet in voiceProcessor.ts — running upstream, so DTX on top of that
            // just stacks two independent decisions about when audio is "silence".
            // In practice that combination clipped the first syllable coming out of a
            // gate-open transition (DTX's own onset detection lagging the gate's) and
            // caused audible comfort-noise level jumps at the gate boundary — exactly
            // the kind of "inconsistent quality between speakers" this pass is fixing.
            // 7 participants × 64 kbps mono Opus with DTX off is a trivial bandwidth
            // cost either way.
            dtx: false,
            // Mic audio preset. LiveKit's default is ~32 kbps Opus which GCC will happily
            // starve down to ~16 kbps the moment a screenshare publishes its 6 Mbps video +
            // 192 kbps stereo audio — that's the "tin-can voice when screensharing" bug.
            // 64 kbps mono Opus is HD voice quality with enough headroom that GCC leaves it
            // alone. Screenshare audio publishes at 192 kbps stereo via its own explicit
            // audioPreset in SidebarConference — this default applies only to the mic.
            // Ultra raises the rate and may send stereo (utils/planMedia.ts).
            audioPreset: { maxBitrate: micPublishBitrate(initialStereo) },
            forceStereo: initialStereo,
        },
        audioCaptureDefaults: {
            // AGC disabled — voiceProcessor handles volume via MicVolumeGain + DynamicsCompressor.
            // NS disabled — RNNoise AudioWorklet inside voiceProcessor handles it.
            // AEC is the user's "Echo cancellation" setting, default ON (it used
            // to be hard-wired off: people on speakers were heard echoing
            // themselves). Chromium's AEC3 cancels everything this app plays
            // — remote voices, screen-share audio, sounds — see
            // micCaptureConstraints for the measurement behind `true`. It is
            // frozen at join (initialEchoCancellation); a mid-call toggle is
            // applied to the live capture, not through here.
            // sampleRate: ideal 48 kHz — Chromium resamples any mic internally so the track
            // delivered to voiceProcessor is always 48 kHz (matching AudioContext rate → no pitch shift).
            //
            // These now live in audioInput.ts so the settings-page level meter
            // opens the mic exactly the same way the call does (it used to run
            // with AEC ON while calls had it off, so the level you set your
            // gate against wasn't the level you transmitted).
            ...micCaptureConstraints(initialEchoCancellation, initialStereo),
            // Resolved to the literal 'default' device rather than left
            // undefined — see DEFAULT_AUDIO_INPUT_ID for why those differ.
            deviceId: initialMicDeviceId,
            // NO `processor` here, deliberately. Passing it through
            // audioCaptureDefaults fails EVERY join: livekit-client's
            // createLocalTracks() calls track.setProcessor() before anything
            // has set an audioContext on the track, and LocalAudioTrack.
            // setProcessor() hard-throws without one ("Audio context needs to
            // be set on LocalAudioTrack in order to enable processors") —
            // verified unchanged through livekit-client 2.22.1, and shipped
            // broken in 1.0.12-staging.92. The processor is attached instead
            // by MicProcessorBridge below, on LocalTrackPublished.
        },
        ...(e2eeKeyB64 ? {
            // `encryption`, not the deprecated `e2ee`: same E2EEOptions, same
            // frame encryption for media — but only this key also turns on
            // data-channel encryption (livekit-client sets
            // isDataChannelEncryptionEnabled from `!!options.encryption`).
            // Until now every publishData() payload in a call left the client
            // in plaintext; today that is only the content-free `ss-adjust`
            // marker, but in-call annotations (docs/video-annotation-design.md)
            // carry content and depend on this being on first. Packets are
            // stamped Encryption_Type.GCM; a client still on `e2ee:` cannot
            // read them (media unaffected), so this ships ahead of any feature
            // that relies on it.
            //
            // This block only CONFIGURES encryption — it builds the manager,
            // spawns the worker and accepts the key, and then every track is
            // still published as Encryption_Type.NONE until something calls
            // `room.setE2EEEnabled(true)`. Nothing did, for the whole life of
            // this app, so no call was ever actually encrypted (2026-09-08).
            // <E2EEActivator> below is what turns it on, and what refuses to
            // run the call if turning it on fails. See utils/e2eeActivation.ts.
            //
            // Built by stableE2EEOptions, NOT as an object literal: under
            // `encryption:` the wrapper's options-stringifier walks into the
            // live key provider, whose listener bookkeeping mutates the moment
            // a Room is built — which made <LiveKitRoom> rebuild the Room
            // forever and killed every E2EE call mid-connect. See that file.
            encryption: stableE2EEOptions(
                keyProvider,
                makeE2EEWorker(),
            ),
        } : {}),
    // Device ids and echo cancellation intentionally absent from these deps —
    // see initialMicDeviceId / initialEchoCancellation.
    // `voice` no longer feeds this memo at all — the processor moved to
    // MicProcessorBridge (see audioCaptureDefaults comment above).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [e2eeKeyB64, keyProvider, token]);


    const grants = publishGrants(token);
    // Mic on join = the token allows it AND the user didn't mute/deafen on the
    // joining controls. LiveKit reads this on SignalConnected.
    // (selfCallIntent: the intent is also what a mute / deafen CARRIED from the previous
    // call - including across a moderator's move - arrives as, so a muted user is
    // never connected with a live mic.)
    const joinWithMic = shouldPublishMicAtConnect(joinIntent, grants.microphone);
    // Nothing to keep warm for a join that won't publish the mic.
    useEffect(() => { if (!joinWithMic) releaseMicPrewarm(); }, [joinWithMic]);

    // Latest values for the handover, which fires from LiveKit callbacks and a timer.
    const handoverLatest = useRef({ joinIntent, onRoomConnected });
    useLayoutEffect(() => { handoverLatest.current = { joinIntent, onRoomConnected }; });
    const doHandover = useCallback(() => {
        const h = handoverRef.current;
        if (h.done) return;
        h.done = true;
        window.clearTimeout(h.timer);
        const { joinIntent: i, onRoomConnected: notify } = handoverLatest.current;
        setLatchedIntent({ muted: i.muted, deafened: i.deafened });
        setSidebarSeed({ muted: i.muted, deafened: i.deafened });
        setRoomConnected(true);
        notify?.();
    }, []);
    const onFirstMic = useCallback(() => {
        handoverRef.current.micUp = true;
        if (handoverRef.current.connected) doHandover();
    }, [doHandover]);
    useEffect(() => { const h = handoverRef.current; return () => window.clearTimeout(h.timer); }, []);

    // <LiveKitRoom onError>. MUST keep one identity for the life of the pane: the
    // wrapper (@livekit/components-react 2.9) lists onError in the deps of the
    // effect that calls room.connect(), and livekit-client 2.18's Room.connect()
    // only returns early when the room is Connected - not while it is
    // Reconnecting. As an inline arrow, every re-render during a LiveKit
    // reconnect issued a fresh connect; with the SFU down that connect failed at
    // once (JOIN_FAILURE) and ended the call, instead of the SDK's own ~40 s
    // reconnect bringing it back when the SFU returned. That is how a LiveKit
    // OOM restart (prod, 2026-11-24, ~6 s down) became "kicked from the call".
    // Publish only after proof (utils/publishProof.ts). The token may arrive with canPublish:false, so the mic / camera
    // were NOT started at connect (joinWithMic is false for such a token). Once E2EE is active the activator asks the
    // server to lift the restriction; on release we start what the user wants: never when they joined muted / deafened,
    // and never under push-to-talk (PTT opens on its key). Stable identities: the activator holds these callbacks.
    const proofPostReady = useStableCallback((roomName: string) => postPublishReady(apiToken, roomName));
    const proofOnReleased = useStableCallback((room: Room) => {
        const lp = room.localParticipant;
        if (!joinIntent.muted && !joinIntent.deafened && !voice?.settings.pushToTalk && !lp.isMicrophoneEnabled) {
            lp.setMicrophoneEnabled(true).catch((err) => console.warn('[CallPane] mic start after publish-ready failed:', err));
        }
        if (videoByDefault && !lp.isCameraEnabled) {
            lp.setCameraEnabled(true).catch((err) => console.warn('[CallPane] camera start after publish-ready failed:', err));
        }
    });
    // Could never be released: say so and leave, rather than sit in the call silently unable to speak.
    const proofOnFailure = useStableCallback((err: unknown) => {
        if (hasFailedRef.current) return;
        hasFailedRef.current = true;
        noteBetaCallEnd('error');
        console.error('[CallPane] publish-ready never succeeded — leaving the call:', err);
        toast.push({ kind: 'error', title: i18n.t('Call not ready'), message: i18n.t("Couldn't finish securing the call, so your microphone can't start. Leave and rejoin the call.") });
        stableOnLeave();
    });
    const proofHooks = useMemo(() => ({ postReady: proofPostReady, onReleased: proofOnReleased, onFailure: proofOnFailure }), [proofPostReady, proofOnReleased, proofOnFailure]);
    const onRoomError = useStableCallback((err: Error) => {
        // A microphone / camera that can't be opened is not a failed
        // connection: the room is (or is about to be) connected. Stay in
        // the call with that device off instead of leaving at 0:00
        // (utils/callMediaDeviceErrors.ts). The join handover's own
        // mic-wait timer finishes the join without the mic.
        if (isMediaDeviceUnavailableError(err)) {
            console.warn('[CallPane] media device unavailable — staying in the call without it:', err.name);
            const { title, message } = describeMediaDeviceUnavailable(err, !!(videoByDefault && grants.camera));
            toast.push({ kind: 'warning', title, message });
            return;
        }
        const fail = () => {
            console.error('[CallPane] LiveKit connection error:', err);
            failConnection(err.message || "Couldn't connect to the call.", 'connect', err);
        };
        // macOS refusing the mic or camera isn't a failed call either: stay in
        // it and point at System Settings. Anything else fails as before.
        if (err.name === 'NotAllowedError' && window.electronAPI?.platform === 'mac') {
            void Promise.all([
                warnIfMacMediaBlocked('microphone', toast.push),
                videoByDefault && grants.camera ? warnIfMacMediaBlocked('camera', toast.push) : false,
            ]).then((shown) => { if (!shown.some(Boolean)) fail(); });
            return;
        }
        fail();
    });
    // A CallPane that goes away (left, failed, replaced) ends any warm-up and
    // any join trace still open for it. Deferred and re-checked so React
    // StrictMode's dev-only mount→unmount→mount probe (dev:windows runs it)
    // does not end the join it is in the middle of.
    const paneAliveRef = useRef(false);
    useEffect(() => {
        paneAliveRef.current = true;
        return () => {
            paneAliveRef.current = false;
            window.setTimeout(() => {
                if (paneAliveRef.current) return;
                releaseMicPrewarm();
                finishCallJoinTrace('ended');
            }, 0);
        };
    }, []);

    if (!token || !livekitUrl) {
        return (
            <div className="w-full h-full bg-cl-abyss flex items-center justify-center text-slate-500 font-medium text-sm animate-pulse">
                {i18n.t('Initializing Call Session...')}</div>
        );
    }

    return (
        <div className="hidden">
          <BotVoiceStoreContext.Provider value={botMode?.store ?? null}>
            <LiveKitRoom
                // Only start what the token lets us publish. A member who may
                // CONNECT but not SPEAK (or is under a server-mute) gets a token
                // with no microphone grant; asking the room to publish the mic
                // anyway makes LiveKit reject it, and onError below would fail
                // the whole call — so they could not join to listen. With the
                // mic left off they join muted. See utils/livekitPublishGrants.ts.
                video={videoByDefault && grants.camera}
                audio={joinWithMic}
                token={token}
                serverUrl={livekitUrl}
                options={roomOptions}
                connectOptions={connectOptions}
                connect={true}
                data-lk-theme="default"
                onConnected={() => {
                    hasConnectedRef.current = true;
                    endJoinActivityRef.current?.();
                    console.log('LiveKit Room Connected successfully');
                    const h = handoverRef.current;
                    if (!h.connected) {
                        h.connected = true;
                        setRtcConnected(true);
                        markCallJoinTrace('connected');
                        announceCallConnected(); // moments: counts the call (first call / 100th) — carries nothing about it
                        if (!joinWithMic) {
                            // No mic coming (listen-only token, or a muted /
                            // deafened join): the join is complete now.
                            finishCallJoinTrace();
                            doHandover();
                        } else if (h.micUp) {
                            doHandover();
                        } else {
                            h.timer = window.setTimeout(doHandover, HANDOVER_MIC_WAIT_MS);
                        }
                    }
                }}
                onDisconnected={(reason) => {
                    console.log('LiveKit Room Disconnected, reason:', reason !== undefined ? DisconnectReason[reason] : 'unknown', '— audio health:', audioHealth.summarize());
                    void voiceProcessorManager.destroyForCall(token);
                    // CLIENT_INITIATED is a normal "you left" — no toast, that's
                    // just the call ending the way the user asked. Every other
                    // reason used to fall through to this same silent teardown
                    // with no explanation; now the user finds out whether they
                    // were kicked, the connection gave up, or a sibling device
                    // answered instead (DUPLICATE_IDENTITY — the fallback path
                    // for the multi-device answer race; the primary path is a
                    // dedicated call:answered_elsewhere event, see useRealtime.ts).
                    //
                    // A disconnect of THIS room while a moderator's move or
                    // disconnect is in progress (utils/callTransition) is part
                    // of that transition: the server removes a member from the
                    // old room if they are still in it after its grace period,
                    // and that removal is not "you were kicked". Say nothing and
                    // do not tear down - the Dashboard flow owns what happens
                    // next (the new call, or the "disconnected by X" notice).
                    const handling = decideDisconnectHandling(reason, sessionId);
                    if (handling.toast) {
                        const { title, message, kind } = handling.toast;
                        toast.push({ kind, title, message });
                    }
                    if (handling.teardown) noteBetaDisconnect(reason); // beta diagnostics: why the call ended (enum)
                    // displaced = the account is still in this call on another
                    // connection: tear down here, tell the server nothing.
                    if (handling.teardown) onDisconnect(undefined, undefined, isDisplacedByOtherConnection(reason));
                }}
                // Stable identity on purpose (useStableCallback): <LiveKitRoom> re-runs
                // room.connect() whenever onError changes, and a connect issued while
                // the SDK is reconnecting replaces that reconnect (see onRoomError).
                onError={onRoomError}
                // Observability, not policy: the SDK raises these for a peer we
                // can't decrypt (wrong key / mid-rotation window), a missing
                // local key, and — on a client with NO encryption block — an
                // encrypted track arriving. Before this they went nowhere.
                // Throttled upstream (one per second per cryptor), so a log is
                // safe; a toast would false-alarm on every key rotation.
                onEncryptionError={(err) => {
                    console.error('[CallPane] LiveKit encryption error:', err.message);
                    // A wrong or missing key for someone's media: ask the call for
                    // the key again (throttled by the caller; utils/callKeyShare.ts).
                    if (isDecryptKeyFailure(err)) onDecryptKeyFailure?.();
                }}
            >
                    <E2EEActivator
                        keyProvider={keyProvider}
                        keyB64={e2eeKeyB64}
                        keyEpoch={e2eeKeyEpoch}
                        onFailure={failEncryption}
                        publishProof={proofHooks}
                    />

                    {/* Custom entrance sounds, device to device: sealed under a key
                        derived from this same room key, never sent without one. */}
                    <EntranceSoundTransport keyB64={e2eeKeyB64} />

                    {/* Issue reporter: a 2-minute ring of WebRTC stats for
                        "Report a problem" (no SIDs / identities — see
                        utils/diagnostics/webrtcRing.ts). Renders nothing. */}
                    <CallDiagnosticsRecorder />

                    {/* Observer, not a gate: reports peers publishing in the
                        clear. Mounted even on a keyless call — see the
                        component docstring. */}
                    <RemoteE2EEWatcher
                        apiToken={apiToken}
                        onChange={(snapshot) => {
                            setRemoteEncryption(snapshot);
                            onRemoteEncryptionChange?.(snapshot);
                        }}
                    />

                    {/* Both voice channels and DM/group calls use the same
                        SidebarConference panel.  Voice channels pass noRinging=true
                        to skip the ringing state and jump straight to the live view;
                        isGroup=true gives multi-participant tile layout. */}
                    <JoinIntentBridge audioRequested={joinWithMic} silenced={joinIntent.muted || joinIntent.deafened} onFirstMic={onFirstMic} />

                    {roomConnected && <CallSidebarPortal
                        initialMuted={sidebarSeed?.muted}
                        initialDeafened={sidebarSeed?.deafened}
                        instantEnter={!!sidebarSeed}
                        onSeedConsumed={clearSidebarSeed}
                        apiToken={apiToken}
                        onLeave={stableOnLeave}
                        onInactivityWarning={onInactivityWarning ? stableOnInactivityWarning : undefined}
                        localAvatarUrl={localAvatarUrl}
                        activeChatAvatarUrl={activeChatAvatarUrl}
                        activeChatUserId={activeChatUserId}
                        activeChatTitle={activeChatTitle}
                        sessionId={sessionId}
                        isGroup={isGroup}
                        noRinging={noRinging}
                        isHuddle={isHuddle}
                        onFocusedStreamChange={onFocusedStreamChange}
                        voice={voice}
                        memberRoleColors={stableRoleColors}
                        memberAvatarMap={stableAvatarMap}
                        canServerMute={canServerMute}
                        onServerMuteTrack={onServerMuteTrack ? stableOnServerMuteTrack : undefined}
                        isActive={isActive}
                        channelPermissions={channelPermissions}
                        callServerId={callServerId}
                        encryptionIndicatorMode={encryptionIndicatorMode}
                        unencryptedIdentities={remoteEncryption.unencryptedIdentities}
                        undecryptableIdentities={remoteEncryption.undecryptableIdentities}
                    />}

                    <MicProcessorBridge token={token} voice={voice} />

                    {/* Our video senders' codec → the E2EE worker (never a guess). */}
                    <E2EESenderCodecPin />

                    <CallSpeakingReporter
                        onChange={onSpeakingChange ?? (() => {})}
                        onParticipantCount={onParticipantCount ?? (() => {})}
                        onParticipantIdentities={onParticipantIdentities}
                    />
                    <CallAudioEffects isInitiator={isCallInitiator} noRinging={noRinging} roomConnected={rtcConnected} />

                    {/* "Prioritize call video while gaming": in-call priority
                        signal to main, the camera's degradation preference,
                        and the one-time freeze offer. See the component. */}
                    <GamingVideoGuard />
                    <ShareBoostGuard />
                    {/* Our camera / share stopping with no press: logged with a reason, cue + toast for the camera. */}
                    <LocalMediaStopGuard />

                    {/* "Your PC is struggling to keep up" — sustained encoder CPU
                        starvation → a once-per-call offer to lower the camera. */}
                    <CallPerformanceGuard />

                    {/* Passive in-call moment: "Three hours in. Maybe stretch?" card
                        (once per call). Client clock only. */}
                    <CallMilestones />

                    {/* Privacy-safe call event log feed (utils/callEventLog.ts). */}
                    <CallEventMonitor />

                    {/* Closed-beta diagnostics: first-audio time, one-way audio
                        (inbound), device failures. Idle unless beta
                        diagnostics is on (utils/betaDiagnostics). */}
                    <BetaCallMonitor />

                    {/* Screen shares only: delay a watched share's VIDEO so it
                        meets the share's audio (utils/shareAvSync.ts). Never
                        touches a microphone or camera receiver. */}
                    <ShareAvSync />

                    {/* GPU process restart ("graphics driver reset") → recover
                        this call's video (utils/gpuRecovery.ts). */}
                    <GpuRecoveryController />

                    {/* Speak-only voice bots: roster keys, key hand-off, mute-for-me (components/call/BotVoice.tsx). */}
                    {botMode && botVoice && (
                        <BotVoiceBridge provider={botMode.provider} store={botMode.store} config={botVoice} myUserId={botMode.myIdentity} keyEpoch={e2eeKeyEpoch} />
                    )}
            </LiveKitRoom>
          </BotVoiceStoreContext.Provider>
        </div>
    );
};

/** Beta diagnostics: a LiveKit disconnect reason → the call's end reason (+ call_dropped). Enums only. */
function noteBetaDisconnect(reason: DisconnectReason | undefined): void {
    const why = reason === DisconnectReason.CLIENT_INITIATED ? 'user'
        : reason === DisconnectReason.PARTICIPANT_REMOVED ? 'kicked'
        : reason === DisconnectReason.ROOM_DELETED || reason === DisconnectReason.DUPLICATE_IDENTITY ? 'remote'
        : 'dropped';
    noteBetaCallEnd(why);
    if (why === 'dropped') reportBeta('call_dropped', { reason: reason !== undefined ? DisconnectReason[reason] : 'unknown' });
}

const EMPTY_MEMBER_MAP: Record<string, string | null> = Object.freeze({}) as Record<string, string | null>;

/** Longest the in-call UI waits after Connected for our mic to publish before
 *  taking over from the joining placeholder anyway (see handoverRef). */
export const HANDOVER_MIC_WAIT_MS = 1000;

/** The whole in-call UI, skipped unless its own props change — see "Render
 *  isolation from Dashboard" in CallPane. LiveKit-driven updates still reach
 *  it through its own hooks (useParticipants, contexts), unaffected. */
const MemoSidebarConference = React.memo(SidebarConference);

const CallSidebarPortal = ({ apiToken, onLeave, onInactivityWarning, localAvatarUrl, activeChatAvatarUrl, activeChatUserId, activeChatTitle, sessionId, isGroup, noRinging, isHuddle, onFocusedStreamChange, voice, memberRoleColors, memberAvatarMap, canServerMute, onServerMuteTrack, isActive, channelPermissions, callServerId, encryptionIndicatorMode, unencryptedIdentities, undecryptableIdentities, initialMuted, initialDeafened, instantEnter, onSeedConsumed }: { initialMuted?: boolean, initialDeafened?: boolean, instantEnter?: boolean, onSeedConsumed?: () => void, apiToken: string, onLeave: (wasLastPerson?: boolean, deliberate?: boolean) => void, onInactivityWarning?: (active: boolean) => void, localAvatarUrl?: string, activeChatAvatarUrl?: string, activeChatUserId?: string, activeChatTitle?: string, sessionId?: string, isGroup?: boolean, noRinging?: boolean, isHuddle?: boolean, onFocusedStreamChange?: (active: boolean) => void, voice?: VoiceSettingsHook, memberRoleColors?: Record<string, string | null>, memberAvatarMap?: Record<string, string | null>, canServerMute?: boolean, onServerMuteTrack?: (targetUserId: string, trackType: 'audio' | 'video' | 'screenshare' | 'deafen', muted: boolean) => void, isActive?: boolean, channelPermissions?: bigint, callServerId?: string | null, encryptionIndicatorMode: Extract<CallEncryptionIndicatorMode, 'connected' | 'degraded'>, unencryptedIdentities?: string[], undecryptableIdentities?: string[] }) => {
    // Track the portal target via state so we re-render when it appears in
    // the DOM. We poll briefly with rAF until the target appears, then watch
    // for its removal via a MutationObserver on document.body.
    //
    // Ghost-prevent guard: when the root is removed while isActive=false
    // (the call ended and we're in the callPaneActive grace window), we set
    // callEndedRef so the re-find effect skips searching. This prevents
    // SidebarConference from re-portaling into the brief #call-sidebar-root
    // that appears in Dashboard's own pane during the 220 ms grace window.
    //
    // When isActive=true the root moved because of a view switch (e.g.
    // navigating away from the call's server). In that case we clear root
    // and immediately allow re-finding the new element.
    const callEndedRef = useRef(false);
    const isActiveRef = useRef(isActive ?? true);
    useEffect(() => { isActiveRef.current = isActive ?? true; }, [isActive]);

    const [root, setRoot] = useState<HTMLElement | null>(() => {
        return document.getElementById('call-sidebar-root');
    });
    useEffect(() => {
        if (root) return;
        // Guard: call ended — don't re-find to prevent ghost animation.
        if (callEndedRef.current) return;
        let cancelled = false;
        const tryFind = () => {
            if (cancelled) return;
            const el = document.getElementById('call-sidebar-root');
            if (el) { setRoot(el); return; }
            requestAnimationFrame(tryFind);
        };
        tryFind();
        return () => { cancelled = true; };
    }, [root]);
    useEffect(() => {
        if (!root) return;
        const observer = new MutationObserver(() => {
            if (document.body.contains(root)) return; // still alive, nothing to do
            if (!isActiveRef.current) {
                // Call ended — apply guard so the re-find effect is blocked.
                // This prevents SidebarConference from ghost-portaling into the
                // brief #call-sidebar-root that appears during the 220 ms
                // callPaneActive grace window after leaving.
                callEndedRef.current = true;
                setRoot(null);
                return;
            }
            // Call still active — root moved because of a view switch (e.g.
            // navigating away from the call's server shifts #call-sidebar-root
            // from ServerContextPanel to pane4El's call section).
            // React commits ALL DOM mutations before observers fire, so the
            // replacement is already in the DOM right now — grab it immediately
            // for a zero-flicker transition.
            const replacement = document.getElementById('call-sidebar-root');
            if (replacement && replacement !== root) {
                setRoot(replacement);
            } else {
                setRoot(null); // rAF poll in the re-find effect will catch it
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });
        return () => observer.disconnect();
    }, [root]);
    // The join-intent seed has been read by the SidebarConference that just
    // mounted under this root (its state initialisers ran during that render);
    // let CallPane drop it so no later remount re-applies it.
    useEffect(() => {
        if (root && instantEnter) onSeedConsumed?.();
    }, [root, instantEnter, onSeedConsumed]);
    if (!root) return null;
    return ReactDOM.createPortal(
        <MemoSidebarConference
            token={apiToken}
            onLeave={onLeave}
            onInactivityWarning={onInactivityWarning}
            localAvatarUrl={localAvatarUrl}
            activeChatAvatarUrl={activeChatAvatarUrl}
            activeChatUserId={activeChatUserId}
            activeChatTitle={activeChatTitle}
            sessionId={sessionId}
            isGroup={isGroup}
            noRinging={noRinging}
            isHuddle={isHuddle}
            onFocusedStreamChange={onFocusedStreamChange}
            voice={voice}
            memberRoleColors={memberRoleColors}
            memberAvatarMap={memberAvatarMap}
            canServerMute={canServerMute}
            onServerMuteTrack={onServerMuteTrack}
            channelPermissions={channelPermissions}
            callServerId={callServerId}
            encryptionIndicatorMode={encryptionIndicatorMode}
            unencryptedIdentities={unencryptedIdentities}
            undecryptableIdentities={undecryptableIdentities}
            initialMuted={initialMuted}
            initialDeafened={initialDeafened}
            instantEnter={instantEnter}
        />,
        root
    );
};
