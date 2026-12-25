/**
 * Cipherline remote-participant audio playback.
 *
 * What this owns: ONE audio chain per (participant identity, source) — mic
 * and screenshare-audio handled separately. The chain is created on first
 * acquire, refcounted across all callers, torn down when the last caller
 * releases. Multiple tiles rendering the same participant ALL share the
 * same chain; previously each tile built its own MediaStreamSource → Gain
 * → ctx.destination triplet, and Web Audio summed them at the destination —
 * which is exactly the "doubled audio in fullscreen grid" symptom.
 *
 * Where N>1 acquirers happen:
 *   - Sidebar VideoTile + fullscreen VideoTile (same camera, two views)
 *   - Sidebar VideoTile + focused VideoTile + thumbnail VideoTile
 *   - ScreenShareGate + camera VideoTile (same participant)
 *   - ParticipantCard in audio-strip + any other tile
 *
 * Refcounted shared-chain semantics:
 *   - acquireMicChain / acquireSSAudioChain: returns existing chain or builds a
 *     new one. Increments refCount.
 *   - releaseMicChain / releaseSSAudioChain: decrements refCount; tears down
 *     when it hits 0.
 *   - If a caller acquires with different nsEnabled or a replaced track, the
 *     chain rebuilds its internals IN PLACE (Map entry stays valid, all
 *     concurrent acquirers transparently continue against the new internals,
 *     refCount preserved).
 *   - The chain's GainNode is the single point of volume / mute control —
 *     each useEffect that watches volume/mute writes idempotently to it.
 *     Multiple callers all write the same persistent volume value (it comes
 *     from usePersistentVolume which is per-participant), so writes don't
 *     fight.
 *
 * Playback path (A/V sync, 2026-10): a chain plays through the attached
 * <audio> element itself (low latency) unless it needs the Web Audio graph —
 * per-user noise suppression or a combined volume above 100 %. See the
 * "Playback path" section below and utils/avSync.ts for the measurements.
 *
 * Lifecycle correctness:
 *   - Local participant is skipped (no self-monitor playback).
 *   - Screenshare-audio chain is gated on screenShareSubscribed, which callers
 *     set ONLY for a remote share the user is watching (shouldPlayShareAudio).
 *     This hook decides playback only; whether the track is RECEIVED at all
 *     is owned by useScreenShareAudioSubscriptions (one owner — a second,
 *     render-timed setSubscribed here could fight it, e.g. an exiting Watch
 *     gate unsubscribing the audio its own Watch click had just asked for).
 *   - Per-participant noise suppression: if any caller flips nsEnabled, the
 *     chain rebuilds. Since usePersistentNsEnabled is a single source of
 *     truth per identity, callers always pass the same value — no thrashing.
 */
import { useShareAudioHelper } from './useShareAudioHelper';
import { useMaybeRoomContext } from '@livekit/components-react';
import { isRemoteTrackTrusted, isRemoteMediaLabelledEncrypted } from '../utils/remoteTrackTrust';
import secureLocalStore from '../utils/secureLocalStore';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Participant, RemoteParticipant, RemoteTrackPublication, Track } from 'livekit-client';
import RNNoiseWorker from '../workers/rnnoise.worker?worker';
// Loaded on demand (~4.8 MB of vendored WASM glue) — see rnnoiseSources.ts.
import { loadInlineRnnoiseWorkletSource, loadRnnoiseWorkletSource } from '../utils/rnnoiseSources';
import { RNNOISE_SAMPLE_RATE, isUsableRnnoiseContext, RNNOISE_COMP_GAIN } from '../utils/voiceProcessor';
import { applyOutputDevice, unregisterOutputDeviceTarget, registerOutputAudioContext } from '../utils/audioOutput';
import { workletModuleUrl, forgetWorkletModuleUrl } from '../utils/workletModuleUrl';
import { isBotVoiceIdentity } from '../utils/botVoice/botVoiceKeys';
import { choosePlaybackPath, elementVolumeFor, webAudioExtraMs, type PlaybackInfo, type PlaybackPath } from '../utils/avSync';
import { clampVolumePercent, clampPerUserVolume } from '../utils/volumeLimits';
import { useLocalServerDeafened, shouldSilenceMicAudio, shouldSilenceShareAudio } from '../utils/localServerDeafen';
import { notePlaybackPath, noteWebAudioContext, slotFor } from '../utils/avSyncMonitor';
import { logCallEvent } from '../utils/callEventLog';
import {
    RX_LEVEL_LOG_MS, RX_LEVEL_MIN_NEW_SPEECH_SEC, RX_LEVEL_DIAG_REPEAT_MS,
    newRxPollTally, rxNoSpeechReason, rxPollFields,
    type RxPollTally, type RxNoSpeechReason,
} from '../utils/rxLevelLog';
import { newRxLevelPoll, pollRxLevel, type RxLevelPoll, type RxLevelSrc } from '../utils/rxStatsLevel';
import { ReceiveLeveler, dbToLinear, stepBoostLatch, type ReceiveLevelerSnapshot } from '../audio/receiveLeveler.js';
import {
    LEVELER_POLL_MS, boostNeedsWebAudio, isIncomingLevelerEnabled, subscribeIncomingLeveler,
} from '../utils/incomingLeveler';
import {
    buildStage, dropStage, elementFactor, isPanned, onGain, onMixState, rampStage, sideGains, targetOf, touches, type Stage,
} from '../miniapps/abilities/proximity/mix';

// ── Shared AudioContext ─────────────────────────────────────────────────────
let sharedAudioCtx: AudioContext | null = null;
// Promise that resolves once a per-participant RNNoise processor is
// registered on the shared AudioContext. Any acquire that needs to construct
// an AudioWorkletNode must await this — otherwise the constructor races the
// addModule() and Chromium throws InvalidStateError ("AudioWorklet does not
// have a valid AudioContext"), which is exactly the symptom seen with 3+
// participants in a call (each new acquireMicChain attempted to construct a
// node before the module had finished registering).
let workletRegistered: Promise<void> | null = null;
// Phase 3 (reliability audit): which RNNoise design actually registered on
// the shared context — decided ONCE, at first getSharedAudioContext() call,
// then reused for every participant for the life of this context (rather
// than re-deciding per acquire, which would be wasteful and could leave
// different participants on inconsistent designs). 'inline' = RNNoise WASM
// runs synchronously inside the worklet itself (rnnoiseInWorkletSource.ts);
// 'worker' = the original design, a dedicated Worker per participant
// (rnnoise.worker.ts) feeding the worklet via MessageChannel. See
// voiceProcessor.ts's module doc comment for the full rationale — this
// mirrors the exact same try-inline-then-fall-back logic used there.
let sharedRnnoiseMode: 'inline' | 'worker' | null = null;
export const getSharedAudioContext = (): AudioContext | null => {
    if (!sharedAudioCtx) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- window.electronAPI members are optional/version-dependent and not all declared on the typed bridge
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        // 48 kHz matches WebRTC/Opus decode rate — no resampling needed for RNNoise
        if (AudioCtx) {
            sharedAudioCtx = new AudioCtx({ sampleRate: RNNOISE_SAMPLE_RATE });
            // The playback sink for every chain on the Web Audio path (NS or a
            // >100 % boost — see "Playback path"); those chains end at this
            // context's destination and their attached <audio> elements are
            // silent, so this context has to follow the user's speaker choice
            // too. Element-path chains follow it via applyOutputDevice.
            // Without this registration `setSinkId` only ever moved silence
            // around and picking an output device changed nothing audible.
            registerOutputAudioContext(sharedAudioCtx);
            // Unlike the local mic chain (voiceProcessor), this context is ours
            // alone and is always constructed with an explicit rate, so it can't
            // inherit the hardware default the way LiveKit's does. Assert anyway:
            // the RNNoise worklet slices fixed 480-sample frames and would
            // silently produce garbage rather than fail if the UA ignored us.
            if (!isUsableRnnoiseContext(sharedAudioCtx.sampleRate)) {
                console.error(
                    `[ParticipantAudio] AudioContext is ${sharedAudioCtx.sampleRate} Hz, not ` +
                    `${RNNOISE_SAMPLE_RATE} Hz — per-participant noise suppression will be inaccurate.`
                );
            }
            // Eagerly register the worklet once. addModule itself is idempotent
            // (DOMException on re-register is harmless), but caching the
            // promise lets every later acquire await ONE resolution rather
            // than firing addModule N times with N races.
            // One Blob URL per source for the session, shared with the mic
            // processor's — see utils/workletModuleUrl.ts. The (large) source
            // text itself is loaded on demand — see rnnoiseSources.ts.
            const addModuleFromSource = (processorName: string, source: string) =>
                sharedAudioCtx!.audioWorklet.addModule(workletModuleUrl(processorName, source))
                    .catch((err) => { forgetWorkletModuleUrl(processorName); throw err; });
            workletRegistered = loadInlineRnnoiseWorkletSource()
                .then(source => addModuleFromSource('rnnoise-inline-worklet', source))
                .then(() => { sharedRnnoiseMode = 'inline'; })
                .catch((inlineErr) => {
                    console.warn(
                        '[ParticipantAudio] In-worklet RNNoise unavailable, falling back to the ' +
                        'Worker-fed design:', inlineErr
                    );
                    return loadRnnoiseWorkletSource().then(source => addModuleFromSource('rnnoise-worklet', source))
                        .then(() => { sharedRnnoiseMode = 'worker'; })
                        .catch(() => { /* already registered or transient — second await re-throws if real */ });
                });
        }
    }
    return sharedAudioCtx;
};

