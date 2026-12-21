import { describe, it, expect, beforeEach, vi } from 'vitest';
import { stricterLabel, viewerLabelForBotPicture, __resetBotPictureChecks } from './botPictureCheck';
import type { ExplicitScores } from './classifier';

const scores = (porn: number, sexy = 0): ExplicitScores => ({ Drawing: 0, Hentai: 0, Neutral: 1 - porn - sexy, Porn: porn, Sexy: sexy } as ExplicitScores);

describe('bot pictures: the viewer re-checks (owner 2026-12-11)', () => {
    beforeEach(() => __resetBotPictureChecks());

    it('the stricter label wins, never a weaker one', () => {
        expect(stricterLabel(null, null)).toBeNull();
        expect(stricterLabel('explicit', null)).toBe('explicit');
        expect(stricterLabel(null, 'explicit')).toBe('explicit');
        expect(stricterLabel('suggestive', 'explicit')).toBe('explicit');
        expect(stricterLabel('explicit', 'suggestive')).toBe('explicit');
        expect(stricterLabel(null, 'suggestive')).toBe('suggestive');
    });

    it('an unlabelled bot picture the members\' model finds explicit is labelled explicit here', async () => {
        const c = { classifyFramesUrl: vi.fn(async () => scores(0.9)) };
        expect(await viewerLabelForBotPicture('a1', 'blob:x', c)).toBe('explicit');
    });

    it("same thresholds as a member's send: a clean picture gets no label, a suggestive one is suggestive", async () => {
        expect(await viewerLabelForBotPicture('c', 'blob:c', { classifyFramesUrl: async () => scores(0.05) })).toBeNull();
        expect(await viewerLabelForBotPicture('s', 'blob:s', { classifyFramesUrl: async () => scores(0.1, 0.8) })).toBe('suggestive');
    });

    it('checked once per picture per session', async () => {
        const c = { classifyFramesUrl: vi.fn(async () => scores(0.9)) };
        await viewerLabelForBotPicture('k', 'blob:k', c);
        await viewerLabelForBotPicture('k', 'blob:k', c);
        expect(c.classifyFramesUrl).toHaveBeenCalledTimes(1);
    });

    it("only local decrypted pictures are read; a failed check adds nothing (the bot's own label still applies)", async () => {
        const c = { classifyFramesUrl: vi.fn(async () => scores(0.9)) };
        expect(await viewerLabelForBotPicture('r', 'https://evil.example/p.png', c)).toBeNull();
        expect(c.classifyFramesUrl).not.toHaveBeenCalled();
        expect(await viewerLabelForBotPicture('f', 'blob:f', { classifyFramesUrl: async () => { throw new Error('no model'); } })).toBeNull();
        expect(await viewerLabelForBotPicture('n', 'blob:n', { classifyFramesUrl: async () => null })).toBeNull();
    });
});
