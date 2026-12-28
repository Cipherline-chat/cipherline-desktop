/**
 * Start a screen share at a real bitrate instead of WebRTC's 300 kbps.
 *
 * ── Why a share "takes a while to load"
 *
 * WebRTC's bandwidth estimate (GCC) for a peer connection starts at 300 kbps
 * and only grows as it measures the link. In a call the publisher connection
 * usually carries nothing but the mic (~64 kbps), which never gives it a
 * reason to grow — so when a share is added the estimate is still ~300 kbps.
 * The encoder is told to fit the share into that, and with
 * 'maintain-framerate' it does it by shrinking the PICTURE: a 1440p share
 * goes out as 640×360 or 480×270. GCC then climbs at ~7 %/s. Measured in
 * the harness (this Electron 43 + livekit-client 2.18.8 + E2EE, LiveKit
 * v1.9.12, real X11 capture of a 2560×1440 display, H.264, mic already
 * published): first frame 640×360, still 1280×720 at ~3.5 Mbps after 38 s.
 * That is the "loading" the sharer and the viewers see.
 *
 * LiveKit already fixes this for VP9 only: it adds
 * `x-google-start-bitrate` (0.7 × the encoding's maxBitrate) to the SDP. Our
 * shares are H.264 / H.265 / VP8, where it adds nothing. The same attribute
 * placed in the publisher's ANSWER for the share's m-section works for all of
 * them (measured: munging the offer alone does nothing for VP8/H.264 — the
 * send codec's parameters come from the answer); with it the first frame
 * leaves at full resolution and the estimate starts where we put it.
 *
 * ── What this does, and what it deliberately does not
 *
 * - Only the answer to the negotiation that adds a SCREEN SHARE sender, once
 *   (armed by LiveKit's synchronous `localSenderCreated`, disarmed when that
 *   answer is applied). Later renegotiations carry no start bitrate, and
 *   WebRTC only resets its estimate when one is present.
 * - Never LOWERS a measured estimate: when the connection already sends video
 *   (a camera is on, a second share) and measures at least the target, nothing
 *   is changed. With no other video the reading is not a measurement and the
 *   start bitrate is set anyway.
 * - Leaves an existing x-google-start-bitrate alone (LiveKit's own VP9 munge).
 * - Start = half the share's maxBitrate, capped at 12 Mbps. It is only a
 *   starting point: GCC still backs off within a round trip or two if the
 *   uplink cannot carry it. (LiveKit's VP9 rule is 0.7 × maxBitrate with no
 *   cap — up to ~25 Mbps for a 1440p60 share.)
 * - Nothing about E2EE: the SDP carries no keys, and the frames are encrypted
 *   exactly as before.
 */
import { logCallEvent } from './callEventLog';

/**
 * Never start above this (kbps). 12 Mbps = half of the largest ceilings a
 * Windows/Mac share is given (4K / 1440p60 H.264/H.265, 18-25 Mbps), so those
 * start at about half like every smaller preset instead of at 8 Mbps (a third
 * or less). Owner 2026-11-13: "blocky then clears up" on Mac. It is only a
 * starting point: GCC backs off within a round trip or two on a slow uplink.
 */
export const SHARE_START_CAP_KBPS = 12_000;
/** Fraction of the share's maxBitrate to start at. */
export const SHARE_START_FRACTION = 0.5;

const START_ATTR = 'x-google-start-bitrate';
const MIN_ATTR = 'x-google-min-bitrate';

/**
 * ── Riding out delay-only dips (owner reports 2026-12-17)
 *
 * libwebrtc's delay-based estimator reads a ping jump (20 -> 70-125 ms, 0 % loss: home/ISP path, nothing to do with
 * the share's own rate) as congestion and cuts the send estimate 41 -> 5 -> 0.3 Mbps within seconds; only the 720p
 * copy survives, at QP 51 ("blocky, unwatchable"), and the climb back (~7 %/s) is cut again by the next episode. The
 * same link carried 22 Mbps minutes before and after. `x-google-min-bitrate` clamps the estimate from below, so a
 * share on a link that RECENTLY carried much more keeps a floor and never falls to that. It is only set when the
 * stored uplink reading (`readUplinkHintKbps`, <= 6 h old, fades 5 % per reading) shows the link carried at least
 * 1/SHARE_MIN_HINT_FRACTION (3.3x) the floor, so a link that never carried it gets none. Never above SHARE_MIN_CAP_FRACTION of the share's ceiling.
 */