// ── Perceptual gain curve ───────────────────────────────────────────────────
// The slider maps slider-value → linear gain via a power curve. Pure linear
// (`gain = slider`) feels broken to users because human loudness perception
// is logarithmic — a slider sweep from 0.5 → 1.0 sounds tiny while 0 → 0.5
// drops off a cliff. With exponent 1.5:
//
//   slider 0.5 → gain ≈ 0.354 (≈ -9 dB)
//   slider 1.0 → gain  = 1.000 ( 0 dB, baseline unchanged)
//   slider 2.0 → gain ≈ 2.828 (≈ +9 dB) — meaningful boost, not a tiny nudge
//   (the slider stops at 2.0 / 200 % — see utils/volumeLimits.ts)
const PER_USER_GAIN_EXPONENT = 1.5;
// Clamped to the 200 % ceiling here too, so no caller (a stale persisted 400 %,
// a volume-change event) can drive the gain past what the slider allows.
const sliderToGain = (slider: number): number => Math.pow(clampPerUserVolume(slider, 0), PER_USER_GAIN_EXPONENT);

// ── Master incoming-volume gain ─────────────────────────────────────────────
// Every per-participant chain feeds into this single master gain instead of
// connecting straight to ctx.destination. That lets the Settings → Speaker
// Volume slider act as an actual master volume — previously it manipulated
// HTMLAudioElement.volume, which was a no-op while every element was muted.
// Element-path chains (see "Playback path") now carry the master volume in
// element.volume = per-user × master instead; Web Audio chains get it here. Storage
// uses the same numeric range as useVoiceSettings.speakerVolume (0..200).
const MASTER_GAIN_STORAGE_KEY = 'cipherline_master_speaker_volume';
const MASTER_GAIN_EXPONENT = 1.5; // same perceptual curve as per-user
let masterGain: GainNode | null = null;

function readPersistedMasterSlider(): number {
    try {
        const v = secureLocalStore.getItem(MASTER_GAIN_STORAGE_KEY);
        if (v === null) return 100;
        const n = parseFloat(v);
        return Number.isFinite(n) ? clampVolumePercent(n) : 100;
    } catch {
        return 100;
    }
}

function masterSliderToGain(slider: number): number {
    // Slider is 0..200 (matches Settings UI). Convert to 0..2.0 then apply
    // perceptual curve so 100 → 1.0 (unity), 200 → ~2.83 (≈ +9 dB).
    return Math.pow(clampVolumePercent(slider, 0) / 100, MASTER_GAIN_EXPONENT);
}

// The master slider is ALSO an input to every chain's playback-path choice
// (a master boost above 100 % can't be done by an <audio> element), so hooks
// subscribe to it. Read lazily (first use is inside a call, after the store
// has hydrated) and cached; setMasterVolume is the only writer.
let masterSliderCache: number | null = null;
const masterListeners = new Set<() => void>();
function getMasterSlider(): number {
    if (masterSliderCache === null) masterSliderCache = readPersistedMasterSlider();
    return masterSliderCache;
}
function subscribeMasterSlider(cb: () => void): () => void {
    masterListeners.add(cb);
    return () => { masterListeners.delete(cb); };
}

// ── Master-bus limiter ───────────────────────────────────────────────────
// Safety net on the receive side: sender-side AGC (voiceProcessor.ts) now
// normalizes everyone's outgoing level, but that's a per-sender, best-effort
// slow adaptation — a sender who just joined (AGC still converging), has AGC
// off, or simply has a hot mic can still hand us a loud signal, and multiple
// participants' gains sum at the master bus regardless. Previously there was
// NO limiting anywhere on playback; this is a fast, mostly-transparent
// ceiling so a loud moment can't clip/distort at the OS mixer, without
// audibly squashing normal conversation (threshold is well above typical
// speech levels — it only engages on genuine peaks).
//
// The compressor node adds its own automatic make-up gain, and it depends on the
// threshold. At the old -6 dBFS it was +3.4 dB (measured in Chromium), so anyone
// played through Web Audio came out 3.4 dB louder than anyone on the <audio>
// element path in the same call, and jumped when their path changed. Now it sits
// above normal speech peaks and a trim cancels its make-up, so this stage is
// unity below the threshold and both paths are equally loud: -17.6 dBFS speech
// stays where it is, and a 0 dBFS input comes out about -2.5 dBFS peak.
export const MASTER_LIMITER_THRESHOLD_DB = -3;
export const MASTER_LIMITER_MAKEUP_DB = 1.7;
let masterLimiter: DynamicsCompressorNode | null = null;

function getMasterLimiter(ctx: AudioContext): DynamicsCompressorNode {
    if (!masterLimiter) {
        masterLimiter = ctx.createDynamicsCompressor();
        masterLimiter.threshold.value = MASTER_LIMITER_THRESHOLD_DB;
        masterLimiter.knee.value = 0;         // hard knee — a limiter, not a leveller
        masterLimiter.ratio.value = 20;       // effectively brick-wall above threshold
        masterLimiter.attack.value = 0.001;   // 1ms — fast enough to catch transients
        masterLimiter.release.value = 0.1;    // 100ms — recovers quickly between peaks
        const makeupTrim = ctx.createGain();
        makeupTrim.gain.value = Math.pow(10, -MASTER_LIMITER_MAKEUP_DB / 20);
        masterLimiter.connect(makeupTrim);
        makeupTrim.connect(ctx.destination);
    }
    return masterLimiter;
}

export function getMasterGain(ctx: AudioContext): GainNode {
    if (!masterGain) {
        masterGain = ctx.createGain();
        masterGain.gain.value = masterSliderToGain(getMasterSlider());
        masterGain.connect(getMasterLimiter(ctx));
    }
    return masterGain;
}

