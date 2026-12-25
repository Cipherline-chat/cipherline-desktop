/**
 * How far a backup restore is, as one 0-100 number for its loading bar. Each
 * phase has its own slice; inside a slice the number follows bytes downloaded
 * or records applied. A phase with nothing to measure (decrypting, reading the
 * file) sits at the start of its slice with a moving bar (`measured: false`).
 */
import type { DriveBackupProgress } from '../services/driveBackup';

export interface RestoreBar { pct: number; measured: boolean }

const SLICES: Record<'drive' | 'local', Partial<Record<DriveBackupProgress['phase'], [number, number]>>> = {
    drive: { download: [0, 55], decrypt: [55, 65], apply: [65, 100] },
    local: { decrypt: [0, 10], download: [10, 30], apply: [30, 100] },
};

/** `prev` keeps the bar from ever going backwards. */
export function restoreBar(progress: DriveBackupProgress | null, source: 'drive' | 'local', prev = 0): RestoreBar {
    if (!progress) return { pct: prev, measured: false };
    if (progress.phase === 'done') return { pct: 100, measured: true };
    const slice = SLICES[source][progress.phase];
    if (!slice) return { pct: prev, measured: false };
    const [from, to] = slice;
    const step = progress.transfer ?? progress.attachments;
    if (!step || !(step.total > 0)) return { pct: Math.max(prev, from), measured: false };
    const part = Math.min(1, Math.max(0, step.done / step.total));
    return { pct: Math.max(prev, Math.round(from + (to - from) * part)), measured: true };
}