export const SHARE_MIN_CAP_FRACTION = 0.3;
export const SHARE_MIN_HINT_FRACTION = 0.3;
/** A floor below this is no help. */
export const SHARE_MIN_FLOOR_KBPS = 1_500;

/** The floor (kbps) for a share with ceiling `maxBitrateBps`, from the remembered link rate. Null = none. */
export function shareMinKbps(maxBitrateBps: number, hintKbps?: number | null): number | null {
    if (!Number.isFinite(maxBitrateBps) || maxBitrateBps <= 0) return null;
    if (typeof hintKbps !== 'number' || !Number.isFinite(hintKbps) || hintKbps <= 0) return null;
    const floor = Math.round(Math.min(maxBitrateBps * SHARE_MIN_CAP_FRACTION / 1000, hintKbps * SHARE_MIN_HINT_FRACTION));
    if (floor < SHARE_MIN_FLOOR_KBPS) return null;
    return floor;
}
const VIDEO_CODECS = /^(VP8|VP9|H264|H265|AV1)$/i;

/**
 * What this connection carried last time. A start at "half the ceiling" is the safe blind guess, but on a fast link
 * it is a third of what the link can do, and the estimate then climbs only ~7 %/s from there: the 2026-12-12 share
 * on a 50 Mbps uplink started at 5.7 Mbps (the camera held another 4.7) and took 30 s to reach 19, so viewers saw
 * a soft, dropping picture all that time. With a reading from a recent share/call we start at this fraction of it
 * (never above SHARE_START_HINT_MAX_FRACTION of the share's own ceiling, never below the blind start). It is
 * only a starting point: the estimate still backs off within a round trip or two if the link has since got worse.
 */
export const SHARE_START_HINT_FRACTION = 0.6;
export const SHARE_START_HINT_MAX_FRACTION = 0.85;
/** A reading older than this is not trusted (the person may be on another network now). */
export const UPLINK_HINT_TTL_MS = 6 * 60 * 60 * 1000;
/** Each new reading first lets the stored one fade by this factor, so a worse network is believed within minutes. */
export const UPLINK_HINT_FADE = 0.95;
export const UPLINK_HINT_KEY = 'cipherline_uplink_hint';

export interface UplinkHint { kbps: number; at: number }

/** The stored hint (kbps) when it is fresh, else null. */
export function readUplinkHintKbps(read: (k: string) => string | null, now: number): number | null {
    try {
        const raw = read(UPLINK_HINT_KEY);
        if (!raw) return null;
        const h = JSON.parse(raw) as Partial<UplinkHint>;
        if (typeof h.kbps !== 'number' || typeof h.at !== 'number' || !Number.isFinite(h.kbps) || !(h.kbps > 0)) return null;
        if (now - h.at > UPLINK_HINT_TTL_MS || now < h.at - 60_000) return null;
        return h.kbps;
    } catch { return null; }
}

/**
 * Fold one reading of the transport's available outgoing bitrate (kbps) into the stored hint: the larger of the
 * reading and the faded old value. Returns the JSON to store (null = nothing to store).
 */
export function nextUplinkHint(prev: number | null, sampleKbps: number, now: number): string | null {
    if (!Number.isFinite(sampleKbps) || sampleKbps <= 0) return null;
    const kept = prev === null ? 0 : prev * UPLINK_HINT_FADE;
    return JSON.stringify({ kbps: Math.round(Math.max(sampleKbps, kept)), at: now } satisfies UplinkHint);
}

let lastHintWriteAt = 0;
/** Record one `share_net` reading (kbps) into the stored hint, at most every 30 s. */
export function recordUplinkSample(read: (k: string) => string | null, write: (k: string, v: string) => void, sampleKbps: number, now: number): void {
    if (now - lastHintWriteAt < 30_000) return;
    try {
        const json = nextUplinkHint(readUplinkHintKbps(read, now), sampleKbps, now);
        if (json) { write(UPLINK_HINT_KEY, json); lastHintWriteAt = now; }
    } catch { /* a hint is never worth an error */ }
}
/** Test-only. */
export function __resetUplinkHintThrottleForTests(): void { lastHintWriteAt = 0; }

/**
 * The start bitrate (kbps) for a share whose encoding ceiling is
 * `maxBitrateBps`, given what the connection already estimates
 * (`currentBps`, null = unknown) and, optionally, what it measured recently
 * (`hintKbps`). Null = leave the SDP alone.
 */
