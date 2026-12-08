import { describe, it, expect } from 'vitest';
import {
    EXPLICIT_THRESHOLD, STRICT_THRESHOLD, NSFW_CLASS_NAMES, explicitMass, isExplicit,
    scoresFromArray, scoresFromPredictions, needsSecondLook, averageScores, LABEL_EXPLICIT_THRESHOLD, SECOND_LOOK_BELOW, type ExplicitScores,
} from './classifier';

const S = (o: Partial<ExplicitScores>): ExplicitScores => ({ Drawing: 0, Hentai: 0, Neutral: 0, Porn: 0, Sexy: 0, ...o });

describe('explicit threshold logic', () => {
    it('the default bar is 0.7 on Porn + Hentai', () => {
        expect(EXPLICIT_THRESHOLD).toBe(0.7);
        expect(STRICT_THRESHOLD).toBe(0.7);
    });

    it('blurs exactly at the bar and above, not below', () => {
        expect(isExplicit(S({ Porn: 0.7 }))).toBe(true);
        expect(isExplicit(S({ Porn: 0.6999 }))).toBe(false);
        expect(isExplicit(S({ Hentai: 0.7 }))).toBe(true);
        expect(isExplicit(S({ Porn: 1 }))).toBe(true);
    });

    it('sums Porn and Hentai', () => {
        expect(isExplicit(S({ Porn: 0.4, Hentai: 0.3 }))).toBe(true);
        expect(isExplicit(S({ Porn: 0.3, Hentai: 0.3 }))).toBe(false);
        expect(explicitMass(S({ Porn: 0.25, Hentai: 0.5 }), 'standard')).toBeCloseTo(0.75);
    });

    it('standard ignores Sexy, strict counts it', () => {
        const suggestive = S({ Sexy: 0.9, Neutral: 0.1 });
        expect(isExplicit(suggestive, 'standard')).toBe(false);
        expect(isExplicit(suggestive, 'strict')).toBe(true);
        expect(explicitMass(S({ Porn: 0.2, Sexy: 0.5 }), 'strict')).toBeCloseTo(0.7);
        expect(isExplicit(S({ Porn: 0.2, Sexy: 0.5 }), 'strict')).toBe(true);
        expect(isExplicit(S({ Porn: 0.2, Sexy: 0.49 }), 'strict')).toBe(false);
    });

    it('Neutral and Drawing never count', () => {
        expect(isExplicit(S({ Neutral: 0.99, Drawing: 0.01 }), 'strict')).toBe(false);
        expect(isExplicit(S({ Drawing: 1 }), 'strict')).toBe(false);
    });

    it('defaults to standard when no level is given', () => {
        expect(isExplicit(S({ Sexy: 1 }))).toBe(false);
    });
});

describe('scoresFromArray', () => {
    it('maps the model output order Drawing, Hentai, Neutral, Porn, Sexy', () => {
        expect([...NSFW_CLASS_NAMES]).toEqual(['Drawing', 'Hentai', 'Neutral', 'Porn', 'Sexy']);
        const s = scoresFromArray([0.1, 0.2, 0.3, 0.4, 0])!;
        expect(s).toEqual({ Drawing: 0.1, Hentai: 0.2, Neutral: 0.3, Porn: 0.4, Sexy: 0 });
    });
    it('rejects wrong length, NaN, out-of-range and non-numbers (fail open upstream)', () => {
        expect(scoresFromArray([0.1, 0.2])).toBeNull();
        expect(scoresFromArray([0, 0, 0, 0, NaN])).toBeNull();
        expect(scoresFromArray([0, 0, 0, 0, 2])).toBeNull();
        expect(scoresFromArray([0, 0, 0, 0, -1])).toBeNull();
        expect(scoresFromArray(null)).toBeNull();
        expect(scoresFromArray(undefined)).toBeNull();
        expect(scoresFromArray(['a', 0, 0, 0, 0] as unknown as number[])).toBeNull();
    });
    it('clamps tiny float noise into [0, 1]', () => {
        const s = scoresFromArray([1.0000001, -0.0000001, 0, 0, 0])!;
        expect(s.Drawing).toBe(1);
        expect(s.Hentai).toBe(0);
    });
});

describe('scoresFromPredictions', () => {
    const preds = (m: Record<string, number>) => Object.entries(m).map(([className, probability]) => ({ className, probability }));
    it('accepts the nsfwjs shape in any order', () => {
        const s = scoresFromPredictions(preds({ Porn: 0.8, Neutral: 0.1, Sexy: 0.05, Drawing: 0.03, Hentai: 0.02 }))!;
        expect(s.Porn).toBe(0.8);
        expect(isExplicit(s)).toBe(true);
    });
    it('rejects an incomplete class set or garbage', () => {
        expect(scoresFromPredictions(preds({ Porn: 0.8 }))).toBeNull();
        expect(scoresFromPredictions([])).toBeNull();
        expect(scoresFromPredictions(null)).toBeNull();
        expect(scoresFromPredictions(preds({ Porn: NaN, Neutral: 0, Sexy: 0, Drawing: 0, Hentai: 0 }))).toBeNull();
    });
});

describe('second look', () => {
    it('applies only from the explicit label bar up to the confident bar', () => {
        expect([LABEL_EXPLICIT_THRESHOLD, SECOND_LOOK_BELOW]).toEqual([0.45, 0.8]);
        expect(needsSecondLook(S({ Porn: 0.4499 }))).toBe(false);
        expect(needsSecondLook(S({ Porn: 0.45 }))).toBe(true);
        expect(needsSecondLook(S({ Porn: 0.4, Hentai: 0.39 }))).toBe(true);
        expect(needsSecondLook(S({ Porn: 0.8 }))).toBe(false);
        expect(needsSecondLook(S({ Sexy: 1 }))).toBe(false);
    });
    it('averages class by class', () => {
        const a = averageScores(S({ Porn: 0.6, Neutral: 0.4 }), S({ Porn: 0.2, Neutral: 0.8 }));
        expect(a.Porn).toBeCloseTo(0.4);
        expect(a.Neutral).toBeCloseTo(0.6);
    });
});
