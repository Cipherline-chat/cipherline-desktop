import { describe, it, expect, vi } from 'vitest';
import { nsChoiceOf, pickNsChoice, NS_CHOICES } from './callNoiseSwitch';
import type { NoiseSuppressionMode } from './nsLatency';

const voice = (on: boolean, mode: NoiseSuppressionMode) => ({
    settings: { noiseSuppression: on, noiseSuppressionMode: mode },
    setNoiseSuppression: vi.fn(),
    setNoiseSuppressionMode: vi.fn(),
});

describe('call dock noise switch', () => {
    it('reads Off / Light / Strong the way Settings does', () => {
        expect(nsChoiceOf({ noiseSuppression: false, noiseSuppressionMode: 'strong' })).toBe('off');
        expect(nsChoiceOf({ noiseSuppression: true, noiseSuppressionMode: 'light' })).toBe('light');
        expect(nsChoiceOf({ noiseSuppression: true, noiseSuppressionMode: 'strong' })).toBe('strong');
        expect(NS_CHOICES).toEqual(['off', 'light', 'strong']);
    });

    it('Off switches suppression off and keeps the mode for next time', () => {
        const v = voice(true, 'strong');
        pickNsChoice(v, 'off');
        expect(v.setNoiseSuppression).toHaveBeenCalledWith(false);
        expect(v.setNoiseSuppressionMode).not.toHaveBeenCalled();
    });

    it('Light from Off writes the mode and switches it on', () => {
        const v = voice(false, 'strong');
        pickNsChoice(v, 'light');
        expect(v.setNoiseSuppressionMode).toHaveBeenCalledWith('light');
        expect(v.setNoiseSuppression).toHaveBeenCalledWith(true);
    });

    it('Strong from Light only changes the mode', () => {
        const v = voice(true, 'light');
        pickNsChoice(v, 'strong');
        expect(v.setNoiseSuppressionMode).toHaveBeenCalledWith('strong');
        expect(v.setNoiseSuppression).not.toHaveBeenCalled();
    });

    it('picking the level already on writes nothing (no voice-processor rebuild)', () => {
        for (const [on, mode, c] of [[true, 'light', 'light'], [true, 'strong', 'strong'], [false, 'light', 'off']] as const) {
            const v = voice(on, mode);
            pickNsChoice(v, c);
            expect(v.setNoiseSuppression).not.toHaveBeenCalled();
            expect(v.setNoiseSuppressionMode).not.toHaveBeenCalled();
        }
    });
});