export function shareStartKbps(maxBitrateBps: number, currentBps: number | null | undefined, hintKbps?: number | null): number | null {
    if (!Number.isFinite(maxBitrateBps) || maxBitrateBps <= 0) return null;
    let target = Math.min(SHARE_START_CAP_KBPS, Math.round((maxBitrateBps * SHARE_START_FRACTION) / 1000));
    if (typeof hintKbps === 'number' && Number.isFinite(hintKbps) && hintKbps > 0) {
        const hinted = Math.min(Math.round((maxBitrateBps * SHARE_START_HINT_MAX_FRACTION) / 1000), Math.round(hintKbps * SHARE_START_HINT_FRACTION));
        target = Math.max(target, hinted);
    }
    if (target <= 0) return null;
    if (typeof currentBps === 'number' && Number.isFinite(currentBps) && currentBps / 1000 >= target) return null;
    return target;
}

export type StartBitrateMungeResult = 'applied' | 'present' | 'vp9' | 'no-section';

/**
 * Add `x-google-start-bitrate=<kbps>` to every primary video codec (not
 * rtx/red/ulpfec) of the m-section whose a=mid is `mid`. A codec with no
 * a=fmtp line (VP8) gets one, placed right after its a=rtpmap. Every other
 * line is passed through byte for byte; the line ending is preserved.
 *
 * 'present' (sdp unchanged): the section already carries a start bitrate.
 * 'vp9' (sdp unchanged): the section sends VP9, which LiveKit's own offer
 *   munge already starts at 0.7 × maxBitrate — left exactly as it was.
 * 'no-section' (sdp unchanged): no video m-section with that mid.
 */
export function withVideoStartBitrate(sdp: string, mid: string, kbps: number | null, minKbps?: number | null): { sdp: string; result: StartBitrateMungeResult } {
    const attrs = [...(kbps !== null ? [`${START_ATTR}=${kbps}`] : []), ...(typeof minKbps === 'number' && minKbps > 0 ? [`${MIN_ATTR}=${minKbps}`] : [])].join(';');
    if (!attrs) return { sdp, result: 'present' };
    const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
    const lines = sdp.split(eol);
    // Section boundaries: [start, end) for each m= line.
    const starts: number[] = [];
    lines.forEach((l, i) => { if (l.startsWith('m=')) starts.push(i); });
    for (let s = 0; s < starts.length; s++) {
        const a = starts[s];
        const b = s + 1 < starts.length ? starts[s + 1] : lines.length;
        if (!lines[a].startsWith('m=video')) continue;
        const sec = lines.slice(a, b);
        if (!sec.some(l => l === `a=mid:${mid}`)) continue;

        const pts: string[] = [];
        const codecOf = new Map<string, string>();
        for (const l of sec) {
            const m = /^a=rtpmap:(\d+) ([^/]+)\//.exec(l);
            if (m && VIDEO_CODECS.test(m[2])) { pts.push(m[1]); codecOf.set(m[1], m[2].toUpperCase()); }
        }
        if (pts.length === 0) return { sdp, result: 'no-section' };
        // The send codec is the first video codec in the m= line's format list.
        const sendPt = sec[0].split(' ').slice(3).find(pt => codecOf.has(pt));
        if (sendPt && codecOf.get(sendPt) === 'VP9') return { sdp, result: 'vp9' };
        if (sec.some(l => /^a=fmtp:\d+ /.test(l) && pts.includes(l.slice(7, l.indexOf(' '))) && (l.includes(START_ATTR) || l.includes(MIN_ATTR)))) {
            return { sdp, result: 'present' };
        }
        const hasFmtp = new Set(sec.filter(l => /^a=fmtp:\d+ /.test(l)).map(l => l.slice(7, l.indexOf(' '))));
        const out: string[] = [];
        for (const l of sec) {
            const f = /^a=fmtp:(\d+) (.*)$/.exec(l);
            if (f && pts.includes(f[1])) {
                out.push(`${l}${f[2].length > 0 ? ';' : ''}${attrs}`);
                continue;
            }
            out.push(l);
            const r = /^a=rtpmap:(\d+) /.exec(l);
            if (r && pts.includes(r[1]) && !hasFmtp.has(r[1])) out.push(`a=fmtp:${r[1]} ${attrs}`);
        }
        return { sdp: [...lines.slice(0, a), ...out, ...lines.slice(b)].join(eol), result: 'applied' };
    }
    return { sdp, result: 'no-section' };
}

