/**
 * Keep a screen share from sawing up and down: hold its bitrate just under what the uplink was last seen to carry.
 *
 * ── Why
 *
 * Owner report 1b0003d5 (Next 0.2.5-91, 2026-12-12, 2560x1440 @ 90 fps, camera on too) and the viewers' words:
 * "it gets better, then worse, then better, then worse". The sender's own numbers show the cycle: WebRTC's estimate
 * (GCC) climbs towards the 24.6 Mbps ceiling, the share follows it to 13-14 Mbps, the uplink queue fills (RTT 20 ms
 * -> 97-114 ms, 1.3-1.6 % loss), GCC cuts the estimate to ~8 Mbps (sent fps 3 for one sample), and the climb starts
 * again. The link carried ~10-12 Mbps cleanly the whole time; the picture was fine at 9-10 Mbps and blocky at 6.
 * GCC cannot know a stable ceiling, only probe past it. So this watches the same once-a-second sender report the
 * rest of the share instrumentation reads and keeps a CEILING under the encoder's own ceiling:
 *
 *   - two congested seconds in a row (loss >= 1 % while the share is sending real traffic, or RTT well above its
 *     recent minimum) -> the ceiling drops to 85 % of what was being sent, and stays put for HOLD_MS;
 *   - after that, and only while the encoder actually uses the current ceiling, it creeps up 8 % every STEP_MS, so a
 *     link that got better is found again, in small steps that cost a slight queue, not a collapse;
 *   - never below FLOOR (a quarter of the configured ceiling, at least 3 Mbps), never above the configured ceiling.
 *
 * While the link is clean the governor never touches the sender (ceiling == configured ceiling): a good connection
 * behaves exactly as before. It changes only maxBitrate of the TOP layer through RTCRtpSender.setParameters (a sender
 * parameter: no re-open, no republish, no keyframe), never resolution or frame rate.
 *
 * ── 2026-12-17 recovery tuning (report 9bc6fea8, Next 0.2.5-111, Cyberpunk 1440p)
 *
 * One RTT spike (154 ms, 3.5 Mbps sent while the game loaded) cut the ceiling to 5.75 Mbps; the 8 %/15 s creep then took
 * ~135 s to reach 9.1 Mbps while the link reported 12-16 Mbps free, so the picture ran at QP 33-45 (blocky). Now:
 *   - the new ceiling is 85 % of the best CLEAN recent rate, not of a (possibly depressed) last-3-seconds average;
 *   - an RTT-only event (no loss) needs RTT_ONLY_TICKS seconds in a row, and only counts while the share is really
 *     loading the link (sent >= RTT_MIN_USE of the ceiling): a share that sends little cannot be the queue;
 *   - an RTT-only event holds only RTT_ONLY_HOLD_MS and then jumps to JUMP_FRACTION of the transport's estimate
 *     instead of creeping; a loss event keeps the long hold and the small steps (the estimate overshoots there);
 *   - the creep is RAISE_FACTOR every STEP_MS (was 8 % / 15 s);
 *   - the floor is 40 % of the configured ceiling;
 *   - when the ceiling is low, the lighter copy keeps at most LIGHT_FRACTION of the total (applyShareCeiling), so it
 *     does not take a third of a clamped share.
 *
 * Counters only; nothing identifying is read.
 */
import type { ShareNetSnapshot } from './shareNetStats';

/** Seconds of congestion in a row before the ceiling comes down. */
export const CONGESTED_TICKS = 2;
/** ...counted in this many of the latest seconds, not only back to back: a sawtooth shows one lossy second per cycle (harness 2026-12-13, 8 Mbit uplink: loss 3-5 % for one tick every ~6 s, never two in a row, and the governor never fired while the picture froze every cycle). */
export const CONGESTED_WINDOW = 8;
/** Seconds in a row for a congestion call that rests on RTT alone (no loss seen in the streak). */
export const RTT_ONLY_TICKS = 4;
/** An RTT-only call needs the share to be sending at least this fraction of the current ceiling. */
export const RTT_MIN_USE = 0.4;
/** Loss (percent) that counts as congestion, if the share is sending at least MIN_ACTIVE_KBPS. */
export const LOSS_PCT = 1;
export const MIN_ACTIVE_KBPS = 2_000;
/** RTT counts as congestion above recentMin * RTT_FACTOR + RTT_SLACK_MS (and above RTT_FLOOR_MS). */
export const RTT_FACTOR = 2;
export const RTT_SLACK_MS = 30;
export const RTT_FLOOR_MS = 60;
/** How much of the sent rate the new ceiling keeps. */
export const BACKOFF = 0.85;
/** No raising for this long after a congestion event. */
export const HOLD_MS = 30_000;
/** The shorter hold after an RTT-only event. */
export const RTT_ONLY_HOLD_MS = 10_000;
/** After an RTT-only event the raise jumps to this fraction of the transport's estimate. */
export const JUMP_FRACTION = 0.8;
/** The best clean rate is remembered over this window. */
const CLEAN_WINDOW_MS = 90_000;
/** The lighter copy keeps at most this fraction of the total ceiling. */
export const LIGHT_FRACTION = 0.2;
/** Raise by RAISE_FACTOR at most this often. */
export const STEP_MS = 8_000;
export const RAISE_FACTOR = 1.15;
/** The encoder must be using at least this much of the ceiling for a raise to mean anything. */
export const USING_FRACTION = 0.7;
/** The RTT minimum is taken over this window. */
const RTT_WINDOW_MS = 60_000;
export const FLOOR_KBPS = 3_000;
export const FLOOR_FRACTION = 0.4;
/** A change smaller than this (fraction) is not worth a setParameters. */
const MIN_CHANGE = 0.05;

