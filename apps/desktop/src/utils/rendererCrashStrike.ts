/**
 * The renderer 0xC000001D (STATUS_ILLEGAL_INSTRUCTION) containment, renderer side.
 *
 * Main (Electron `crash-strike.ts`) / the host (Next `crash_strike.rs`) records a renderer that died with that
 * exit code and answers `cameraHwCrashStrike` for 14 days. Every report so far follows a live hardware encode a
 * second to half a minute earlier: camera H.264/H.265 (king, 7 reports) and a hardware H.265 SCREEN share
 * (ddbe3030 on 0.1.8, 36e28828 on 0.1.12: share_start, then renderer:gone 1.2 s later). So a struck machine
 * keeps the camera AND the screen share off hardware H.265, and the share off hardware H.264 too (see
 * `crashStruckShareDecision`). Fails open: no bridge or an IPC error is "not struck".
 */
import { setHevcCrashStruck } from './hevcNegotiation';

export async function rendererCrashStruck(): Promise<boolean> {
    try {
        const api = (typeof window !== 'undefined' ? (window as unknown as { electronAPI?: { cameraHwCrashStrike?: () => Promise<boolean> } }).electronAPI : undefined);
        const struck = (await api?.cameraHwCrashStrike?.()) === true;
        if (struck) setHevcCrashStruck(true);
        return struck;
    } catch { return false; }
}
