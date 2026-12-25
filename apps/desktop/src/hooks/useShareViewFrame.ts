/**
 * React side of utils/shareViewFrame.ts. `stash` goes in the tile's attach-effect
 * cleanup; on mount the tile takes whatever its predecessor left and shows it until
 * its own <video> paints a real frame. A static share may never paint on a fresh
 * element, so there is no timeout: the picture stays until the track changes, ends,
 * or the tile goes.
 */
import React from 'react';
import { ParticipantEvent, type Participant, type Track } from 'livekit-client';
import { isRealFrameSize, releaseHeldFrame, type HeldFrame } from '../utils/shareHoldFrame';
import { frameFromSibling, stashViewFrame, takeViewFrame } from '../utils/shareViewFrame';

export interface ShareViewFrameOptions {
    /** Remote screen-share tiles only. */
    enabled: boolean;
    participant: Participant;
    source: Track.Source;
    videoRef: React.RefObject<HTMLVideoElement | null>;
    /** The publication's current track (null while it is not subscribed yet). */
    liveTrack: unknown;
}

export function useShareViewFrame({ enabled, participant, source, videoRef, liveTrack }: ShareViewFrameOptions) {
    const [frame, setFrame] = React.useState<HeldFrame | null>(null);
    const frameRef = React.useRef<HeldFrame | null>(null);

    const release = React.useCallback(() => {
        const f = frameRef.current;
        if (!f) return;
        frameRef.current = null;
        releaseHeldFrame(f);
        setFrame(null);
    }, []);

    // Before first paint, so there is no black frame in between.
    React.useLayoutEffect(() => {
        if (!enabled) return;
        const pub = participant.getTrackPublication(source);
        // This runs before the new element is attached, so every attached element is another view.
        const taken = takeViewFrame(participant.identity, String(source), pub?.trackSid)
            ?? frameFromSibling(pub?.track?.attachedElements ?? [], videoRef.current);
        if (!taken) return;
        frameRef.current = taken;
        setFrame(taken);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount
    }, []);

    // The new element's first real picture ends it.
    React.useEffect(() => {
        if (!frame) return;
        const el = videoRef.current;
        if (!el || !liveTrack) return;
        let cancelled = false;
        let handle = 0;
        const painted = (): boolean => {
            if (cancelled || !isRealFrameSize(el.videoWidth, el.videoHeight) || el.readyState < 2) return false;
            release();
            return true;
        };
        if (typeof el.requestVideoFrameCallback === 'function') {
            const onFrame = () => { if (!painted() && !cancelled) handle = el.requestVideoFrameCallback(onFrame); };
            handle = el.requestVideoFrameCallback(onFrame);
            return () => { cancelled = true; el.cancelVideoFrameCallback(handle); };
        }
        el.addEventListener('loadeddata', painted);
        return () => { cancelled = true; el.removeEventListener('loadeddata', painted); };
    }, [frame, liveTrack, videoRef, release]);

    // Share ended, muted or replaced: the picture is no longer that share's.
    React.useEffect(() => {
        if (!frame) return;
        const sid = participant.getTrackPublication(source)?.trackSid;
        const gone = () => release();
        participant.on(ParticipantEvent.TrackUnpublished, gone);
        participant.on(ParticipantEvent.TrackMuted, gone);
        const cur = participant.getTrackPublication(source)?.trackSid;
        if (!cur || cur !== sid) release();
        return () => {
            participant.off(ParticipantEvent.TrackUnpublished, gone);
            participant.off(ParticipantEvent.TrackMuted, gone);
        };
    }, [frame, participant, source, release]);

    React.useEffect(() => () => {
        releaseHeldFrame(frameRef.current);
        frameRef.current = null;
    }, []);

    const stash = React.useCallback((el: HTMLVideoElement | null, trackSid: string | undefined) => {
        if (!enabled || !trackSid) return;
        stashViewFrame(participant.identity, String(source), trackSid, el);
    }, [enabled, participant, source]);

    return { frame, stash };
}
