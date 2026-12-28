/**
 * CPU and memory limits for app frames (contract §4.4; security-review M12).
 *
 *   visible: heavy CPU (> 90% of one core for 20 s) or > 1.5 GB only WARNS the member, once. Nothing closes.
 *   memory:  > 4 GB per frame process → stop (a runaway must not take the PC or Cipherline with it).
 *   hidden:  > 10% of one core for 60 s → stop; unloaded after 60 s hidden (session state survives in the log).
 *   frames:  at most 4 per member.
 *
 * Pure state machine; the Electron sampler (`frame-guards.ts`) feeds it
 * `app.getAppMetrics()` readings every few seconds.
 */
export const MAX_FRAMES = 4;
export const MEMORY_WARN_BYTES = 1536 * 1024 * 1024;
export const MEMORY_LIMIT_BYTES = 4 * 1024 * 1024 * 1024;
export const CPU_VISIBLE_PCT = 90;
export const CPU_VISIBLE_MS = 20_000;
export const CPU_HIDDEN_PCT = 10;
export const CPU_HIDDEN_MS = 60_000;
export const HIDDEN_UNLOAD_MS = 60_000;

/** `busy` closes nothing: the member is told and chooses. */
export type StopReason = 'memory' | 'cpu' | 'hidden_unload' | 'busy';
export interface FrameSample { cpuPct: number; memBytes: number; visible: boolean }

interface Track { overSince: number | null; overVisible: boolean; hiddenSince: number | null; warned: boolean }

export class FrameMonitor {
    private readonly tracks = new Map<string, Track>();

    add(id: string): void { this.tracks.set(id, { overSince: null, overVisible: true, hiddenSince: null, warned: false }); }
    remove(id: string): void { this.tracks.delete(id); }
    has(id: string): boolean { return this.tracks.has(id); }
    size(): number { return this.tracks.size; }

    /** Returns why the frame must be stopped (or `busy`: warn only), or null. */
    sample(id: string, s: FrameSample, now: number): StopReason | null {
        const t = this.tracks.get(id);
        if (!t) return null;
        if (s.memBytes > MEMORY_LIMIT_BYTES) return 'memory';
        // hidden bookkeeping
        if (s.visible) t.hiddenSince = null;
        else if (t.hiddenSince === null) t.hiddenSince = now;
        if (t.hiddenSince !== null && now - t.hiddenSince >= HIDDEN_UNLOAD_MS) return 'hidden_unload';
        // cpu: the window restarts whenever visibility flips or the load drops under the limit
        const limit = s.visible ? CPU_VISIBLE_PCT : CPU_HIDDEN_PCT;
        const span = s.visible ? CPU_VISIBLE_MS : CPU_HIDDEN_MS;
        if (s.cpuPct > limit) {
            if (t.overSince === null || t.overVisible !== s.visible) { t.overSince = now; t.overVisible = s.visible; }
            if (now - t.overSince >= span) {
                if (!s.visible) return 'cpu';
                return this.warnOnce(t);
            }
        } else t.overSince = null;
        return s.memBytes > MEMORY_WARN_BYTES ? this.warnOnce(t) : null;
    }

    private warnOnce(t: Track): 'busy' | null {
        if (t.warned) return null;
        t.warned = true;
        return 'busy';
    }
}
