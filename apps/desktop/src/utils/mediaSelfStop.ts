/**
 * mediaSelfStop - decide whether OUR camera / screen share stopped on its own,
 * and say why. Pure logic, LiveKit-free; components/call/LocalMediaStopGuard
 * does the Room plumbing.
 *
 * Why it exists (staging.229 reports, one tester): "camera randomly turns off
 * with no audio to indicate it shut off", "screenshare stopped itself". The
 * evidence was share_power restore/apply pairs (the webcam went not-live and
 * came back) with NOTHING saying why. Three silences stacked:
 *   - CallPane skips the LOCAL camera's TrackMuted event for sounds (the press
 *     plays camera_off itself - toggleCamera), so a mute nobody pressed made no
 *     sound;
 *   - livekit-client mutes a camera whose MediaStreamTrack `ended` and could not
 *     be restarted (Room handleTrackEnded: restartTrack, else track.mute()) without
 *     a word to the app;
 *   - nothing logged a track `ended`, a mute, or an unexpected unpublish.
 *
 * A stop is "unprompted" when no press (toggleCamera / its keybind) happened
 * just before it and no deliberate republish is under way.
 */

/** A press this recent explains a camera mute (the track events arrive a few hundred ms after the press). */
import { t } from '../i18n';
import { shareCaptureNoticeText } from './shareCaptureNotice';
export const USER_INTENT_WINDOW_MS = 5_000;
/** A track `ended` this long before a mute is taken as the cause of it. */
export const ENDED_CAUSE_WINDOW_MS = 15_000;
/** A camera / share unpublish with no new publication this soon after is a stop, not a republish. */
export const UNPUBLISH_SETTLE_MS = 3_000;

let lastUserCameraAt = Number.NEGATIVE_INFINITY;

/** The user pressed the camera button / keybind (SidebarConference.toggleCamera). */
export function noteUserCameraAction(now: number = Date.now()): void { lastUserCameraAt = now; }
export function userCameraActionRecent(now: number = Date.now(), windowMs: number = USER_INTENT_WINDOW_MS): boolean {
    return now - lastUserCameraAt >= 0 && now - lastUserCameraAt < windowMs;
}

/** A stop or restart of the share the APP or the user asked for explains the unpublish that follows. */
export const DELIBERATE_SHARE_WINDOW_MS = 15_000;
let lastDeliberateShareAt = Number.NEGATIVE_INFINITY;
export function noteDeliberateShareChange(now: number = Date.now()): void { lastDeliberateShareAt = now; }
export function deliberateShareChangeRecent(now: number = Date.now(), windowMs: number = DELIBERATE_SHARE_WINDOW_MS): boolean {
    return now - lastDeliberateShareAt >= 0 && now - lastDeliberateShareAt < windowMs;
}
/**
 * A screen share whose capture track `ended` by itself (Windows stopped giving frames: a permission or
 * display-change prompt, a GPU reset; report 06a382ba, "every 10-25 min the stream just stops, sometimes a
 * Windows allow / don't allow window") is started again from the same source, quietly, up to
 * SHARE_AUTO_RESTART_MAX times per SHARE_AUTO_RESTART_WINDOW_MS. A WINDOW source is never restarted
 * (its ending is usually the program closing) and neither is anything the user stopped.
 */
export const SHARE_AUTO_RESTART_MAX = 2;
export const SHARE_AUTO_RESTART_WINDOW_MS = 10 * 60_000;
export function planShareAutoRestart(
    reason: ShareEndReason | null, sourceId: string | null | undefined, restartedAt: readonly number[], now: number,
): boolean {
    if (reason !== 'capture_ended' || !sourceId) return false;
    if (sourceId.startsWith('window:')) return false;
    return restartedAt.filter(at => now - at >= 0 && now - at < SHARE_AUTO_RESTART_WINDOW_MS).length < SHARE_AUTO_RESTART_MAX;
}
/**
 * The host said that no capture method got a picture of the source (utils/shareCaptureNotice.ts), and ends the track right after. Such a share
 * is not started again: it would fail the same way, and look like a share that keeps crashing.
 */