/** Settings calls this when the speaker-volume slider moves. */
export function setMasterVolume(sliderIn: number): void {
    const slider = clampVolumePercent(sliderIn);
    try { secureLocalStore.setItem(MASTER_GAIN_STORAGE_KEY, String(slider)); } catch { /* quota */ }
    const changed = masterSliderCache !== slider;
    masterSliderCache = slider;
    // Element-path chains carry the master volume in element.volume.
    micChains.forEach(c => applyChainVolume(c));
    ssAudioChains.forEach(c => applyChainVolume(c));
    // Crossing 100 % can flip chains between the element and Web Audio paths;
    // the hooks re-evaluate on this notification.
    if (changed) masterListeners.forEach(cb => { try { cb(); } catch { /* ignore */ } });
    if (!sharedAudioCtx || !masterGain) return;
    const t = sharedAudioCtx.currentTime;
    const g = masterGain.gain;
    const cv = g.value;
    g.cancelScheduledValues(t);
    g.setValueAtTime(cv, t);
    g.setTargetAtTime(masterSliderToGain(slider), t, 0.01);
}

/**
 * Auto-resume the AudioContext after the first user gesture. Chrome / Electron
 * suspend the context when it's created without a gesture (cold app launch
 * before the user clicks anything), and our `await ctx.resume()` inside
 * acquireMicChain can fail silently — leaving every participant inaudible
 * until the user happens to cause another resume. Dashboard registers a
 * one-shot global listener that calls this so the resume is guaranteed.
 */
export function unlockAudioContext(): void {
    const ctx = sharedAudioCtx;
    if (!ctx) return;
    if (ctx.state === 'suspended') {
        ctx.resume().catch((err) => {
            console.warn('[audio] context resume failed:', err);
        });
    }
}

// ── Per-user persisted volume read ──────────────────────────────────────────
// usePersistentVolume in VideoTile.tsx writes to the same key; reading here
// lets the chain rebuild path apply the user's chosen value to the freshly
// created gain node BEFORE returning, eliminating the race where the volume
// effect runs against an old / not-yet-built gain node. Default 1.0 matches
// usePersistentVolume's default.
function readPersistedPerUserVolume(identity: string, type: 'mic' | 'screen'): number {
    try {
        const v = secureLocalStore.getItem(`cipherline_vol_${type}_${identity}`);
        if (v === null) return 1;
        const n = parseFloat(v);
        return Number.isFinite(n) ? clampPerUserVolume(n) : 1;
    } catch {
        return 1;
    }
}

// ── Playback path (A/V sync) ────────────────────────────────────────────────
// Every chain plays through ONE of two paths (see utils/avSync.ts for the
// measurements behind this):
//   'element'  — the attached <audio> element itself is audible, at
//                element.volume = per-user × master (≤ 1). This is the plain
//                WebRTC renderer path: lowest latency, and the same path
//                Chromium's own audio/video timing assumes.
//   'webaudio' — the element is silent and the audio goes
//                MediaStreamAudioSourceNode → [NS worklet] → gain → master
//                gain → limiter → destination. Needed ONLY for per-user noise
//                suppression or a combined gain above 100 % (an element can't
//                boost). It costs 30–100 ms of extra audio-only latency
//                (Chromium's source-node FIFO + render buffer + limiter
//                look-ahead [+ NS ring]), which, with no A/V sync group from
//                LiveKit, lands 1:1 as audio-behind-video.
// The path is decided from the PERSISTED per-user volume (written before the
// cross-tile volume event fires) so every acquirer of a shared chain agrees.

/** Fields both chain kinds share for volume and path handling. */
interface PlaybackChainBase {
    path: PlaybackPath;
    attachedEl: HTMLMediaElement;   // audible on 'element', silent (volume 0) on 'webaudio'
    src?: MediaStreamAudioSourceNode;   // 'webaudio' only
    gain?: GainNode;                    // 'webaudio' only — per-user volume/mute
    /** Linear per-user gain the callers last asked for. */
    perUserGain: number;
    /** Linear gain from the incoming-volume leveler (1 = none). Multiplied in
     *  BEFORE the user's own slider is applied, so manual volume keeps working
     *  exactly as before; always 1 for screen-share audio. */
    levelGain: number;
    /** Local mute / deafen / screen-share mute. */
    silenced: boolean;
    /** §39 proximity: set for a person's microphone only (never share audio, never a voice bot). */
    proxId?: string;
    /** 'webaudio' only: proximity's two gains, between `gain` and the master. */
    stage?: Stage;
}

/** Put proximity's gains after a chain's volume if they are needed, and send them to where they should be. */
function syncStage(chain: PlaybackChainBase): void {
    const id = chain.proxId;
    if (!id || !chain.gain || !sharedAudioCtx) return;
    if (!chain.stage) {
        if (!touches(id)) return;
        // At 1/1 this sounds like the direct connection, so it can go in while they talk.
        const to = getMasterGain(sharedAudioCtx);
        chain.gain.disconnect();
        chain.stage = buildStage(sharedAudioCtx, chain.gain, to, { l: 1, r: 1 });
    }
    rampStage(chain.stage, sideGains(targetOf(id)), sharedAudioCtx.currentTime);
}

/** Write the chain's current volume state to whichever path is live. */
function applyChainVolume(chain: PlaybackChainBase): void {
    const wanted = chain.perUserGain * chain.levelGain;
    if (chain.path === 'webaudio') {
        if (chain.gain) chain.gain.gain.value = chain.silenced ? 0 : wanted;
        chain.attachedEl.volume = 0;
        syncStage(chain);
    } else {
        try {
            chain.attachedEl.volume = elementVolumeFor(wanted, masterSliderToGain(getMasterSlider()), chain.silenced)
                * (chain.proxId ? elementFactor(chain.proxId) : 1);
        } catch { /* element detached mid-teardown */ }
    }
}

function pathFor(identity: string, type: 'mic' | 'screen', nsEnabled: boolean): PlaybackPath {
    return choosePlaybackPath({
        nsEnabled,
        perUserGain: sliderToGain(readPersistedPerUserVolume(identity, type)),
        masterGain: masterSliderToGain(getMasterSlider()),
        levelBoost: type === 'mic' && levelBoostLatched.has(identity),
        forceGraph: type === 'mic' && (isBotVoiceIdentity(identity) || isPanned(identity)),
    });
}

// ── Voice-bot loudness cap (speak-only voice bots, V3; plan section 8.3) ──
// We cannot hear what a bot plays (E2EE), so every listener caps it locally: a bot's mic always plays through the
// Web Audio graph with its OWN hard limiter in front of the per-user gain, so a bot cannot blast noise above normal
// speech level whatever it sends; the per-bot slider (BotVoiceTiles) also never goes above 100 %. Speech sits at
// about -17.6 dBFS (see the master limiter note above), so -18 dB with a 20:1 ratio leaves speech/music audible at
// its normal level and flattens anything louder.
export const BOT_LIMITER_THRESHOLD_DB = -18;
function makeBotLimiter(ctx: AudioContext): DynamicsCompressorNode {
    const c = ctx.createDynamicsCompressor();
    c.threshold.value = BOT_LIMITER_THRESHOLD_DB;
    c.knee.value = 0;
    c.ratio.value = 20;
    c.attack.value = 0.002;
    c.release.value = 0.15;
    return c;
}