/** The connection's current send estimate (bps) from a getStats() report, or null. */
export function availableOutgoingBps(report: Iterable<unknown> | { forEach(cb: (v: unknown) => void): void }): number | null {
    const all: Array<Record<string, unknown>> = [];
    if (typeof (report as { forEach?: unknown }).forEach === 'function') {
        (report as { forEach(cb: (v: unknown) => void): void }).forEach(v => all.push(v as Record<string, unknown>));
    } else {
        for (const v of report as Iterable<unknown>) all.push(v as Record<string, unknown>);
    }
    const selected = new Set(all.filter(s => s.type === 'transport' && typeof s.selectedCandidatePairId === 'string')
        .map(s => s.selectedCandidatePairId as string));
    const pairs = all.filter(s => s.type === 'candidate-pair' && typeof s.availableOutgoingBitrate === 'number');
    const pick = pairs.find(p => selected.has(p.id as string)) ?? pairs.find(p => p.nominated === true);
    return pick ? (pick.availableOutgoingBitrate as number) : null;
}

/**
 * What became of the start bitrate, for problem reports: a share that began at 300 kbps on a good link (seen in a report) could not be told
 * from one whose estimate fell right after the start. `result`: applied | enough (the connection already carried it) | present | vp9 |
 * no-section | no-mid | late (the answer came after ARM_TTL_MS) | error. Rates in kbit/s only.
 */
function report(result: string, was: number | null, start: number | null, floor: number | null): void {
    logCallEvent('share_start_rate', {
        result, ...(was !== null ? { was_kbps: Math.round(was / 1000) } : {}), ...(start !== null ? { start_kbps: start } : {}), ...(floor !== null ? { floor_kbps: floor } : {}),
    });
}

/** The slice of LiveKit's publisher PCTransport this needs. */
export interface PublisherTransportLike {
    setRemoteDescription(sd: RTCSessionDescriptionInit, offerId: number): Promise<boolean>;
    getTransceivers(): RTCRtpTransceiver[];
    getStats?(): Promise<RTCStatsReport>;
    /** LiveKit's debounced "send a fresh offer". */
    negotiate?(): unknown;
}

/** The slice of LiveKit's LocalParticipant this needs. */
export interface StartBitrateParticipant {
    engine?: { pcManager?: { publisher?: PublisherTransportLike } };
    on(event: 'localSenderCreated', cb: (sender: RTCRtpSender, track: { source?: string }) => void): unknown;
    off(event: 'localSenderCreated', cb: (sender: RTCRtpSender, track: { source?: string }) => void): unknown;
}

interface Armed { sender: RTCRtpSender; maxBitrateBps: number; estimate: Promise<number | null>; until: number; hintKbps?: number | null; rearm?: boolean }

/**
 * Has anything but this share's sender been sending video? A send estimate is only a measurement when something is: on a connection
 * carrying just the mic it reads whatever it was initialised or probed to (reports 242b9b25: 1 000 000 kbps, 0522f8ae: 58 556 kbps),
 * and believing it ("enough") left the share at the low real estimate and the viewers frozen for ~30 s.
 */
function otherVideoSending(t: PublisherTransportLike, sender: RTCRtpSender): boolean {
    return t.getTransceivers().some(tr => tr.sender !== sender && tr.sender?.track?.kind === 'video');
}
const armedByTransport = new WeakMap<PublisherTransportLike, Armed>();
const wrapped = new WeakSet<PublisherTransportLike>();
/** An armed share whose answer never comes (publish failed) stops mattering after this. */
const ARM_TTL_MS = 15_000;
/** Longest an answer waits for the current-estimate read. */
const ESTIMATE_WAIT_MS = 100;

