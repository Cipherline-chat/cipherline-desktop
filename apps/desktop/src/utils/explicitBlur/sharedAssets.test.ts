import { describe, expect, it, vi } from 'vitest';
import type { ExplicitScores } from './classifier';
import {
    EXPLICIT_IDENTITY_IMAGE_REFUSAL, explicitAssetRefusal, isSharedAssetExplicit, labelFor, pickFrameIndices, SHARED_ASSET_MAX_FRAMES, worstFrameScores,
} from './sharedAssets';
import {
    assertIdentityImageAllowed, assertSharedAssetAllowed, explicitLabelField, explicitLabelForKey, explicitLabelForSend, ExplicitAssetError, ExplicitImageError, isExplicitImageError, sharedAssetLooksExplicit,
} from './sharedAssetGate';

const S = (p: Partial<ExplicitScores>): ExplicitScores => ({ Drawing: 0, Hentai: 0, Neutral: 0, Porn: 0, Sexy: 0, ...p });
const EXPLICIT = S({ Porn: 0.9, Neutral: 0.1 });
const CLEAR = S({ Neutral: 0.95, Drawing: 0.05 });
const SUGGESTIVE = S({ Sexy: 0.9, Neutral: 0.1 });

describe('pickFrameIndices: exactly three frames (D3a)', () => {
    it('a still, an unknown count or a bad number is just frame 0', () => {
        expect(pickFrameIndices(1)).toEqual([0]);
        expect(pickFrameIndices(0)).toEqual([0]);
        expect(pickFrameIndices(NaN)).toEqual([0]);
    });
    it('ten or more frames: the 5th, the middle and the 5th from last', () => {
        expect(pickFrameIndices(10)).toEqual([4, 4, 5].filter((v, i, a) => a.indexOf(v) === i));
        expect(pickFrameIndices(100)).toEqual([4, 49, 95]);
        expect(pickFrameIndices(60)).toEqual([4, 29, 55]);
        expect(pickFrameIndices(11)).toEqual([4, 5, 6]);
    });
    it('fewer than ten: the first, the middle and the last (de-duplicated, never out of range)', () => {
        expect(pickFrameIndices(2)).toEqual([0, 1]);
        expect(pickFrameIndices(3)).toEqual([0, 1, 2]);
        expect(pickFrameIndices(9)).toEqual([0, 4, 8]);
        for (let n = 2; n <= 200; n++) {
            const idx = pickFrameIndices(n);
            expect(idx.length).toBeLessThanOrEqual(SHARED_ASSET_MAX_FRAMES);
            for (const i of idx) { expect(i).toBeGreaterThanOrEqual(0); expect(i).toBeLessThan(n); }
            expect(new Set(idx).size).toBe(idx.length);
        }
    });
});

describe('worstFrameScores', () => {
    it('no frames, no verdict', () => expect(worstFrameScores([])).toBeNull());
    it('one frame is itself', () => expect(worstFrameScores([EXPLICIT])).toEqual(EXPLICIT));
    it('an animation is judged by its worst frame: one explicit frame among clear ones is explicit', () => {
        const w = worstFrameScores([CLEAR, CLEAR, EXPLICIT, CLEAR])!;
        expect(isSharedAssetExplicit(w)).toBe(true);
    });
    it('all clear stays clear', () => expect(isSharedAssetExplicit(worstFrameScores([CLEAR, CLEAR]))).toBe(false));
    it('Standard is exact (no mixing of classes across frames); Sexy never under-counts for Strict', () => {
        const a = S({ Porn: 0.4, Neutral: 0.6 });
        const b = S({ Hentai: 0.4, Neutral: 0.6 });
        const w = worstFrameScores([a, b])!;
        expect(w.Porn + w.Hentai).toBeCloseTo(0.4); // 0.4 + 0.4 across two frames is NOT 0.8
        const s = worstFrameScores([CLEAR, SUGGESTIVE])!;
        expect(s.Sexy).toBeCloseTo(0.9);
        expect(s.Porn + s.Hentai + s.Sexy + s.Neutral + s.Drawing).toBeLessThanOrEqual(1.0001 + 1);
    });
});