// ── Incoming-volume leveler (Settings → Voice & Video → "Normalize voice volume") ──
// Per remote MICROPHONE chain: read the talker's level from the RTP
// ssrc-audio-level header extension (RTCRtpReceiver.getSynchronizationSources,
// ~50 ms poll) or, when the SFU does not forward that (LiveKit does not), from
// the receiver's decoded-audio energy in getStats every 250 ms
// (utils/rxStatsLevel.ts), feed audio/receiveLeveler.js, and fold its small slow gain into
// the chain's volume (applyChainVolume). Nothing sits in the audio path for it:
// no tap, no extra node, no latency. It is a cut on the element path; only a
// SUSTAINED boost that the element cannot play (volume tops out at 1) latches
// the talker onto the Web Audio path (latency cost, see utils/avSync.ts).
// See audio/receiveLeveler.js for why this cannot fight the sender's AGC.
const levelBoostLatched = new Set<string>();
/** How long a talker's boost latch outlives their chain (a path change releases and re-acquires within a frame or two). */
export const BOOST_LATCH_FORGET_MS = 5000;
const levelBoostListeners = new Set<() => void>();
function subscribeLevelBoost(cb: () => void): () => void {
    levelBoostListeners.add(cb);
    return () => { levelBoostListeners.delete(cb); };
}
function notifyLevelBoost(): void {
    levelBoostListeners.forEach(cb => { try { cb(); } catch { /* ignore */ } });
}

let levelerTimer: ReturnType<typeof setInterval> | null = null;

/** A 30 s window that heard no speech still says WHY (see rxLevelLog.ts): no source / stale / quiet. */
function logRxNoSpeech(chain: MicChain, identity: string, now: number): void {
    if (now - chain.rxLoggedAtMs < RX_LEVEL_LOG_MS) return;
    if (chain.leveler.activeSec - chain.rxLoggedActiveSec >= RX_LEVEL_MIN_NEW_SPEECH_SEC) return; // the speech path logs it
    chain.rxLoggedAtMs = now;
    const reason = rxNoSpeechReason(chain.rxTally);
    const fields = rxPollFields(chain.rxTally);
    chain.rxTally = newRxPollTally();
    if (!reason || chain.pub.isMuted) return;
    if (reason === chain.rxDiagReason && now - chain.rxDiagAtMs < RX_LEVEL_DIAG_REPEAT_MS) return;
    chain.rxDiagReason = reason;
    chain.rxDiagAtMs = now;
    logCallEvent('rx_level', { slot: slotFor(identity), reason, ...fields });
}

function pollLevelers(): void {
    const now = performance.now();
    micChains.forEach((chain, identity) => {
        const receiver = chain.pub.track?.receiver;
        if (!receiver) return;
        const dt = chain.levelPollAtMs > 0 ? Math.min(0.5, (now - chain.levelPollAtMs) / 1000) : LEVELER_POLL_MS / 1000;
        chain.levelPollAtMs = now;
        // The RTP header level when the receiver has one; else (LiveKit's SFU does not forward it) the
        // decoded level from getStats, delivered asynchronously every RX_STATS_POLL_MS (rxStatsLevel.ts).
        const rxPoll = chain.rxPoll;
        const delivered = pollRxLevel(receiver, rxPoll, () => chain.rxTally, now, dt, (db, readingDt, src) => {
            // The chain may have been rebuilt / reset while getStats ran: that reading is not its.
            if (micChains.get(identity) !== chain || chain.rxPoll !== rxPoll || !isIncomingLevelerEnabled()) return;
            applyLevelReading(chain, identity, db, readingDt, src);
        });
        if (!delivered) logRxNoSpeech(chain, identity, now); // no reading now = a pause (or one in flight): gain holds
    });
}

/** One level reading (RTP header scale, dB) for one talker: feed the leveler, log, apply the gain, step the boost latch. */
function applyLevelReading(chain: MicChain, identity: string, levelDb: number, dt: number, src: RxLevelSrc): void {
    const now = performance.now();
    const masterLinear = masterSliderToGain(getMasterSlider());
    const gainDb = chain.leveler.push(levelDb, dt);
    // Diagnostics: what this talker sends us, what the leveler did to it, and what that
    // adds up to (before the listener's own sliders). Per call-local placeholder, levels only.
    if (now - chain.rxLoggedAtMs >= RX_LEVEL_LOG_MS
        && chain.leveler.activeSec - chain.rxLoggedActiveSec >= RX_LEVEL_MIN_NEW_SPEECH_SEC) {
        chain.rxLoggedAtMs = now;
        chain.rxLoggedActiveSec = chain.leveler.activeSec;
        const wire = chain.leveler.levelDb;
        if (Number.isFinite(wire)) {
            logCallEvent('rx_level', {
                slot: slotFor(identity),
                wire_db: Math.round(wire * 10) / 10,
                rx_gain_db: Math.round(gainDb * 10) / 10,
                heard_db: Math.round((wire + gainDb) * 10) / 10,
                lvl_src: src,
                ...rxPollFields(chain.rxTally),
            });
        }
        chain.rxTally = newRxPollTally();
    } else {
        logRxNoSpeech(chain, identity, now);
    }
    const linear = dbToLinear(gainDb);
    if (Math.abs(gainDb - chain.levelGainDb) >= 0.05) {
        chain.levelGainDb = gainDb;
        chain.levelGain = linear;
        applyChainVolume(chain);
        // Whole-dB milestones only, and no identity: this is for checking a
        // two-person call from DevTools, not a log of who talks.
        if (Math.abs(gainDb - chain.levelLoggedDb) >= 1) {
            chain.levelLoggedDb = gainDb;
            console.info(`[leveler] gain ${gainDb >= 0 ? '+' : ''}${gainDb.toFixed(1)} dB (talker active level ${chain.leveler.levelDb.toFixed(1)} dBFS, ${src} level, path ${chain.path})`);
        }
    }
    if (chain.path === 'element' && !levelBoostLatched.has(identity)) {
        const wants = boostNeedsWebAudio(chain.perUserGain, masterLinear, gainDb);
        const step = stepBoostLatch(chain.boostAccumSec, wants, dt);
        chain.boostAccumSec = step.accumSec;
        if (step.latched) {
            levelBoostLatched.add(identity);
            notifyLevelBoost();
        }
    }
}

/** Run the poll timer exactly while the setting is on and there is a chain. */
function syncLevelerTimer(): void {
    const want = isIncomingLevelerEnabled() && micChains.size > 0;
    if (want && !levelerTimer) {
        levelerTimer = setInterval(pollLevelers, LEVELER_POLL_MS);
    } else if (!want && levelerTimer) {
        clearInterval(levelerTimer);
        levelerTimer = null;
    }
}

/** Forget the talker. `applied` = the leveler is on, so the chain starts at the
 *  leveler's conservative join gain; off = plain unity, nothing applied. */
function resetLeveler(chain: MicChain, applied: boolean): void {
    chain.leveler.reset();
    chain.levelGainDb = applied ? chain.leveler.gainDb : 0;
    chain.levelLoggedDb = chain.levelGainDb;
    chain.levelGain = applied ? dbToLinear(chain.leveler.gainDb) : 1;
    chain.boostAccumSec = 0;
    chain.levelPollAtMs = 0;
    chain.rxPoll = newRxLevelPoll(); // a reading still in flight belongs to the old state (pollLevelers checks)
}

// A talker whose chain is rebuilt mid-call (tile layout change, fullscreen
// toggle, a brief refCount 0) used to restart the leveler from zero and ramp
// all over again - "they come in loud and are slowly turned down", every time
// the layout changed. The state of a released chain is remembered for a while
// so the rebuilt one resumes exactly where it was. Session memory only (never
// persisted): it holds a gain, not an identity record that outlives the call.
const LEVELER_MEMORY_MS = 10 * 60 * 1000;
const levelerMemory = new Map<string, { snap: ReceiveLevelerSnapshot; at: number }>();

// The setting flipped: off = every talker back to unity (and off the boost
// path), on = start measuring from scratch.
subscribeIncomingLeveler(() => {
    const on = isIncomingLevelerEnabled();
    levelerMemory.clear();
    micChains.forEach(c => { resetLeveler(c, on); applyChainVolume(c); });
    if (!on && levelBoostLatched.size) { levelBoostLatched.clear(); notifyLevelBoost(); }
    syncLevelerTimer();
});

