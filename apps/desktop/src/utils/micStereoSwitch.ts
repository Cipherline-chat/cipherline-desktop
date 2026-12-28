/**
 * Changing Stereo / Auto / Mono during a call. How many channels the mic sends is fixed when it is published, so the
 * mic is taken down and published again: everyone else gets the new sound without anyone leaving the call.
 * Mute is kept (it lives on the track), and the call's mic processor is re-attached by the publish itself.
 */
import { micPublishBitrate, setCallStereo } from './planMedia';

export interface SwitchableMicTrack {
    getProcessor(): unknown;
    stopProcessor(): Promise<void>;
    restartTrack(options?: MediaTrackConstraints): Promise<void>;
}

export interface MicPublisher<T extends SwitchableMicTrack> {
    getTrack(): T | null;
    /** Must leave the track running. */
    unpublish(track: T): Promise<unknown>;
    publish(track: T, options: { forceStereo: boolean; audioPreset: { maxBitrate: number } }): Promise<unknown>;
    /** The capture constraints for the mode just set. */
    constraints(): MediaTrackConstraints;
    /** So a mic published later (joined muted, reconnect) follows too. */
    setPublishDefaults(options: { forceStereo: boolean; audioPreset: { maxBitrate: number } }): void;
}

let chain: Promise<void> = Promise.resolve();

/** Serialised: a second change waits for the first, so the mic is never published twice. */
export function switchCallStereo<T extends SwitchableMicTrack>(stereo: boolean, mic: MicPublisher<T>): Promise<void> {
    chain = chain.then(async () => {
        setCallStereo(stereo);
        const options = { forceStereo: stereo, audioPreset: { maxBitrate: micPublishBitrate(stereo) } };
        mic.setPublishDefaults(options);
        const track = mic.getTrack();
        if (!track) return;
        if (track.getProcessor()) await track.stopProcessor();
        await mic.unpublish(track);
        try {
            await track.restartTrack(mic.constraints());
        } finally {
            // Published again even if the re-open failed: a call must never be left without its mic.
            await mic.publish(track, options);
        }
    }).catch((err) => { console.warn('[Mic] switching stereo failed:', err); });
    return chain;
}
