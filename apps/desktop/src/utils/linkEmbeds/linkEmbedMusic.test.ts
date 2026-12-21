/**
 * LinkEmbed.music (2026-12-12): the sender's music facts ride inside the
 * encrypted message. The sender is untrusted, so every reader re-checks them.
 */
import { describe, it, expect } from 'vitest';
import { sanitizeLinkEmbed, sanitizeMusic, LINK_EMBED_MUSIC_WAVE_MAX, LINK_EMBED_MUSIC_LIST_MAX, type LinkEmbed } from '@cipherline/shared';

const base: LinkEmbed = { url: 'https://soundcloud.com/forss/flickermood', kind: 'card', site: 'SoundCloud', title: 'Flickermood' };

describe('sanitizeMusic', () => {
    it('keeps well-formed facts', () => {
        const m = sanitizeMusic({ duration_s: 214, plays: 977316, likes: 2626, reposts: 414, genre: 'Electronic', released: '2003-06-02', album: 'Soulhack', tracks: 12, wave: Array(96).fill(50), list: [{ title: 'One', duration_s: 60 }] });
        expect(m).toMatchObject({ duration_s: 214, plays: 977316, genre: 'Electronic', released: '2003-06-02', tracks: 12 });
        expect(m!.wave!.length).toBe(96);
        expect(m!.list).toEqual([{ title: 'One', duration_s: 60 }]);
    });
    it('drops bad values instead of coercing them', () => {
        const m = sanitizeMusic({ duration_s: -1, plays: 1.5, likes: 'many', genre: 'x'.repeat(500), released: 'yesterday', wave: [1, 2, 3], list: 'no' });
        expect(m?.duration_s).toBeUndefined();
        expect(m?.plays).toBeUndefined();
        expect(m?.likes).toBeUndefined();
        expect(m?.released).toBeUndefined();
        expect(m?.wave).toBeUndefined(); // fewer than 8 bars
        expect(m?.list).toBeUndefined();
        expect((m?.genre ?? '').length).toBeLessThanOrEqual(40);
    });
    it('caps the waveform and the track list', () => {
        const m = sanitizeMusic({ wave: Array(500).fill(200), list: Array.from({ length: 20 }, (_, i) => ({ title: `T${i}` })) });
        expect(m?.wave).toBeUndefined(); // over the cap or out of 0-100: the whole wave goes
        const ok = sanitizeMusic({ wave: Array(LINK_EMBED_MUSIC_WAVE_MAX).fill(100), list: Array.from({ length: 20 }, (_, i) => ({ title: `T${i}` })) });
        expect(ok!.wave!.length).toBe(LINK_EMBED_MUSIC_WAVE_MAX);
        expect(ok!.list!.length).toBe(LINK_EMBED_MUSIC_LIST_MAX);
    });
    it('only cards and players carry music', () => {
        expect(sanitizeLinkEmbed({ ...base, music: { duration_s: 10 } })?.music).toEqual({ duration_s: 10 });
        expect(sanitizeLinkEmbed({ ...base, kind: 'image', music: { duration_s: 10 } } as unknown)?.music).toBeUndefined();
        expect(sanitizeLinkEmbed({ ...base, music: 'loud' } as unknown)?.music).toBeUndefined();
    });
});
