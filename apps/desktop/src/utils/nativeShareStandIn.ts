/**
 * Which tracks are a native (host-encoded) share's STAND-IN: the tiny generated track that only gives Chromium's sender something to carry
 * (nativeShareDummy.ts); the picture comes from the host's encoder and replaces each of its frames in the E2EE worker.
 *
 * Its sender limits are not a picture's. The pipeline publishes a low layer of 150 kbps and a frame rate well above the share's
 * (nativeSharePipeline.ts), because libwebrtc fills the low layer up to its limit before the full layer gets anything, and drops a stand-in
 * frame that comes sooner than 1 / maxFramerate after the previous one, and every dropped one is a picture that cannot be carried. The code
 * that sizes an ordinary share's sender (screenShare.applyScreenShareSenderParams) ran on the stand-in too, right after the publish, and put
 * the real lighter copy's 2.7-3 Mbps and the share's own frame rate back on it (since the 150 kbps limit was made, 2026-12-15): whenever the
 * uplink estimate was under ~3 Mbps plus the camera the full layer was paused and the viewers' picture froze, and a 90 fps share lost
 * stand-in frames until the queue overflowed. So the track says what it is, and that code leaves its sender alone.
 */
const standIns = new WeakSet<object>();

export function markStandInTrack<T extends object>(track: T): T { standIns.add(track); return track; }
export function isStandInTrack(track: object | null | undefined): boolean { return !!track && standIns.has(track); }