function playbackInfoOf(path: PlaybackPath, nsEnabled: boolean): PlaybackInfo {
    const ctx = sharedAudioCtx;
    return {
        path, nsEnabled,
        baseLatency: ctx?.baseLatency,
        outputLatency: ctx?.outputLatency,
    };
}

/**
 * The far end as the echo detector needs it: the RECEIVED track of every remote
 * microphone / share-audio chain the listener can currently hear. A chain that is
 * silenced (local mute of that person, our own deafen, a server deafen) plays
 * nothing, so it can echo nothing and is left out. Tapping the received track
 * rather than a playback node works for both playback paths (element and Web
 * Audio) and sits upstream of the user's volume sliders, which only scale how
 * loud the echo is, not its shape (utils/echoDetector.ts correlates shapes).
 */
export function getAudibleFarEndTracks(): MediaStreamTrack[] {
    const out: MediaStreamTrack[] = [];
    micChains.forEach(c => { if (!c.silenced && c.track.readyState === 'live') out.push(c.track); });
    ssAudioChains.forEach(c => { if (!c.silenced && c.track.readyState === 'live') out.push(c.track); });
    return out;
}

/**
 * The playback path + latency inputs for one remote participant's audio —
 * what the A/V-sync monitor (utils/avSync.ts) needs to turn getStats() into
 * an offset estimate. Null when no chain exists for it.
 */
export function getRemotePlaybackInfo(identity: string, kind: 'mic' | 'screen'): PlaybackInfo | null {
    const chain = kind === 'mic' ? micChains.get(identity) : ssAudioChains.get(identity);
    if (!chain) return null;
    return playbackInfoOf(chain.path, kind === 'mic' ? (chain as MicChain).nsEnabled : false);
}

function logPath(identity: string, kind: 'mic' | 'screen', path: PlaybackPath, nsEnabled: boolean, reason: string): void {
    try {
        if (path === 'webaudio' && sharedAudioCtx) noteWebAudioContext(sharedAudioCtx);
        notePlaybackPath(identity, kind, path, webAudioExtraMs(playbackInfoOf(path, nsEnabled), undefined), reason);
    } catch { /* logging must never break playback */ }
}

/** Attach the track to a fresh <audio> element routed to the user's output
 *  device. Audible only on the element path. */
function attachElement(pub: RemoteTrackPublication, path: PlaybackPath): HTMLMediaElement {
    const el = pub.track!.attach();
    // Start silent either way: applyChainVolume sets the real level once the
    // chain's volume state is in place (no full-volume blip on a quiet peer).
    el.volume = 0;
    if (path === 'element') el.muted = false;
    // Route this attached element to the user's chosen output device. Without
    // this, every chain rebuild would default the new <audio> element to the
    // system speaker even if the user picked headphones in Settings.
    applyOutputDevice(el);
    return el;
}

// ── Mic chain store ─────────────────────────────────────────────────────────
interface MicChain extends PlaybackChainBase {
    refCount: number;
    track: MediaStreamTrack;        // identity check for track replacement
    nsEnabled: boolean;             // identity check for NS rebuild
    pub: RemoteTrackPublication;
    nsWorklet?: AudioWorkletNode;
    nsWorker?: Worker;
    /** A voice bot's own limiter (src -> limiter -> gain); undefined for people. */
    botLimiter?: DynamicsCompressorNode;
    /** Incoming-volume leveler state (see "Incoming-volume leveler" above). */
    leveler: ReceiveLeveler;
    levelGainDb: number;
    levelLoggedDb: number;
    boostAccumSec: number;
    levelPollAtMs: number;
    /** rx_level diagnostics: when it was last logged, and the leveler's speech seconds then. */
    rxLoggedAtMs: number;
    rxLoggedActiveSec: number;
    /** What the last window's polls got (rxLevelLog.ts), and the last no-speech reason logged. */
    rxTally: RxPollTally;
    /** Where the level comes from when the RTP header has none: getStats energy (rxStatsLevel.ts). */
    rxPoll: RxLevelPoll;
    rxDiagReason: RxNoSpeechReason | null;
    rxDiagAtMs: number;
}
const micChains = new Map<string, MicChain>();
onGain((identity) => { const c = micChains.get(identity); if (c) applyChainVolume(c); });
// Per-identity in-flight build/rebuild promises. Without this, two concurrent
// acquireMicChain calls for the same identity (which happens whenever layout
// changes mount overlapping tiles — focus switch in fullscreen, fullscreen
// toggle going back to normal, sidebar↔grid VideoTile transitions) BOTH
// observed "no chain in Map" before either could set it (the await on
// ctx.resume / buildMicInternals sits between the read and the write).
// Both built a full audio graph, the second overwrote the first in the Map,
// and the first's src→gain→ctx.destination chain stayed CONNECTED but
// orphaned — that's the audio-doubling on layout change. Serializing per
// identity guarantees only one build's nodes ever reach the destination.
const micChainBuilds = new Map<string, Promise<MicChain>>();

interface SSAudioChain extends PlaybackChainBase {
    refCount: number;
    track: MediaStreamTrack;
    pub: RemoteTrackPublication;
}
const ssAudioChains = new Map<string, SSAudioChain>();

type MicInternals = Pick<MicChain, 'path' | 'attachedEl' | 'src' | 'gain' | 'stage' | 'nsWorklet' | 'nsWorker' | 'botLimiter'>;

