/**
 * The last picture of a remote screen share, handed from the tile that is going
 * away to the tile that replaces it when a viewer changes HOW they watch it
 * (focus / unfocus, fullscreen in or out, any other remount of the same stream).
 *
 * Each view is its own <video>; a new element starts black and a static screen
 * sends no new pictures, so without this it can stay black. The old tile leaves its
 * frame here from its attach-effect cleanup (before `detach` blanks the element); the
 * new tile takes it on mount and shows it until its own <video> paints.
 *
 * Decrypted E2EE content, so the rules of utils/shareHoldFrame.ts apply: one canvas,
 * in memory, on this device, never uploaded, written or logged. Kept only a few
 * seconds, and only for the SAME publication (track SID): a different or ended share
 * never inherits it.
 */
import { captureHeldFrame, releaseHeldFrame, type HeldFrame } from './shareHoldFrame';

/** The handover is a fraction of a second; this only bounds a frame nobody took. */
export const VIEW_FRAME_TTL_MS = 5000;

interface Entry { frame: HeldFrame; trackSid: string; timer: ReturnType<typeof setTimeout> }
const entries = new Map<string, Entry>();

const keyOf = (identity: string, source: string) => `${identity}:${source}`;

function drop(key: string): void {
    const e = entries.get(key);
    if (!e) return;
    clearTimeout(e.timer);
    entries.delete(key);
    releaseHeldFrame(e.frame);
}

/** Take the picture off `video` for the next tile of this share. A no-op without a decoded frame. */
export function stashViewFrame(identity: string, source: string, trackSid: string, video: HTMLVideoElement | null): void {
    if (!trackSid) return;
    // Source resolution (no box): the next view may be bigger (fullscreen).
    const frame = captureHeldFrame(video, null, 1);
    if (!frame) return;
    const key = keyOf(identity, source);
    drop(key);
    entries.set(key, { frame, trackSid, timer: setTimeout(() => drop(key), VIEW_FRAME_TTL_MS) });
}

/**
 * A view that opens while the old one stays on screen (an overlay over the grid) has nothing stashed:
 * copy the picture from another element already showing this same track. Null when none has a frame.
 */
export function frameFromSibling(elements: readonly unknown[], own: HTMLVideoElement | null): HeldFrame | null {
    for (const el of elements) {
        // By name, not `instanceof`: a tile in the call pop-out belongs to another document's HTMLVideoElement.
        if (el === own || (el as Node | null)?.nodeName !== 'VIDEO') continue;
        const frame = captureHeldFrame(el as HTMLVideoElement, null, 1);
        if (frame) return frame;
    }
    return null;
}

/** Hand the stashed picture to its new tile (it owns and releases it), or null if none matches. */
export function takeViewFrame(identity: string, source: string, trackSid: string | undefined): HeldFrame | null {
    const key = keyOf(identity, source);
    const e = entries.get(key);
    if (!e) return null;
    if (!trackSid || e.trackSid !== trackSid) { drop(key); return null; }
    clearTimeout(e.timer);
    entries.delete(key);
    return e.frame;
}

/** The share ended or the viewer stopped watching: nothing may outlive that. */
export function dropViewFrame(identity: string, source: string): void {
    drop(keyOf(identity, source));
}