export interface CeilingDecision {
    /** New ceiling for the top layer's share of the sender, kbit/s. */
    kbps: number;
    reason: 'congested' | 'raise' | 'restore';
    /** The numbers behind it (for the call event). */
    sentKbps: number;
    rttMs?: number;
    lossPct?: number;
}

export class ShareCeilingGovernor {
    private prev: ShareNetSnapshot | null = null;
    private ceiling: number;
    private applied: number;
    private congested = 0;
    private recent: boolean[] = [];
    private lastCongestionAt = -Infinity;
    private lastRaiseAt = -Infinity;
    private sent: number[] = [];
    private clean: { at: number; kbps: number }[] = [];
    private lastWasRttOnly = false;
    private rtts: { at: number; rtt: number }[] = [];
    private readonly floor: number;
    private readonly capKbps: number;

    /** `capKbps`: the configured ceiling of the top layer's share (what the sender was published with). */
    constructor(capKbps: number) {
        this.capKbps = capKbps;
        this.ceiling = capKbps;
        this.applied = capKbps;
        this.floor = Math.min(capKbps, Math.max(FLOOR_KBPS, Math.round(capKbps * FLOOR_FRACTION)));
    }

    currentCeilingKbps(): number { return this.ceiling; }

    /** Forget the previous snapshot (a republish / swap restarts the counters). */
    rebaseline(): void { this.prev = null; this.congested = 0; this.recent = []; this.sent = []; }

    /** One once-a-second snapshot. Returns a decision when the sender's ceiling should change. */
    observe(cur: ShareNetSnapshot, nowMs: number): CeilingDecision | null {
        const prev = this.prev;
        this.prev = cur;
        if (!prev) return null;
        const dt = (cur.at - prev.at) / 1000;
        if (!(dt >= 0.5) || cur.layerSet !== prev.layerSet || cur.bytesSent < prev.bytesSent) { this.congested = 0; this.recent = []; return null; }
        const sentKbps = ((cur.bytesSent - prev.bytesSent) * 8) / dt / 1000;
        this.sent.push(sentKbps);
        if (this.sent.length > 5) this.sent.shift();

        const rtt = cur.rttMs;
        if (typeof rtt === 'number' && rtt > 0) {
            this.rtts.push({ at: nowMs, rtt });
            while (this.rtts.length && nowMs - this.rtts[0].at > RTT_WINDOW_MS) this.rtts.shift();
        }
        const minRtt = this.rtts.length >= 5 ? Math.min(...this.rtts.map(r => r.rtt)) : undefined;
        const lossBad = (cur.lossPct ?? 0) >= LOSS_PCT && sentKbps >= MIN_ACTIVE_KBPS;
        const rttBad = minRtt !== undefined && typeof rtt === 'number' && rtt >= RTT_FLOOR_MS && rtt >= minRtt * RTT_FACTOR + RTT_SLACK_MS
            && sentKbps >= MIN_ACTIVE_KBPS && sentKbps >= this.ceiling * RTT_MIN_USE;
        // Loss: two lossy seconds within CONGESTED_WINDOW (a sawtooth never has two in a row).
        // RTT alone: RTT_ONLY_TICKS seconds in a row.
        this.recent.push(lossBad); if (this.recent.length > CONGESTED_WINDOW) this.recent.shift();
        const lossHits = lossBad ? this.recent.filter(Boolean).length : 0;
        this.congested = rttBad ? this.congested + 1 : 0;
        if (!lossBad && !rttBad && this.sent.length >= 5) {
            this.clean.push({ at: nowMs, kbps: this.sent.reduce((a, b) => a + b, 0) / this.sent.length });
            while (this.clean.length && nowMs - this.clean[0].at > CLEAN_WINDOW_MS) this.clean.shift();
        }

        if (lossHits >= CONGESTED_TICKS || this.congested >= RTT_ONLY_TICKS) {
            const rttOnly = lossHits < CONGESTED_TICKS;
            this.congested = 0; this.recent = [];
            this.lastCongestionAt = nowMs;
            this.lastWasRttOnly = rttOnly;
            const recent = this.sent.slice(-3);
            const ref = Math.max(recent.reduce((a, b) => a + b, 0) / recent.length, ...this.clean.map(c => c.kbps));
            const target = Math.max(this.floor, Math.min(this.ceiling, Math.round(ref * BACKOFF)));
            if (target < this.ceiling) {
                this.ceiling = target;
                return this.emit('congested', sentKbps, cur);
            }
            return null;
        }

        const hold = this.lastWasRttOnly ? RTT_ONLY_HOLD_MS : HOLD_MS;
        if (this.ceiling < this.capKbps && nowMs - this.lastCongestionAt >= hold && nowMs - this.lastRaiseAt >= STEP_MS
            && sentKbps >= this.ceiling * USING_FRACTION) {
            this.lastRaiseAt = nowMs;
            const step = Math.round(this.ceiling * RAISE_FACTOR);
            const jump = this.lastWasRttOnly && typeof cur.availBps === 'number' ? Math.round((cur.availBps / 1000) * JUMP_FRACTION) : 0;
            this.ceiling = Math.min(this.capKbps, Math.max(step, jump));
            return this.emit(this.ceiling >= this.capKbps ? 'restore' : 'raise', sentKbps, cur);
        }
        return null;
    }

