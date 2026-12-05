/**
 * Containment for the renderer 0xC000001D (STATUS_ILLEGAL_INSTRUCTION) crash.
 *
 * Evidence (prod diagnostic_reports, 2026-12-02): 7 reports, ONE user, all
 * renderer, all while in a call with a hardware H.264/H.265 camera published
 * (both 0.1.8 reports die 18.6 s after `call:camera_start_check`). The root
 * cause is not provable without a minidump, so until it is, a renderer that
 * dies with that exit code marks the machine "struck": the camera codec
 * chooser then stays on VP8 (the same path as an H.264 start-check failure).
 * Persisted for STRIKE_TTL_MS so the next launch does not repeat the crash;
 * it expires so a fixed Electron/driver is picked up again.
 *
 * Tiny local JSON (timestamp only). Never uploaded.
 */

/** 0xC000001D as Electron reports it (signed) and as unsigned. */
export function isIllegalInstructionExit(code: unknown): boolean {
    return code === -1073741795 || code === 0xC000001D;
}

export const STRIKE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export interface StrikeFs {
    readFileSync(p: string, enc: 'utf8'): string;
    writeFileSync(p: string, data: string, opts: { encoding: 'utf8'; mode: number }): void;
    renameSync(a: string, b: string): void;
}

export class CrashStrikeStore {
    private at: number | null = null;
    private loaded = false;
    constructor(private readonly fs: StrikeFs, private readonly file: () => string, private readonly enabled: boolean) {}

    private load(): void {
        if (this.loaded) return;
        this.loaded = true;
        if (!this.enabled) return;
        try {
            const j = JSON.parse(this.fs.readFileSync(this.file(), 'utf8')) as { at?: unknown };
            if (typeof j.at === 'number' && Number.isFinite(j.at)) this.at = j.at;
        } catch { /* none yet */ }
    }

    /** Record a renderer exit; only an illegal-instruction exit strikes. */
    note(exitCode: unknown, now: number): boolean {
        if (!isIllegalInstructionExit(exitCode)) return false;
        this.load();
        this.at = now;
        if (this.enabled) {
            try {
                const tmp = `${this.file()}.tmp`;
                this.fs.writeFileSync(tmp, JSON.stringify({ at: now }), { encoding: 'utf8', mode: 0o600 });
                this.fs.renameSync(tmp, this.file());
            } catch { /* in-memory strike still holds for this launch */ }
        }
        return true;
    }

    active(now: number): boolean {
        this.load();
        return this.at !== null && now - this.at >= 0 && now - this.at < STRIKE_TTL_MS;
    }
}