function wrapTransport(t: PublisherTransportLike, log: (m: string) => void, now: () => number, hint: () => number | null): void {
    if (wrapped.has(t)) return;
    wrapped.add(t);
    const original = t.setRemoteDescription.bind(t);
    t.setRemoteDescription = async (sd: RTCSessionDescriptionInit, offerId: number) => {
        const arm = armedByTransport.get(t);
        if (arm && now() > arm.until) { armedByTransport.delete(t); report('late', null, null, null); }
        else if (arm && sd?.type === 'answer' && typeof sd.sdp === 'string') {
            try {
                const mid = t.getTransceivers().find(tr => tr.sender === arm.sender)?.mid;
                if (mid == null) report('no-mid', null, null, null);
                else {
                    // Started when the sender was created, so normally long
                    // settled; never hold a negotiation for it (unknown → null).
                    const read = await Promise.race([
                        arm.estimate,
                        new Promise<null>(res => setTimeout(() => res(null), ESTIMATE_WAIT_MS)),
                    ]);
                    // A mid-share re-arm reads the share's own estimate, which is real.
                    const current = arm.rearm || otherVideoSending(t, arm.sender) ? read : null;
                    // A mid-share re-arm carries what the link recently carried; the stored reading may be older or lower.
                    const hintKbps = Math.max(hint() ?? 0, arm.hintKbps ?? 0) || null;
                    const kbps = shareStartKbps(arm.maxBitrateBps, current, hintKbps);
                    const minKbps = shareMinKbps(arm.maxBitrateBps, hintKbps);
                    if (kbps === null && minKbps === null) {
                        armedByTransport.delete(t);
                        report('enough', read, null, null);
                        log(`[ScreenShare] start bitrate: connection already at ${Math.round((current ?? 0) / 1000)} kbps — unchanged`);
                    } else {
                        const r = withVideoStartBitrate(sd.sdp, mid, kbps, minKbps);
                        if (r.result !== 'no-section') armedByTransport.delete(t);
                        report(r.result, read, kbps, minKbps);
                        if (r.result === 'applied') {
                            sd = { type: sd.type, sdp: r.sdp };
                            log(`[ScreenShare] start bitrate ${kbps ?? 'unchanged'} kbps${minKbps !== null ? `, floor ${minKbps} kbps` : ''} (estimate was ${read === null ? '?' : Math.round(read / 1000)} kbps)`);
                        }
                    }
                }
            } catch (err) {
                // Never let a bitrate hint break the negotiation.
                armedByTransport.delete(t);
                report('error', null, null, null);
                console.warn('[ScreenShare] start bitrate munge skipped:', err);
            }
        }
        return original(sd, offerId);
    };
}

/**
 * Arm the start bitrate for every screen-share sender LiveKit creates (first
 * publish, our republishes, LiveKit's reconnect republish) while
 * `maxBitrateBps()` returns a number. Returns the unsubscribe.
 */
export function installShareStartBitrate(
    participant: StartBitrateParticipant,
    maxBitrateBps: () => number | null,
    log: (msg: string) => void = m => console.info(m),
    now: () => number = () => Date.now(),
    hint: () => number | null = () => null,
): () => void {
    const onSender = (sender: RTCRtpSender, track: { source?: string }) => {
        if (track?.source !== 'screen_share') return;
        const max = maxBitrateBps();
        const t = participant.engine?.pcManager?.publisher;
        if (max === null || !t || typeof t.setRemoteDescription !== 'function') return;
        wrapTransport(t, log, now, hint);
        const estimate = (t.getStats ? t.getStats().then(availableOutgoingBps) : Promise.resolve(null)).catch(() => null);
        armedByTransport.set(t, { sender, maxBitrateBps: max, estimate, until: now() + ARM_TTL_MS });
    };
    participant.on('localSenderCreated', onSender);
    return () => { participant.off('localSenderCreated', onSender); };
}

/**
 * Re-apply the start bitrate and the floor to a share that is already running, because its send estimate collapsed
 * while the link did not (shareCollapseWatch.ts; owner report 5bb01fe7). Arms the same answer munge as a new share and
 * asks LiveKit for a fresh offer; the next answer carries `x-google-start-bitrate` (which resets the estimate to that
 * value) and `x-google-min-bitrate`. `recentKbps` is what the link carried in the last minutes: it is used as the
 * hint when larger than the stored one. Returns false when nothing was armed (not installed on this transport, no
 * ceiling, or no way to renegotiate).
 */
export function rearmShareFloor(
    participant: StartBitrateParticipant,
    sender: RTCRtpSender,
    maxBitrateBps: number,
    recentKbps: number,
    now: () => number = () => Date.now(),
): boolean {
    const t = participant.engine?.pcManager?.publisher;
    if (!t || !wrapped.has(t) || typeof t.negotiate !== 'function' || !(maxBitrateBps > 0)) return false;
    const estimate = (t.getStats ? t.getStats().then(availableOutgoingBps) : Promise.resolve(null)).catch(() => null);
    armedByTransport.set(t, { sender, maxBitrateBps, estimate, until: now() + ARM_TTL_MS, hintKbps: recentKbps > 0 ? recentKbps : null, rearm: true });
    try { void t.negotiate(); } catch { armedByTransport.delete(t); return false; }
    return true;
}
