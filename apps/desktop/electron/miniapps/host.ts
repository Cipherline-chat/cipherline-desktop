/**
 * Frame bookkeeping for the Electron host: which app frames are open, which bundle each
 * one holds (pinned in the cache so it is never evicted), the 4-frame cap, the resource
 * monitor, the kill switch, and the process-isolation check (M2).
 *
 * Electron specifics (reading process ids and metrics, telling the renderer) come in
 * through `HostEnv`, so this class runs under Vitest with fakes.
 */
import crypto from 'node:crypto';
import { AppCache } from './cache';
import { clappEntryUrl } from './clapp-handler';
import { clappHostOf } from './guards';
import { FrameMonitor, MAX_FRAMES, type StopReason } from './monitor';
import { MiniappHostError } from './errors';
import { hostForBundle, type MiniappRelease } from './release';

export type FrameStopReason = StopReason | 'left_page' | 'revoked' | 'isolation';

export interface HostEnv {
    /** OS process id of the app frame for `host` inside webContents `wcId`, if it has loaded. */
    frameProcessId(wcId: number, host: string): number | undefined;
    /** OS process id of the renderer's own (top) frame. */
    rendererProcessId(wcId: number): number | undefined;
    /** CPU % (of one core) and working-set bytes for a process. */
    processMetrics(pid: number): { cpuPct: number; memBytes: number } | undefined;
    /** Tell the renderer a frame was stopped (it removes the iframe and shows the message). */
    notifyStopped(wcId: number, frameId: string, reason: FrameStopReason): void;
    now(): number;
}

interface FrameEntry { frameId: string; wcId: number; host: string; bundleHash: string; releaseId: string; visible: boolean; openedAt: number }

export class MiniappsHost {
    private readonly frames = new Map<string, FrameEntry>();
    private readonly byHost = new Map<string, { rec: MiniappRelease; refs: number }>();
    private readonly monitor = new FrameMonitor();
    private readonly revoked = new Set<string>();

    constructor(readonly cache: AppCache, private readonly env: HostEnv) {}

    // ---- scheme lookup ---------------------------------------------------
    lookupHost(host: string): MiniappRelease | null { return this.byHost.get(host)?.rec ?? null; }
    revokedIds(): ReadonlySet<string> { return this.revoked; }
    loadRevoked(ids: Iterable<string>): void { for (const i of ids) this.revoked.add(i); }

    // ---- frames ------------------------------------------------------------
    async openFrame(wcId: number, bundleHash: string): Promise<{ frameId: string; url: string; host: string }> {
        if (this.frames.size >= MAX_FRAMES) throw new MiniappHostError('MINIAPP_TOO_MANY_FRAMES', 'Close an app to open another');
        const rec = await this.cache.open(bundleHash);
        if (!rec) throw new MiniappHostError('MINIAPP_NOT_CACHED', 'bundle is not in the cache');
        if (this.revoked.has(rec.release_id)) throw new MiniappHostError('MINIAPP_REVOKED', 'release revoked');
        // Re-check the cap after the await: two opens must not both slip under it.
        if (this.frames.size >= MAX_FRAMES) throw new MiniappHostError('MINIAPP_TOO_MANY_FRAMES', 'Close an app to open another');
        const host = hostForBundle(bundleHash);
        const frameId = crypto.randomUUID();
        this.frames.set(frameId, { frameId, wcId, host, bundleHash, releaseId: rec.release_id, visible: true, openedAt: this.env.now() });
        this.monitor.add(frameId);
        this.cache.pin(bundleHash);
        const h = this.byHost.get(host);
        if (h) h.refs++; else this.byHost.set(host, { rec, refs: 1 });
        return { frameId, host, url: clappEntryUrl(host, String(rec.manifest.entry)) };
    }

    closeFrame(frameId: string): void {
        const f = this.frames.get(frameId);
        if (!f) return;
        this.frames.delete(frameId);
        this.monitor.remove(frameId);
        this.cache.unpin(f.bundleHash);
        const h = this.byHost.get(f.host);
        if (h && --h.refs <= 0) this.byHost.delete(f.host);
    }

    /** Every frame a renderer opened, closed at once: that renderer reloaded, navigated or went away. Without this a
     *  reload (Ctrl+R) leaves its frames counted, and after MAX_FRAMES reloads no app opens ("did not start"). */
    closeFramesOf(wcId: number): number {
        let n = 0;
        for (const f of [...this.frames.values()]) if (f.wcId === wcId) { this.closeFrame(f.frameId); n++; }
        return n;
    }

    setVisible(wcId: number, frameId: string, visible: boolean): void {
        const f = this.frames.get(frameId);
        if (f && f.wcId === wcId) f.visible = !!visible;
    }

    /** Frame belongs to this sender? (a renderer can only close or touch its own frames) */
    owns(wcId: number, frameId: string): boolean { return this.frames.get(frameId)?.wcId === wcId; }
    frameCount(): number { return this.frames.size; }
    /** §32: the release of an open frame of this window; null once revoked or closed. */
    releaseFor(wcId: number, releaseId: string): MiniappRelease | null {
        if (this.revoked.has(releaseId)) return null;
        for (const f of this.frames.values()) if (f.wcId === wcId && f.releaseId === releaseId) return this.lookupHost(f.host);
        return null;
    }
    framesForHost(host: string): string[] { return [...this.frames.values()].filter((f) => f.host === host).map((f) => f.frameId); }

    stop(frameId: string, reason: FrameStopReason): void {
        const f = this.frames.get(frameId);
        if (!f) return;
        this.closeFrame(frameId);
        this.env.notifyStopped(f.wcId, frameId, reason);
    }

    /** Frame tried to leave its page (navigation, window.open): destroy it (contract §4.3). */
    stopByUrl(frameUrl: string | undefined | null, reason: FrameStopReason): void {
        const host = clappHostOf(frameUrl);
        if (!host) return;
        for (const id of this.framesForHost(host)) this.stop(id, reason);
    }

    // ---- kill switch (M11 host half) -----------------------------------------
    revokeRelease(releaseId: string): number {
        this.revoked.add(releaseId);
        let n = 0;
        for (const f of [...this.frames.values()]) if (f.releaseId === releaseId) { this.stop(f.frameId, 'revoked'); n++; }
        return n;
    }

    // ---- sampling (call every few seconds) ------------------------------------------
    tick(): void {
        const now = this.env.now();
        for (const f of [...this.frames.values()]) {
            const pid = this.env.frameProcessId(f.wcId, f.host);
            if (pid === undefined) continue; // not loaded yet
            const rpid = this.env.rendererProcessId(f.wcId);
            // M2: the frame must not share the renderer's process. Fail closed.
            if (rpid !== undefined && pid === rpid) { this.stop(f.frameId, 'isolation'); continue; }
            const m = this.env.processMetrics(pid);
            if (!m) continue;
            const why = this.monitor.sample(f.frameId, { cpuPct: m.cpuPct, memBytes: m.memBytes, visible: f.visible }, now);
            if (why === 'busy') this.env.notifyStopped(f.wcId, f.frameId, why); // a warning: the frame stays
            else if (why) this.stop(f.frameId, why);
        }
    }
}
