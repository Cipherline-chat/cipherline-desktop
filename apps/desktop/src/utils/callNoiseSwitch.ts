/**
 * The call dock's noise-suppression switch (call/NoiseSwitch.tsx) as plain logic: which of Off / Light / Strong is
 * on, and what picking one writes. Same storage as Settings → Noise suppression (NoiseSuppressionEngine): Off writes
 * noiseSuppression=false and keeps the mode for next time; Light / Strong write the mode and switch it on.
 */
import type { VoiceSettings } from '../hooks/useVoiceSettings';
import type { NoiseSuppressionMode } from './nsLatency';

export type NsChoice = 'off' | NoiseSuppressionMode;
/** Left to right in the switcher: least to most cleanup. */
export const NS_CHOICES: readonly NsChoice[] = ['off', 'light', 'strong'];

export function nsChoiceOf(s: Pick<VoiceSettings, 'noiseSuppression' | 'noiseSuppressionMode'>): NsChoice {
    return s.noiseSuppression ? s.noiseSuppressionMode : 'off';
}

export interface NsSetters {
    settings: Pick<VoiceSettings, 'noiseSuppression' | 'noiseSuppressionMode'>;
    setNoiseSuppression: (v: boolean) => void;
    setNoiseSuppressionMode: (m: NoiseSuppressionMode) => void;
}

/** Writes only what changes, so picking the level already on is a no-op (no voice-processor rebuild). */
export function pickNsChoice(v: NsSetters, c: NsChoice): void {
    if (c === 'off') {
        if (v.settings.noiseSuppression) v.setNoiseSuppression(false);
        return;
    }
    if (v.settings.noiseSuppressionMode !== c) v.setNoiseSuppressionMode(c);
    if (!v.settings.noiseSuppression) v.setNoiseSuppression(true);
}