// ── Mic chain build / teardown ──────────────────────────────────────────────
async function buildMicInternals(
    ctx: AudioContext | null,
    pub: RemoteTrackPublication,
    track: MediaStreamTrack,
    nsEnabled: boolean,
    identity: string,
    path: PlaybackPath,
): Promise<MicInternals> {
    // Activate the track in the browser's media pipeline. createMediaStreamSource
    // pulls audio frames only when the track is in some <audio>/<video> element
    // OR when the underlying RTP receiver has an active subscription — the
    // attach() call here is the canonical way to guarantee frames flow. On the
    // element path this element IS the playback.
    const attachedEl = attachElement(pub, path);
    if (path === 'element' || !ctx) return { path: 'element', attachedEl };

    const gain = ctx.createGain();
    // Seed the gain to the user's persisted slider value (with perceptual
    // curve applied). The volume-apply effect in the hook writes this value
    // again on its first run, but seeding here closes the race window where
    // a rebuild lands a fresh gain node at default 1.0 while the volume
    // effect's stale closure is still pointing at the discarded old node.
    gain.gain.value = sliderToGain(readPersistedPerUserVolume(identity, 'mic'));
    // Connect through the master gain so the Settings → Speaker Volume slider
    // can actually scale incoming audio (previously it was a no-op).
    // Somebody proximity already turns down starts turned down: never a blip at full volume.
    let stage: Stage | undefined;
    if (!isBotVoiceIdentity(identity) && touches(identity)) stage = buildStage(ctx, gain, getMasterGain(ctx), sideGains(targetOf(identity)));
    else gain.connect(getMasterGain(ctx));

    const src = ctx.createMediaStreamSource(new MediaStream([track]));

    let nsWorklet: AudioWorkletNode | undefined;
    let nsWorker: Worker | undefined;

    if (nsEnabled) {
        // Wait for the worklet processor to be registered on the AudioContext
        // before constructing the AudioWorkletNode. Without this, Chromium
        // throws InvalidStateError when 3+ participants call this in quick
        // succession — each acquire raced addModule and the constructor.
        if (workletRegistered) {
            try { await workletRegistered; } catch { /* already-registered exceptions are tolerated */ }
        }

        // Phase 3 (reliability audit): sharedRnnoiseMode is decided ONCE, at
        // first getSharedAudioContext() call (try in-worklet synchronous
        // RNNoise, fall back to the Worker-fed design) — every participant on
        // this shared context follows whichever one actually registered.
        // `?? 'worker'` is a defensive fallback for the (should be
        // unreachable, since this function only runs after
        // getSharedAudioContext() has already produced `ctx`) case where the
        // mode somehow wasn't set yet: the Worker-fed design is the
        // longer-proven of the two.
        const mode = sharedRnnoiseMode ?? 'worker';
        nsWorklet = new AudioWorkletNode(ctx, mode === 'inline' ? 'rnnoise-inline-worklet' : 'rnnoise-worklet', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
        });
        // Same +3.5 dB RNNoise compensation the local mic chain applies (see
        // RNNOISE_COMP_GAIN in voiceProcessor.ts) — the worklet only ever
        // applies it to samples it actually processed, so this is safe to set
        // unconditionally. Previously this path had NO compensation at all:
        // toggling per-participant NS on a peer silently dropped them 2-4 dB
        // relative to peers with it off, on top of the local-side inconsistency
        // that RNNOISE_COMP_GAIN already fixed. Shared with the local mic
        // chain (RNNOISE_COMP_GAIN in voiceProcessor.ts) either way.
        nsWorklet.port.postMessage({ type: 'compGain', value: RNNOISE_COMP_GAIN });

        if (mode === 'inline') {
            // No Worker at all for this participant — RNNoise runs directly
            // inside the worklet's own process() call. It manages its own
            // "ready" state internally; sending toggle immediately is safe
            // (the worklet stays in passthrough until it's actually loaded).
            nsWorklet.port.onmessage = ({ data }: MessageEvent) => {
                if (data.type === 'rnnoiseLoadFailed') {
                    console.warn('[useParticipantAudio] In-worklet RNNoise WASM load failed for', identity, '— NS unavailable:', data.error);
                }
            };
            nsWorklet.port.postMessage({ type: 'toggle', enabled: true });
        } else {
            nsWorker = new RNNoiseWorker();
            const channel = new MessageChannel();
            nsWorker.onmessage = ({ data }: MessageEvent) => {
                // P2-REND-12: Worker sends {type:'error'} on WASM load failure.
                // Guard prevents the Worker from leaking (previously this path
                // returned early and never terminated it).
                if (data.type === 'error') {
                    console.warn('[useParticipantAudio] RNNoise WASM load failed for', identity, '— NS unavailable:', data.error);
                    try { nsWorker!.terminate(); } catch { /* ignore */ }
                    return;
                }
                if (data.type !== 'ready') return;
                nsWorker!.onmessage = null; // one-shot
                // The chain may have already been torn down before WASM finished
                // loading — guard with a fresh lookup.
                const live = micChains.get(identity);
                if (!live || live.nsWorker !== nsWorker) {
                    try { nsWorker!.terminate(); } catch { /* ignore */ }
                    return;
                }
                nsWorklet!.port.postMessage(
                    { type: 'workerPort', port: channel.port2 },
                    [channel.port2],
                );
                nsWorklet!.port.postMessage({ type: 'toggle', enabled: true });
            };
            nsWorker.onerror = () => { try { nsWorker?.terminate(); } catch { /* ignore */ } };
            nsWorker.postMessage({ type: 'init' }, [channel.port1]);
        }
    }

    // A voice bot: its own limiter sits right before the gain (see makeBotLimiter).
    const botLimiter = isBotVoiceIdentity(identity) ? makeBotLimiter(ctx) : undefined;
    if (botLimiter) botLimiter.connect(gain);
    const into: AudioNode = botLimiter ?? gain;

    if (nsWorklet) {
        src.connect(nsWorklet);
        nsWorklet.connect(into);
    } else {
        src.connect(into);
    }

    return { path: 'webaudio', attachedEl, src, gain, stage, nsWorklet, nsWorker, botLimiter };
}

function teardownMicInternals(chain: MicInternals & { pub: RemoteTrackPublication }): void {
    try { chain.gain?.disconnect(); } catch { /* ignore */ }
    if (chain.stage) dropStage(chain.stage);
    try { chain.botLimiter?.disconnect(); } catch { /* ignore */ }
    try { chain.nsWorklet?.disconnect(); } catch { /* ignore */ }
    try { chain.src?.disconnect(); } catch { /* ignore */ }
    if (chain.nsWorker) {
        try { chain.nsWorker.onmessage = null; } catch { /* ignore */ }
        try { chain.nsWorker.onerror = null; } catch { /* ignore */ }
        try { chain.nsWorker.postMessage({ type: 'destroy' }); } catch { /* ignore */ }
        const w = chain.nsWorker;
        // Brief delay so the destroy message has a chance to flush before terminate.
        setTimeout(() => { try { w.terminate(); } catch { /* ignore */ } }, 100);
    }
    unregisterOutputDeviceTarget(chain.attachedEl);
    try { chain.pub.track?.detach(chain.attachedEl); } catch { /* ignore */ }
}

async function acquireMicChain(p: RemoteParticipant, nsEnabled: boolean): Promise<MicChain | null> {
    const path = pathFor(p.identity, 'mic', nsEnabled);
    // The shared context is only needed for the Web Audio path. Not creating
    // it for element-only calls also means no Web Audio render thread at all.
    const ctx = path === 'webaudio' ? getSharedAudioContext() : null;
    if (path === 'webaudio' && !ctx) return null;
    if (ctx && ctx.state === 'suspended') {
        try { await ctx.resume(); } catch { /* ignore — Chrome auto-resumes on next user gesture */ }
    }

    const pub = p.getTrackPublication(Track.Source.Microphone) as RemoteTrackPublication | undefined;
    const track = pub?.track?.mediaStreamTrack;
    if (!pub || !track) return null;

    // Wait for any in-flight build/rebuild for this identity to complete
    // first. A loop in case a chained build kicks off another one before
    // we re-check the map. Without serialization here, two concurrent
    // acquires both observe a stale Map state, both call buildMicInternals,
    // and the second overwrites the first — audio doubles via the leaked
    // graph (see micChainBuilds comment).
    let inFlight = micChainBuilds.get(p.identity);
    while (inFlight) {
        try { await inFlight; } catch { /* ignore — propagated below if real */ }
        inFlight = micChainBuilds.get(p.identity);
    }

    let chain = micChains.get(p.identity);
    const needsRebuild = !!(chain && (chain.track !== track || chain.nsEnabled !== nsEnabled || chain.path !== path));

    if (!chain || needsRebuild) {
        const existing = chain;
        const buildPromise = (async (): Promise<MicChain> => {
            if (existing && needsRebuild) {
                // Rebuild internals in-place: tear the old, swap to a fresh set.
                // refCount is preserved — every existing acquirer is now reading
                // the same Map entry but with new internals.
                const reason = existing.path !== path ? 'volume-or-ns' : existing.nsEnabled !== nsEnabled ? 'ns' : 'track';
                teardownMicInternals(existing);
                const internals = await buildMicInternals(ctx, pub, track, nsEnabled, p.identity, path);
                // P2-REND-6: if releaseMicChain fired during the async build it
                // removed existing from the map (refCount → 0). The new nodes are
                // already connected to the destination — tear them down so they
                // don't become an orphaned, un-releasable live audio graph.
                if (!micChains.has(p.identity)) {
                    teardownMicInternals({ ...internals, pub });
                    throw new Error('[audio] mic chain released during rebuild');
                }
                // Another track = another receiver: its stats counters start over (rxStatsLevel.ts).
                if (existing.track !== track) existing.rxPoll = newRxLevelPoll();
                existing.track = track;
                existing.nsEnabled = nsEnabled;
                existing.pub = pub;
                existing.path = internals.path;
                existing.attachedEl = internals.attachedEl;
                existing.src = internals.src;
                existing.gain = internals.gain;
                existing.stage = internals.stage;
                existing.nsWorklet = internals.nsWorklet;
                existing.nsWorker = internals.nsWorker;
                applyChainVolume(existing);
                if (reason !== 'track') logPath(p.identity, 'mic', internals.path, nsEnabled, reason);
                return existing;
            }
            const internals = await buildMicInternals(ctx, pub, track, nsEnabled, p.identity, path);
            const leveler = new ReceiveLeveler();
            const remembered = levelerMemory.get(p.identity);
            levelerMemory.delete(p.identity);
            if (remembered && Date.now() - remembered.at < LEVELER_MEMORY_MS) leveler.restore(remembered.snap);
            const levelOn = isIncomingLevelerEnabled();
            const newChain: MicChain = {
                refCount: 0,
                track,
                nsEnabled,
                pub,
                perUserGain: sliderToGain(readPersistedPerUserVolume(p.identity, 'mic')),
                levelGain: levelOn ? dbToLinear(leveler.gainDb) : 1,
                leveler,
                levelGainDb: levelOn ? leveler.gainDb : 0,
                levelLoggedDb: levelOn ? leveler.gainDb : 0,
                boostAccumSec: 0,
                levelPollAtMs: 0,
                rxLoggedAtMs: performance.now(),
                rxLoggedActiveSec: 0,
                rxTally: newRxPollTally(),
                rxPoll: newRxLevelPoll(),
                rxDiagReason: null,
                rxDiagAtMs: 0,
                silenced: false,
                proxId: isBotVoiceIdentity(p.identity) ? undefined : p.identity,
                ...internals,
            };
            applyChainVolume(newChain);
            micChains.set(p.identity, newChain);
            syncLevelerTimer();
            logPath(p.identity, 'mic', internals.path, nsEnabled, 'join');
            return newChain;
        })();

        micChainBuilds.set(p.identity, buildPromise);
        try {
            chain = await buildPromise;
        } finally {
            // Only delete if we're still the latest build (a newer acquire
            // may have queued behind us and replaced the entry).
            if (micChainBuilds.get(p.identity) === buildPromise) {
                micChainBuilds.delete(p.identity);
            }
        }
    }

    chain.refCount++;
    return chain;
}