describe('isSharedAssetExplicit: porn only, slightly stricter (D3a: Porn+Hentai >= 0.6)', () => {
    it('refuses Porn+Hentai at or over 0.6 (catches the 0.65 near-miss), never below', () => {
        expect(isSharedAssetExplicit(EXPLICIT)).toBe(true);
        expect(isSharedAssetExplicit(S({ Porn: 0.65, Sexy: 0.35 }))).toBe(true);
        expect(isSharedAssetExplicit(S({ Porn: 0.3, Hentai: 0.3 }))).toBe(true);
        expect(isSharedAssetExplicit(S({ Porn: 0.59 }))).toBe(false);
    });
    it('never counts Sexy (Strict is a personal choice, not applied to somebody else\'s upload)', () => {
        expect(isSharedAssetExplicit(SUGGESTIVE)).toBe(false);
    });
    it('no verdict is not explicit', () => {
        expect(isSharedAssetExplicit(null)).toBe(false);
        expect(isSharedAssetExplicit(undefined)).toBe(false);
    });
});

describe('copy', () => {
    it('names one file, calmly', () => {
        const m = explicitAssetRefusal(['pepe.png'], 'emoji');
        expect(m).toContain('"pepe.png"');
        expect(m).toContain('not added');
        expect(m).not.toMatch(/!|illegal|violat/i);
    });
    it('names several files, and folds a long list', () => {
        expect(explicitAssetRefusal(['a.png', 'b.png'])).toContain('"a.png", "b.png"');
        const long = explicitAssetRefusal(['1', '2', '3', '4', '5', '6']);
        expect(long).toContain('and 2 more');
    });
    it('the picture-for-everyone refusal has no "Use anyway"', () => {
        expect(EXPLICIT_IDENTITY_IMAGE_REFUSAL).toBe("This picture can't be used. Profile pictures and server images are seen by everyone, so explicit images aren't allowed.");
        expect(EXPLICIT_IDENTITY_IMAGE_REFUSAL).not.toMatch(/anyway/i);
    });
});

describe('the upload gates (fail open, standard bar, independent of any blur setting)', () => {
    const blob = new Blob(['x'], { type: 'image/png' });
    const named = Object.assign(new Blob(['x'], { type: 'image/png' }), { name: 'spicy.png' });
    const says = (v: ExplicitScores | null) => ({ classifyFrames: vi.fn(async () => v) });

    it('explicit -> refused', async () => {
        expect(await sharedAssetLooksExplicit(blob, says(EXPLICIT))).toBe(true);
        await expect(assertSharedAssetAllowed(named, 'emoji', says(EXPLICIT))).rejects.toBeInstanceOf(ExplicitAssetError);
        await expect(assertSharedAssetAllowed(named, 'emoji', says(EXPLICIT))).rejects.toMatchObject({ fileName: 'spicy.png' });
        await expect(assertIdentityImageAllowed(blob, says(EXPLICIT))).rejects.toBeInstanceOf(ExplicitImageError);
    });
    it('clear and merely suggestive pass (Strict never applies here)', async () => {
        expect(await sharedAssetLooksExplicit(blob, says(CLEAR))).toBe(false);
        expect(await sharedAssetLooksExplicit(blob, says(SUGGESTIVE))).toBe(false);
        await expect(assertIdentityImageAllowed(blob, says(SUGGESTIVE))).resolves.toBeUndefined();
    });
    it('model failure: no verdict, a rejection and a hang all let it through (fail open)', async () => {
        expect(await sharedAssetLooksExplicit(blob, says(null))).toBe(false);
        expect(await sharedAssetLooksExplicit(blob, { classifyFrames: vi.fn(async () => { throw new Error('model gone'); }) })).toBe(false);
        expect(await sharedAssetLooksExplicit(blob, { classifyFrames: () => new Promise(() => {}) }, 20)).toBe(false);
    });
    it('a failed check says so (the one-time "isn\'t working on this device" notice), instead of failing open in silence', async () => {
        const told = vi.fn();
        expect(await sharedAssetLooksExplicit(blob, says(null), 20, told)).toBe(false);
        expect(await sharedAssetLooksExplicit(blob, { classifyFrames: () => new Promise(() => {}) }, 20, told)).toBe(false);
        expect(told).toHaveBeenCalledTimes(2);
        const quiet = vi.fn();
        await sharedAssetLooksExplicit(blob, says(CLEAR), 20, quiet);
        await sharedAssetLooksExplicit(blob, says(EXPLICIT), 20, quiet);
        expect(quiet).not.toHaveBeenCalled();
    });
    it('isExplicitImageError recognises both refusal types and nothing else', () => {
        expect(isExplicitImageError(new ExplicitImageError())).toBe(true);
        expect(isExplicitImageError(new ExplicitAssetError('a.png'))).toBe(true);
        expect(isExplicitImageError(new Error('x'))).toBe(false);
    });
});


