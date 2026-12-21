/**
 * The host's encoder fallback ladder as the page sees it (apps/desktop-host/src/share_ladder.rs): NVENC -> AMD AMF / Intel Quick Sync through
 * Media Foundation -> any hardware MFT -> the normal Chromium share (hardware, then software). The host sends a `ladder` event at share start and
 * at every move, with the rung in use, every attempt and why it failed, and (when the sender should be told) a notice code. Nothing here decides
 * anything: it turns those events into the log fields, the share report and the message the sender reads, so a share is never silently dead.
 */
import { t } from '../i18n';

export interface LadderAttempt { rung: string; ok: boolean; why: string | null; detail: string; atMs: number }
export interface LadderReport {
    gpu: string; vendor: string; order: string[]; rung: string; restarts: number; attempts: LadderAttempt[]; faults: string[];
    tier?: { w: number; h: number; fps: number } | null;
}
export interface LadderEvent { report: LadderReport | null; notice: string | null }

const str = (v: unknown, n = 80): string => (typeof v === 'string' ? v.slice(0, n) : '');

/** A host `ladder` event, validated: anything malformed gives an empty report instead of throwing into the share. */
export function parseLadderEvent(raw: Record<string, unknown>): LadderEvent {
    const r = raw.report;
    let report: LadderReport | null = null;
    if (r && typeof r === 'object') {
        const o = r as Record<string, unknown>;
        const attempts = Array.isArray(o.attempts) ? o.attempts.slice(0, 24).map((a): LadderAttempt => {
            const x = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
            return { rung: str(x.rung, 24), ok: x.ok === true, why: typeof x.why === 'string' ? x.why.slice(0, 24) : null, detail: str(x.detail, 160), atMs: Number(x.atMs) || 0 };
        }) : [];
        const tier = o.tier && typeof o.tier === 'object' ? o.tier as Record<string, unknown> : null;
        report = {
            gpu: str(o.gpu, 120), vendor: str(o.vendor, 16), order: Array.isArray(o.order) ? o.order.slice(0, 8).map((x) => str(x, 24)) : [],
            rung: str(o.rung, 24), restarts: Number(o.restarts) || 0, attempts, faults: Array.isArray(o.faults) ? o.faults.slice(0, 8).map((x) => str(x, 60)) : [],
            tier: tier ? { w: Number(tier.w) || 0, h: Number(tier.h) || 0, fps: Number(tier.fps) || 0 } : null,
        };
    }
    return { report, notice: typeof raw.notice === 'string' && raw.notice ? raw.notice.slice(0, 32) : null };
}

/** What the sender reads when the share moved down a rung. Unknown codes fall back to the generic line. */
export function ladderNoticeText(code: string | null): string {
    switch (code) {
        case 'hardware_unavailable': return t("Hardware screen share isn't available on this PC, so Cipherline is using standard screen share.");
        case 'encoder_stopped': return t("Your graphics card's video encoder stopped responding, so Cipherline switched to a safer screen share mode.");
        case 'software_tier': return t('Screen share is running without a graphics encoder, so the picture is limited to keep your PC responsive.');
        default: return t('Hardware screen share stopped, so Cipherline switched to the normal screen share.');
    }
}

/** Flat fields for logCallEvent / the share report: which rung ran, how many attempts failed and the last failure. */
export function ladderLogFields(e: LadderEvent): Record<string, string | number | boolean> {
    const r = e.report;
    if (!r) return { notice: e.notice ?? '' };
    const failed = r.attempts.filter((a) => !a.ok);
    const last = failed[failed.length - 1];
    return {
        rung: r.rung, order: r.order.join('>'), gpu: r.gpu, vendor: r.vendor, restarts: r.restarts, failed: failed.length,
        last_fail: last ? `${last.rung}:${last.why ?? ''}` : '', notice: e.notice ?? '', injected: r.faults.length > 0,
    };
}