function releaseMicChain(identity: string): void {
    const chain = micChains.get(identity);
    if (!chain) return;
    chain.refCount--;
    if (chain.refCount <= 0) {
        if (isIncomingLevelerEnabled()) levelerMemory.set(identity, { snap: chain.leveler.snapshot(), at: Date.now() });
        teardownMicInternals(chain);
        micChains.delete(identity);
        // The boost latch is NOT dropped here. Latching changes the talker's playback path, the hook's effect re-runs
        // on that, and when it is the only holder its cleanup lands here: dropping the latch sent the re-acquire
        // straight back to the element path, which latched again RX_BOOST_LATCH_SEC later, so the talker's whole chain
        // was torn down and rebuilt every ~3.3 s for the rest of the call (call reports 245dd270, 05713bab, 25b4800b,
        // 2026-11-21: one av_sync_playback_path reason=join per talker every 3.3 s). It goes once the talker is gone.
        setTimeout(() => {
            if (micChains.has(identity) || micChainBuilds.has(identity) || !levelBoostLatched.has(identity)) return;
            levelBoostLatched.delete(identity);
            notifyLevelBoost();
        }, BOOST_LATCH_FORGET_MS);
        syncLevelerTimer();
    }
}

// ── Screenshare-audio chain build / teardown ─────────────────────────────────
function buildSSAudioInternals(
    ctx: AudioContext | null,
    pub: RemoteTrackPublication,
    track: MediaStreamTrack,
    identity: string,
    path: PlaybackPath,
): Pick<SSAudioChain, 'path' | 'attachedEl' | 'src' | 'gain'> {
    const attachedEl = attachElement(pub, path);
    if (path === 'element' || !ctx) return { path: 'element', attachedEl };
    const gain = ctx.createGain();
    // Same race-closing seed as the mic chain — apply the persisted slider
    // value (with perceptual curve) so a rebuild doesn't briefly default to 1.0.
    gain.gain.value = sliderToGain(readPersistedPerUserVolume(identity, 'screen'));
    gain.connect(getMasterGain(ctx));
    const src = ctx.createMediaStreamSource(new MediaStream([track]));
    src.connect(gain);
    return { path: 'webaudio', attachedEl, src, gain };
}

function teardownSSAudioInternals(chain: Pick<SSAudioChain, 'attachedEl' | 'src' | 'gain' | 'pub'>): void {
    try { chain.gain?.disconnect(); } catch { /* ignore */ }
    try { chain.src?.disconnect(); } catch { /* ignore */ }
    unregisterOutputDeviceTarget(chain.attachedEl);
    try { chain.pub.track?.detach(chain.attachedEl); } catch { /* ignore */ }
}

/** `source` = whichever remote participant carries the share audio: the sharer, or (phone sharers) their share-audio helper connection. */
function acquireSSAudioChain(p: RemoteParticipant, source: RemoteParticipant = p): SSAudioChain | null {
    const path = pathFor(p.identity, 'screen', false);
    const ctx = path === 'webaudio' ? getSharedAudioContext() : null;
    if (path === 'webaudio' && !ctx) return null;
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => { /* ignore */ });

    const pub = source.getTrackPublication(Track.Source.ScreenShareAudio) as RemoteTrackPublication | undefined;
    const track = pub?.track?.mediaStreamTrack;
    if (!pub || !track) return null;

    let chain = ssAudioChains.get(p.identity);
    if (chain && (chain.track !== track || chain.path !== path)) {
        const pathChanged = chain.path !== path;
        teardownSSAudioInternals(chain);
        const internals = buildSSAudioInternals(ctx, pub, track, p.identity, path);
        chain.track = track;
        chain.pub = pub;
        chain.path = internals.path;
        chain.attachedEl = internals.attachedEl;
        chain.src = internals.src;
        chain.gain = internals.gain;
        applyChainVolume(chain);
        if (pathChanged) logPath(p.identity, 'screen', internals.path, false, 'volume');
    }
    if (!chain) {
        const internals = buildSSAudioInternals(ctx, pub, track, p.identity, path);
        chain = {
            refCount: 0,
            track,
            pub,
            perUserGain: sliderToGain(readPersistedPerUserVolume(p.identity, 'screen')),
            levelGain: 1, // screen-share audio is never leveled
            silenced: false,
            ...internals,
        };
        applyChainVolume(chain);
        ssAudioChains.set(p.identity, chain);
        logPath(p.identity, 'screen', internals.path, false, 'join');
    }
    chain.refCount++;
    return chain;
}

function releaseSSAudioChain(identity: string): void {
    const chain = ssAudioChains.get(identity);
    if (!chain) return;
    chain.refCount--;
    if (chain.refCount <= 0) {
        teardownSSAudioInternals(chain);
        ssAudioChains.delete(identity);
    }
}

