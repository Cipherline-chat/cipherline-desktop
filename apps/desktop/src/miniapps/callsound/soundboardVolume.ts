/**
 * How loud OTHER people's soundboard sounds play for me (contract §9.3: "every listener can turn the soundboard down or
 * off for themselves"). 0-100 %, default 100, 0 = off (and then the track is not even received). One setting for the
 * whole app, kept on this device (secureLocalStore, in the backup: backupRegistry `cipherline_soundboard_volume`).
 *
 * Read by the receive side (receive.ts) and the local monitor of my own sounds, written by the call's speaker menu
 * (ControlBar) and Settings → Voice & Video.
 */
import secureLocalStore from '../../utils/secureLocalStore';
import { t } from '../../i18n';

export const SOUNDBOARD_VOLUME_KEY = 'cipherline_soundboard_volume';
export const SOUNDBOARD_VOLUME_DEFAULT = 100;

const listeners = new Set<(v: number) => void>();
let cached: number | null = null;

export function clampSoundboardVolume(v: number): number {
    if (!Number.isFinite(v)) return SOUNDBOARD_VOLUME_DEFAULT;
    return Math.max(0, Math.min(100, Math.round(v)));
}

export function getSoundboardVolume(): number {
    if (cached !== null) return cached;
    try {
        const raw = secureLocalStore.getItem(SOUNDBOARD_VOLUME_KEY);
        cached = raw === null ? SOUNDBOARD_VOLUME_DEFAULT : clampSoundboardVolume(parseFloat(raw));
    } catch { cached = SOUNDBOARD_VOLUME_DEFAULT; }
    return cached;
}

export function setSoundboardVolume(v: number): void {
    const next = clampSoundboardVolume(v);
    if (next === getSoundboardVolume()) return;
    cached = next;
    try { secureLocalStore.setItem(SOUNDBOARD_VOLUME_KEY, String(next)); } catch { /* a UI preference; best-effort */ }
    for (const fn of listeners) fn(next);
}

export function subscribeSoundboardVolume(fn: (v: number) => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

/** For the slider's bubble. */
export const formatSoundboardVolume = (v: number): string => (v <= 0 ? t('Off') : `${v}%`);

/** Test hook: forget the cached value. */
export function _resetSoundboardVolumeCache(): void { cached = null; }