    private emit(reason: CeilingDecision['reason'], sentKbps: number, cur: ShareNetSnapshot): CeilingDecision | null {
        const changed = Math.abs(this.ceiling - this.applied) / this.applied >= MIN_CHANGE || this.ceiling >= this.capKbps;
        if (!changed) return null;
        this.applied = this.ceiling;
        return { kbps: this.ceiling, reason, sentKbps: Math.round(sentKbps), ...(cur.rttMs !== undefined ? { rttMs: cur.rttMs } : {}), ...(cur.lossPct !== undefined ? { lossPct: cur.lossPct } : {}) };
    }
}

interface EncodingLike { active?: boolean; maxBitrate?: number; scaleResolutionDownBy?: number; rid?: string }
interface SenderLike { getParameters(): { encodings?: EncodingLike[] }; setParameters(p: never): Promise<void> }

/** The maxBitrate each lighter copy was published with (bit/s), by rid / index, so a raise can give it back. */
const lightOriginals = new WeakMap<object, Map<string, number>>();

/**
 * Put `totalKbps` (the share's total ceiling) on the sender: the TOP layer (smallest scaleResolutionDownBy, else the
 * first active) gets the total minus what the lighter copies keep. The lighter copies keep their published
 * maxBitrate, but at most LIGHT_FRACTION of the total (scaled down together), and get it back as the total rises.
 * Returns whether anything changed.
 */
export async function applyShareCeiling(sender: SenderLike, totalKbps: number): Promise<boolean> {
    try {
        const params = sender.getParameters();
        const encs = (params.encodings ?? []).filter(e => e && e.active !== false);
        if (encs.length === 0) return false;
        const top = encs.reduce((a, b) => ((b.scaleResolutionDownBy ?? 1) < (a.scaleResolutionDownBy ?? 1) ? b : a));
        const lights = encs.filter(e => e !== top);
        let orig = lightOriginals.get(sender);
        if (!orig) { orig = new Map(); lightOriginals.set(sender, orig); }
        const key = (e: EncodingLike, i: number) => e.rid ?? `#${i}`;
        lights.forEach((e, i) => { if (!orig!.has(key(e, i))) orig!.set(key(e, i), e.maxBitrate ?? 0); });
        const othersOrig = lights.reduce((n, e, i) => n + (orig!.get(key(e, i)) ?? 0), 0);
        const budget = Math.min(othersOrig, Math.round(totalKbps * 1000 * LIGHT_FRACTION));
        const scale = othersOrig > 0 ? budget / othersOrig : 1;
        let changed = false;
        lights.forEach((e, i) => {
            const want = Math.round((orig!.get(key(e, i)) ?? 0) * scale);
            if (want > 0 && e.maxBitrate !== want) { e.maxBitrate = want; changed = true; }
        });
        const topBps = Math.max(1_000_000, Math.round(totalKbps * 1000) - budget);
        if (top.maxBitrate !== topBps) { top.maxBitrate = topBps; changed = true; }
        if (!changed) return false;
        await sender.setParameters(params as never);
        return true;
    } catch { return false; }
}