export const CAPTURE_FAILED_WINDOW_MS = 10_000;
let captureFailedAt = Number.NEGATIVE_INFINITY;
export function noteShareCaptureFailed(now: number = Date.now()): void { captureFailedAt = now; }
export function shareCaptureFailedRecent(now: number = Date.now()): boolean {
    return now - captureFailedAt >= 0 && now - captureFailedAt < CAPTURE_FAILED_WINDOW_MS;
}
export interface ShareRestarter { sourceId: () => string | null; restart: () => void }
let shareRestarter: ShareRestarter | null = null;
let shareRestartTimes: number[] = [];
/** SidebarConference registers how to start the last live share again. */
export function registerShareRestarter(r: ShareRestarter | null): void { shareRestarter = r; }
/** Called by LocalMediaStopGuard on an unprompted share end. True when the share was restarted. */
export function tryAutoRestartShare(reason: ShareEndReason | null, now: number = Date.now()): boolean {
    const r = shareRestarter;
    if (!r || !planShareAutoRestart(reason, r.sourceId(), shareRestartTimes, now)) return false;
    shareRestartTimes = shareRestartTimes.filter(at => now - at < SHARE_AUTO_RESTART_WINDOW_MS).concat(now);
    r.restart();
    return true;
}
export function __resetMediaSelfStopForTests(): void {
    shareRestarter = null;
    shareRestartTimes = [];
    captureFailedAt = Number.NEGATIVE_INFINITY;
    lastUserCameraAt = Number.NEGATIVE_INFINITY;
    lastDeliberateShareAt = Number.NEGATIVE_INFINITY;
}

export type CameraStopReason = 'device_ended' | 'muted_unprompted' | 'unpublished_unprompted';

export interface CameraStopFacts {
    /** What LiveKit reported: the publication was muted, or unpublished. */
    event: 'muted' | 'unpublished';
    /** The user pressed the camera control just before. */
    userRecent: boolean;
    /** A deliberate make-before-break republish is in flight (cameraPublish.isCameraRepublishing). */
    republishing: boolean;
    /** ms since the capture track last fired `ended`, or null if it has not. */
    sinceEndedMs: number | null;
    /** The room is connected (a leave unpublishes everything and is not a self-stop). */
    roomConnected: boolean;
    /** For 'unpublished': a camera publication exists again after the settle window. */
    replacementPresent?: boolean;
}

/** The reason, or null when this is NOT an unprompted stop (a press, a republish, a leave, a swap that landed). */
export function classifyCameraStop(f: CameraStopFacts): CameraStopReason | null {
    if (!f.roomConnected || f.userRecent) return null;
    if (f.event === 'muted') {
        if (f.sinceEndedMs !== null && f.sinceEndedMs >= 0 && f.sinceEndedMs < ENDED_CAUSE_WINDOW_MS) return 'device_ended';
        return 'muted_unprompted';
    }
    if (f.republishing || f.replacementPresent) return null;
    return 'unpublished_unprompted';
}

export type ShareEndReason = 'capture_failed' | 'capture_ended' | 'unpublished_unprompted';

export interface ShareEndFacts {
    roomConnected: boolean;
    /** The user pressed stop, or the app is restarting the share on purpose (a start in flight, a hold armed). */
    deliberate: boolean;
    /** Another screen-share publication is present after the settle window (a swap landed). */
    replacementPresent: boolean;
    /** ms since a screen-share capture track fired `ended`, or null. */
    sinceEndedMs: number | null;
    /** The host said just now that no capture method got a picture (shareCaptureFailedRecent). */
    captureFailed?: boolean;
}

export function classifyShareEnd(f: ShareEndFacts): ShareEndReason | null {
    if (!f.roomConnected || f.deliberate || f.replacementPresent) return null;
    if (f.captureFailed) return 'capture_failed';
    if (f.sinceEndedMs !== null && f.sinceEndedMs >= 0 && f.sinceEndedMs < ENDED_CAUSE_WINDOW_MS) return 'capture_ended';
    return 'unpublished_unprompted';
}

/** The user-facing line for each stop (no device or app names). */
export function cameraStopNotice(reason: CameraStopReason): string {
    return reason === 'device_ended'
        ? t('Your camera stopped (the device was disconnected or taken by another app). Turn it back on to continue.')
        : t('Your camera turned off by itself. Turn it back on to continue.');
}
export function shareEndNotice(reason: ShareEndReason): string {
    if (reason === 'capture_failed') return shareCaptureNoticeText('capture_failed');
    return reason === 'capture_ended'
        ? t('Your screen share ended because the screen or window stopped being captured. Share again to continue.')
        : t('Your screen share ended unexpectedly. Share again to continue.');
}