// ── Public hook ─────────────────────────────────────────────────────────────
export function useParticipantAudio(
    p: Participant,
    localParticipantIdentity: string | undefined,
    options: {
        volume: number;
        isLocalMuted: boolean;
        isLocalDeafened: boolean;
        isScreenShare?: boolean;
        screenShareVolume?: number;
        isScreenShareMuted?: boolean;
        nsEnabled?: boolean;
        screenShareSubscribed?: boolean;
    },
): void {
    const {
        volume, isLocalMuted, isLocalDeafened,
        isScreenShare, screenShareVolume, isScreenShareMuted,
        nsEnabled = false, screenShareSubscribed = false,
    } = options;
    const isLocal = p.identity === localParticipantIdentity;

    // Track presence as deps so the effect re-runs when the publisher
    // (un)mutes / replaces / adds the track. We pull these at hook-call time
    // because RemoteParticipant doesn't expose change events through React.
    const remote = p as RemoteParticipant;
    // Owner rule 2026-12-12 ("a call must never accept unencrypted media"): in an
    // E2EE room a microphone not labelled GCM is NEVER played, same as a share.
    // The E2EE worker passes a non-encrypted peer's frames straight through, so
    // without this gate an old/modified client would be heard in the clear.
    const micPub = remote.getTrackPublication?.(Track.Source.Microphone);
    const micRoom = useMaybeRoomContext();
    const micTrack = isRemoteMediaLabelledEncrypted(micRoom, micPub) ? micPub?.track?.mediaStreamTrack : undefined;
    // A phone sharer's share audio arrives on its helper connection (utils/shareAudioHelper.ts); everyone else's on their own.
    const helper = useShareAudioHelper(p.identity);
    const ssSource: RemoteParticipant = helper?.getTrackPublication?.(Track.Source.ScreenShareAudio) ? helper : remote;
    const ssPub = ssSource.getTrackPublication?.(Track.Source.ScreenShareAudio);
    // In an E2EE call a share-audio track that is not labelled GCM (or whose
    // publisher's frames fail to decrypt) is NEVER played — the label is the
    // publisher's own claim; see utils/remoteTrackTrust.ts. The reconciler also
    // unsubscribes it, this is the playback-side half.
    const ssRoom = useMaybeRoomContext();
    const ssTrusted = isRemoteTrackTrusted(ssRoom, ssSource.identity, ssPub);
    const ssAudioTrack = ssTrusted ? ssPub?.track?.mediaStreamTrack : undefined;

    // Playback path (element vs Web Audio — see "Playback path" above). Only
    // used as an effect trigger: the chain itself decides from the persisted
    // values so every acquirer of a shared chain lands on the same path.
    const masterSlider = useSyncExternalStore(subscribeMasterSlider, getMasterSlider);
    const masterLinear = masterSliderToGain(masterSlider);
    const levelBoost = useSyncExternalStore(subscribeLevelBoost, () => levelBoostLatched.has(p.identity));
    const panned = useSyncExternalStore(onMixState, () => isPanned(p.identity));
    const micPath = choosePlaybackPath({ nsEnabled, perUserGain: sliderToGain(volume), masterGain: masterLinear, levelBoost, forceGraph: isBotVoiceIdentity(p.identity) || panned });
    const ssPath = choosePlaybackPath({ nsEnabled: false, perUserGain: sliderToGain(screenShareVolume ?? 1), masterGain: masterLinear });

    // Always-current refs for volume state so the async acquire .then() can
    // apply the correct gain immediately after the chain is built or rebuilt.
    // The volume effect also writes, but it runs synchronously and may see an
    // absent or stale chain entry when a track is replaced (server-mute/unmute
    // publishes a new MediaStreamTrack). Without the re-apply here, the rebuilt
    // chain's gain stays at the localStorage-seeded default and isLocalMuted /
    // isLocalDeafened are never honoured until the next volume-effect trigger.
    const volumeRef = useRef(volume);
    const isLocalMutedRef = useRef(isLocalMuted);
    const isLocalDeafenedRef = useRef(isLocalDeafened);
    // A moderator's server deafen silences other people's MICROPHONES only (the
    // share-audio chain below never reads it): it is not part of `isLocalDeafened`.
    const serverDeafened = useLocalServerDeafened();
    const serverDeafenedRef = useRef(serverDeafened);
    volumeRef.current = volume;
    isLocalMutedRef.current = isLocalMuted;
    isLocalDeafenedRef.current = isLocalDeafened;
    serverDeafenedRef.current = serverDeafened;

    // ── Mic chain ref-counted acquire ───────────────────────────────────────
    // acquireMicChain is async (it awaits the worklet-module registration to
    // avoid the InvalidStateError race when 3+ participants land in quick
    // succession). useEffect can't itself be async — we wrap with a
    // cancellation flag. If the effect cleans up before acquire resolves,
    // the resolved chain still gets refcount++'d (acquire side-effects
    // happen even on cancel), so we ALWAYS release on cleanup to keep the
    // refcount balanced.
    useEffect(() => {
        if (isLocal) return;
        if (!micTrack) return;
        let cancelled = false;
        let acquired = false;
        acquireMicChain(remote, nsEnabled).then(chain => {
            if (cancelled) {
                // Component unmounted before chain finished building.
                // The refcount was still incremented by acquire — release
                // immediately so we don't leak the chain.
                if (chain) releaseMicChain(p.identity);
                return;
            }
            acquired = !!chain;
            // Re-apply volume immediately after the (possibly async) chain
            // build/rebuild. The synchronous volume effect ran against a missing
            // or stale gain entry — this write corrects it using the latest values
            // via the always-current refs above.
            if (chain) {
                chain.perUserGain = sliderToGain(volumeRef.current);
                chain.silenced = shouldSilenceMicAudio({
                    isLocalMuted: isLocalMutedRef.current,
                    isLocalDeafened: isLocalDeafenedRef.current,
                    serverDeafened: serverDeafenedRef.current,
                });
                applyChainVolume(chain);
            }
        }).catch(err => {
            console.warn('[useParticipantAudio] mic chain acquire failed:', err);
        });
        return () => {
            cancelled = true;
            if (acquired) releaseMicChain(p.identity);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isLocal, p.identity, nsEnabled, micTrack, micPath]);

    // Volume / mute apply to the SHARED gain. Idempotent: every caller writes
    // the same persistent-volume value (per-identity localStorage), so even
    // with N tiles all running this effect, the writes don't fight.
    //
    // The chain lookup is intentionally fresh on every effect run (not closed
    // over from acquire) — chain objects are mutated in place during rebuilds,
    // so re-reading from the Map gets the latest gain node reference.
    useEffect(() => {
        if (isLocal) return;
        const chain = micChains.get(p.identity);
        if (!chain) return;
        chain.perUserGain = sliderToGain(volume);
        chain.silenced = shouldSilenceMicAudio({ isLocalMuted, isLocalDeafened, serverDeafened });
        applyChainVolume(chain);
    }, [isLocal, p.identity, volume, isLocalMuted, isLocalDeafened, serverDeafened, micTrack, nsEnabled, micPath]);

    // ── Screenshare-audio chain ref-counted acquire ─────────────────────────
    useEffect(() => {
        if (isLocal || !isScreenShare) return;
        // Not watching → never attach. (Not received either: see the header.)
        if (!screenShareSubscribed) return;
        if (!ssAudioTrack) return;
        const chain = acquireSSAudioChain(remote, ssSource);
        if (!chain) return;
        return () => releaseSSAudioChain(p.identity);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isLocal, isScreenShare, screenShareSubscribed, p.identity, ssAudioTrack, ssPath]);

    useEffect(() => {
        if (isLocal || !isScreenShare) return;
        const chain = ssAudioChains.get(p.identity);
        if (!chain) return;
        chain.perUserGain = sliderToGain(screenShareVolume ?? 1);
        // Self-deafen / muting this share only. NOT the moderator's server deafen:
        // a server-deafened member keeps hearing screen shares (and seeing video).
        chain.silenced = shouldSilenceShareAudio({ isLocalDeafened, isScreenShareMuted: !!isScreenShareMuted });
        applyChainVolume(chain);
    }, [isLocal, isScreenShare, p.identity, screenShareVolume, isLocalDeafened, isScreenShareMuted, ssAudioTrack, ssPath]);
}
