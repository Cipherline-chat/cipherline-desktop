/**
 * What the signed-in account's plan allows a call to send (Pro vs Ultra). Set from GET /billing/status
 * (SubscriptionContext), read wherever a share or the microphone picks a frame rate or bitrate.
 *
 * Call media is end-to-end encrypted and passes the call server unread, so these limits are applied here, by the
 * publisher. Until the status arrives (or with an older API) the limits are what Pro had before Ultra existed.
 */
import { LEGACY_MEDIA, STEREO_MIC_BPS, type MediaLimits } from '@cipherline/shared';
import { rememberedMicLayout, type MicChannelMode } from './micChannels';

let current: MediaLimits = LEGACY_MEDIA;
const listeners = new Set<() => void>();

export function getPlanMedia(): MediaLimits {
    return current;
}

export function setPlanMedia(media: MediaLimits | null | undefined): void {
    const next = media ?? LEGACY_MEDIA;
    if (next.share_max_fps === current.share_max_fps && next.share_max_bps === current.share_max_bps
        && next.mic_max_bps === current.mic_max_bps && next.stereo_mic === current.stereo_mic) return;
    current = next;
    listeners.forEach((l) => l());
}

export function subscribePlanMedia(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

// Stereo is fixed when a call is joined (the mic is published with it), so the choice for the running call lives here.
let callStereo = false;

/** True when the running call sends a stereo microphone. */
export function getCallStereo(): boolean {
    return callStereo;
}

export function setCallStereo(stereo: boolean): void {
    callStereo = stereo;
}

/**
 * Whether a call joins in stereo: only on a plan that has it, and then "Stereo" always, "Auto" (the default) only for a
 * microphone that has been seen to carry real stereo.
 */
export function wantsStereoMic(settings: { micChannels?: MicChannelMode; micDeviceId?: string } | null | undefined): boolean {
    if (!current.stereo_mic) return false;
    const mode = settings?.micChannels ?? 'auto';
    return mode === 'stereo' || (mode === 'auto' && rememberedMicLayout(settings?.micDeviceId ?? '') === 'stereo');
}

/** What the microphone is encoded at: the plan's rate, doubled up for two channels. */
export function micPublishBitrate(stereo: boolean): number {
    return stereo && current.stereo_mic ? STEREO_MIC_BPS : current.mic_max_bps;
}
