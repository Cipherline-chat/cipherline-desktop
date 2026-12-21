/**
 * Notices a send-estimate COLLAPSE in the middle of a share, on a link that is not actually slow.
 *
 * Owner report 5bb01fe7 (Next 0.2.5-114, 2026-12-18): the estimate fell from 57 to 8.6 Mbps and stayed at 5-10 Mbps for
 * the next 105 s while ping stayed 20 ms with 0 % loss and the same link had carried 55 Mbps a minute earlier. The
 * share was held to 2.5-5 Mbps (blocky). The floor set at negotiation (shareStartBitrate.ts) only covers a share that
 * started with a remembered reading; this watch is the in-share answer: it says "re-arm now" and the caller
 * re-applies the start bitrate and floor through a renegotiation (rearmShareFloor).
 *
 * It never fires for a link that is genuinely slow (loss, or no earlier reading anywhere near the share's ceiling).
 */

export interface CollapseSample {
    /** Available outgoing bitrate (kbps) from the transport; undefined = not measured. */
    availKbps?: number;
    /** Percent, undefined = not measured. */
    lossPct?: number;
}

export interface CollapseDecision {
    /** The best estimate seen in the window (kbps): what the link recently carried. */
    peakKbps: number;
    availKbps: number;
}

/** How far back the "recently carried" peak looks. */
export const COLLAPSE_PEAK_WINDOW_MS = 180_000;
/** The estimate must be below this fraction of the share's ceiling... */
export const COLLAPSE_CEILING_FRACTION = 0.5;
/** ...and below this fraction of the recent peak... */
export const COLLAPSE_PEAK_FRACTION = 0.3;
/** ...and the peak itself must have shown at least this fraction of the ceiling (the link could carry the share). */
export const COLLAPSE_PEAK_MIN_CEILING_FRACTION = 0.6;
/** ...for this long without a break, with loss at or under COLLAPSE_MAX_LOSS_PCT. */
export const COLLAPSE_HOLD_MS = 8_000;
export const COLLAPSE_MAX_LOSS_PCT = 1;
/** After a re-arm, wait this long before judging again, and never more than this many times per share. */
export const COLLAPSE_COOLDOWN_MS = 40_000;
export const COLLAPSE_MAX_REARMS = 3;

export class ShareCollapseWatch {
    private peaks: Array<{ at: number; kbps: number }> = [];
    private since: number | null = null;
    private lastFireAt = -Infinity;
    private fired = 0;

    /** `ceilingKbps`: the share's top-layer maxBitrate in kbps. */
    private ceilingKbps: number;
    constructor(ceilingKbps: number) { this.ceilingKbps = ceilingKbps; }

    /** The ceiling moved (the governor lowered it): judge against the new one. */
    setCeiling(kbps: number): void { if (Number.isFinite(kbps) && kbps > 0) this.ceilingKbps = kbps; }

    /** One reading (about once a second). Returns a decision only when the share should be re-armed. */
    observe(s: CollapseSample, now: number): CollapseDecision | null {
        const avail = s.availKbps;
        if (typeof avail !== 'number' || !Number.isFinite(avail) || avail <= 0) { this.since = null; return null; }
        // Only a reading taken while the estimate was healthy counts as "what the link carried".
        this.peaks.push({ at: now, kbps: avail });
        const from = now - COLLAPSE_PEAK_WINDOW_MS;
        while (this.peaks.length > 0 && this.peaks[0].at < from) this.peaks.shift();
        let peak = 0;
        for (const p of this.peaks) if (p.kbps > peak) peak = p.kbps;

        const loss = s.lossPct;
        const clean = typeof loss !== 'number' || !Number.isFinite(loss) || loss <= COLLAPSE_MAX_LOSS_PCT;
        const collapsed = clean
            && avail < this.ceilingKbps * COLLAPSE_CEILING_FRACTION
            && avail < peak * COLLAPSE_PEAK_FRACTION
            && peak >= this.ceilingKbps * COLLAPSE_PEAK_MIN_CEILING_FRACTION;
        if (!collapsed) { this.since = null; return null; }
        if (this.since === null) this.since = now;
        if (now - this.since < COLLAPSE_HOLD_MS) return null;
        if (now - this.lastFireAt < COLLAPSE_COOLDOWN_MS || this.fired >= COLLAPSE_MAX_REARMS) return null;
        this.lastFireAt = now;
        this.fired++;
        this.since = null;
        // The low readings stay in the window, but the peak is what the link carried: keep it for the next judgement.
        return { peakKbps: Math.round(peak), availKbps: Math.round(avail) };
    }
}