describe('labelFor: what the SENDER writes into the encrypted content (D3a)', () => {
    it('explicit at Porn+Hentai >= 0.45 ("labelled or very close to labelled")', () => {
        expect(labelFor(S({ Porn: 0.45 }))).toBe('explicit');
        expect(labelFor(S({ Porn: 0.3, Hentai: 0.2 }))).toBe('explicit');
        expect(labelFor(S({ Porn: 0.44, Sexy: 0.5 }))).toBe('suggestive');
    });
    it('suggestive at Porn+Hentai+Sexy >= 0.7', () => {
        expect(labelFor(S({ Sexy: 0.7 }))).toBe('suggestive');
        expect(labelFor(S({ Sexy: 0.69, Neutral: 0.31 }))).toBeNull();
        expect(labelFor(S({ Sexy: 0.5, Porn: 0.2 }))).toBe('suggestive');
    });
    it('clean or no verdict: no label', () => {
        expect(labelFor(CLEAR)).toBeNull();
        expect(labelFor(null)).toBeNull();
        expect(labelFor(undefined)).toBeNull();
    });
    it('any one of the three frames crossing a bar labels the whole file', () => {
        const w = worstFrameScores([CLEAR, S({ Porn: 0.5, Neutral: 0.5 }), CLEAR])!;
        expect(labelFor(w)).toBe('explicit');
        expect(labelFor(worstFrameScores([CLEAR, SUGGESTIVE, CLEAR]))).toBe('suggestive');
        expect(labelFor(worstFrameScores([CLEAR, CLEAR, CLEAR]))).toBeNull();
    });
});

describe('the sender-side labelling (one classification, memoised; fails open with the notice)', () => {
    const says = (v: ExplicitScores | null) => ({ classifyFrames: vi.fn(async () => v) });
    it('labels once per file, however many times it is asked (the Block check and the content share one classification)', async () => {
        const f = new Blob(['x'], { type: 'image/png' });
        const c = says(S({ Porn: 0.5, Neutral: 0.5 }));
        expect(await explicitLabelForSend(f, c, 50, vi.fn())).toBe('explicit');
        expect(await explicitLabelForSend(f, c, 50, vi.fn())).toBe('explicit');
        expect(c.classifyFrames).toHaveBeenCalledTimes(1);
    });
    it('a model that cannot run sends no label and says so once', async () => {
        const told = vi.fn();
        expect(await explicitLabelForSend(new Blob(['y']), says(null), 50, told)).toBeNull();
        expect(await explicitLabelForSend(new Blob(['z']), { classifyFrames: () => new Promise(() => {}) }, 20, told)).toBeNull();
        expect(told).toHaveBeenCalledTimes(2);
    });
    it('explicitLabelField: only images are classified; the field is absent when there is no label', async () => {
        const img = Object.assign(new Blob(['i'], { type: 'image/gif' }), { name: 'a.gif' });
        const vid = new Blob(['v'], { type: 'video/mp4' });
        const c = says(SUGGESTIVE);
        expect(await explicitLabelField(img, c)).toEqual({ explicit: 'suggestive' });
        expect(await explicitLabelField(vid, c)).toEqual({});
        expect(c.classifyFrames).toHaveBeenCalledTimes(1);
        expect(await explicitLabelField(Object.assign(new Blob(['c'], { type: 'image/png' })), says(CLEAR))).toEqual({});
    });
    it('explicitLabelForKey: a sticker / KLIPY GIF is loaded and classified once per key; a failed load is no label', async () => {
        const load = vi.fn(async () => new Blob(['s'], { type: 'image/webp' }));
        const c = says(EXPLICIT);
        expect(await explicitLabelForKey('sticker:personal:p_1', load, c)).toBe('explicit');
        expect(await explicitLabelForKey('sticker:personal:p_1', load, c)).toBe('explicit');
        expect(load).toHaveBeenCalledTimes(1);
        expect(await explicitLabelForKey('klipy:gone', async () => { throw new Error('offline'); }, c)).toBeNull();
        expect(await explicitLabelForKey('klipy:none', async () => null, c)).toBeNull();
    });
});
