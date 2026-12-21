/**
 * "Adapt, don't degrade" (owner 2026-12-15): "If it's not getting 90 FPS, you lower the bit rate. If it's not getting up to 90 FPS on the
 * network connection, then you lower the bit rate."
 *
 * The native share's frame rate as the viewers get it is the number of access units the stand-in actually CARRIED each second. When that
 * falls clearly below what the source offers (min of the asked fps and the capture's own rate: a game drawing 70 fps is not a shortfall),
 * the share's bitrate ceiling steps down (x0.8 every 4 s of shortfall, never under FLOOR_BPS) so every unit is smaller and cheaper to carry
 * (encoder, page copy, pacer, uplink); after 10 s held it steps back up (x1.15) until it is the share's own ceiling again. Network
 * congestion (loss, RTT) is handled where it was (BitrateController); this is the frame-rate half. Pure and clock-free for the test.
 */
export const ADAPT = {
    /** Carried below this share of what the source offers = a shortfall window. */
    holdRatio: 0.85,
    /** Consecutive shortfall windows before a step down; healthy windows before a step up. */
    downAfter: 2, upAfter: 5,
    downFactor: 0.8, upFactor: 1.15,
    /** Never below this (1440p at 3 Mbps is soft but moving; under it a lower frame rate is the better trade, which backpressure gives). */
    floorBps: 3_000_000,
} as const;

export interface AdaptWindow {
    /** Access units the stand-in carried per second in this window. */
    carriedFps: number;
    /** The fps the share asked for. */
    targetFps: number;
    /** Pictures the capture delivered per second (null = the host did not say: then the target alone counts). */
    captureFps: number | null;
    /** The bitrate the encoder is being given now (bps). */
    currentBps: number;
}

export interface AdaptStep { capBps: number | null; changed: boolean; dir: 'down' | 'up' | null; offered: number }

export class FpsHoldGovernor {
    private cap: number | null = null;
    private bad = 0; private good = 0;
    constructor(private readonly ceilingBps: number) {}
    capBps(): number | null { return this.cap; }
    window(w: AdaptWindow): AdaptStep {
        const offered = Math.max(1, Math.min(w.targetFps, w.captureFps !== null && w.captureFps > 0 ? w.captureFps : w.targetFps));
        const short = w.carriedFps < offered * ADAPT.holdRatio;
        if (short) { this.bad++; this.good = 0; } else { this.good++; this.bad = 0; }
        if (short && this.bad >= ADAPT.downAfter) {
            this.bad = 0;
            const from = this.cap ?? Math.min(this.ceilingBps, w.currentBps > 0 ? w.currentBps : this.ceilingBps);
            const next = Math.max(ADAPT.floorBps, Math.round(from * ADAPT.downFactor));
            if (next < from) { this.cap = next; return { capBps: this.cap, changed: true, dir: 'down', offered }; }
        } else if (!short && this.cap !== null && this.good >= ADAPT.upAfter) {
            this.good = 0;
            const next = Math.round(this.cap * ADAPT.upFactor);
            this.cap = next >= this.ceilingBps ? null : next;
            return { capBps: this.cap, changed: true, dir: 'up', offered };
        }
        return { capBps: this.cap, changed: false, dir: null, offered };
    }
}
