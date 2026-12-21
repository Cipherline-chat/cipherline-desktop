/**
 * Phase-4 player frames: built by the READER from { provider, id }, the id
 * tied to the visible link, the origin on an exact allowlist that equals the
 * CSP frame-src and the fullscreen permission list in main.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { PLAYER_FRAME_ORIGINS, instagramAspect, instagramCrop, instagramLayout, instagramPlayerFor, verticalAspect, playerFrameSrc, playerIdForLink, splitInstagramTitle, trustedPlayer } from './players';
import { instagramRefOf } from './providerLinks';
import { FULLSCREEN_EMBED_ORIGINS } from '../../../electron/permission-policy';
import { postTextParts, compactCount } from './postText';

const CLIP = 'https://clips.twitch.tv/DifficultBumblingHornetPeteZaroll-kszkMZEotS107MhR';
const TT = 'https://www.tiktok.com/@scout2015/video/6718335390845095173';

describe('trustedPlayer: the id must be the one the visible link names', () => {
    it('accepts the matching id', () => {
        expect(trustedPlayer(CLIP, { provider: 'twitch', id: 'clip:DifficultBumblingHornetPeteZaroll-kszkMZEotS107MhR' })).not.toBeNull();
        expect(trustedPlayer('https://www.twitch.tv/videos/2931745878', { provider: 'twitch', id: 'video:2931745878' })).not.toBeNull();
        expect(trustedPlayer('https://www.twitch.tv/shroud', { provider: 'twitch', id: 'channel:shroud' })).not.toBeNull();
        expect(trustedPlayer(TT, { provider: 'tiktok', id: '6718335390845095173' })).not.toBeNull();
    });
    it('POSITIVE CONTROL: a forged id, a provider that is not the link\'s, a malformed id, an unknown provider: refused', () => {
        expect(trustedPlayer(CLIP, { provider: 'twitch', id: 'clip:SomeOtherClip' })).toBeNull();
        expect(trustedPlayer(CLIP, { provider: 'twitch', id: 'channel:shroud' })).toBeNull();
        expect(trustedPlayer(TT, { provider: 'tiktok', id: '7000000000000000001' })).toBeNull();
        expect(trustedPlayer(TT, { provider: 'twitch', id: 'video:6718335390845095173' })).toBeNull();
        expect(trustedPlayer(CLIP, { provider: 'twitch', id: 'clip:../../evil' })).toBeNull();
        expect(trustedPlayer(CLIP, { provider: 'evil' as 'twitch', id: 'clip:x' })).toBeNull();
        expect(trustedPlayer(CLIP, undefined)).toBeNull();
    });
    it('a short TikTok link: the reader cannot know the id, so the sender\'s (well-formed) one is used', () => {
        // /@/video/<id> (empty handle) is where a short link lands (live 2026-11-28).
        expect(playerIdForLink('tiktok', 'https://www.tiktok.com/@/video/7431693183202888993?_r=1')).toBe('7431693183202888993');
        expect(trustedPlayer('https://www.tiktok.com/@/video/7431693183202888993', { provider: 'tiktok', id: '7431693183202888993' })).not.toBeNull();
        expect(trustedPlayer('https://www.tiktok.com/@/video/7431693183202888993', { provider: 'tiktok', id: '7431693183202888994' })).toBeNull();
        expect(playerIdForLink('tiktok', 'https://vm.tiktok.com/ZMabcdEF/')).toBeNull();
        expect(trustedPlayer('https://vm.tiktok.com/ZMabcdEF/', { provider: 'tiktok', id: '6718335390845095173' })).not.toBeNull();
        expect(trustedPlayer('https://vm.tiktok.com/ZMabcdEF/', { provider: 'tiktok', id: 'abc' })).toBeNull();
    });
});

describe('playerFrameSrc', () => {
    it('builds each frame on its provider\'s exact origin', () => {
        expect(playerFrameSrc({ provider: 'twitch', id: 'clip:Abc-1' }, '127.0.0.1')).toBe('https://clips.twitch.tv/embed?clip=Abc-1&parent=127.0.0.1&autoplay=true');
        expect(playerFrameSrc({ provider: 'twitch', id: 'video:42' }, 'cipherline.chat')).toBe('https://player.twitch.tv/?video=v42&parent=cipherline.chat&autoplay=true');
        expect(playerFrameSrc({ provider: 'twitch', id: 'channel:shroud' }, '127.0.0.1')).toBe('https://player.twitch.tv/?channel=shroud&parent=127.0.0.1&autoplay=true');
        expect(playerFrameSrc({ provider: 'tiktok', id: '6718335390845095173' }, null)).toBe('https://www.tiktok.com/player/v1/6718335390845095173?autoplay=1&music_info=1&description=1&rel=0');
    });
    it('POSITIVE CONTROL: malformed ids, unknown providers and a bad parent build nothing', () => {
        expect(playerFrameSrc({ provider: 'twitch', id: 'clip:a/b?x=1' }, '127.0.0.1')).toBeNull();
        expect(playerFrameSrc({ provider: 'twitch', id: 'clip:Abc-1' }, null)).toBeNull();
        expect(playerFrameSrc({ provider: 'twitch', id: 'clip:Abc-1' }, 'evil.example/&parent=x')).toBeNull();
        expect(playerFrameSrc({ provider: 'tiktok', id: '1/../../x' }, null)).toBeNull();
        expect(playerFrameSrc({ provider: 'vimeo' as 'tiktok', id: '6718335390845095173' }, null)).toBeNull();
    });
    it('the allowlist IS the CSP frame-src (no wildcard) and the fullscreen list', () => {
        const main = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'electron', 'main.ts'), 'utf8');
        const frameSrc = /"frame-src ([^"]+)"/.exec(main)![1].split(/\s+/);
        const all = Object.values(PLAYER_FRAME_ORIGINS).flat();
        for (const o of all) {
            expect(frameSrc).toContain(o);
            expect(FULLSCREEN_EMBED_ORIGINS).toContain(o);
        }
        expect(frameSrc.filter((s) => /twitch|tiktok|instagram/.test(s)).sort()).toEqual([...all].sort());
        expect(frameSrc.some((s) => s.includes('*') && /twitch|tiktok|instagram/.test(s))).toBe(false);
    });
});

describe('Instagram (2026-12-05): the player is built from the visible link alone', () => {
    it('reads post and reel links in every shape the app shares', () => {
        expect(instagramRefOf('https://www.instagram.com/reel/DLHx_WNoXoY/?igsh=MWQ1ZGUxMzBkMA==')).toEqual({ kind: 'reel', code: 'DLHx_WNoXoY' });
        expect(instagramRefOf('https://instagram.com/p/C1a2B3c4D5e')).toEqual({ kind: 'p', code: 'C1a2B3c4D5e' });
        expect(instagramRefOf('https://www.instagram.com/mmeowmmia/reel/DLHx_WNoXoY/')).toEqual({ kind: 'reel', code: 'DLHx_WNoXoY' });
        expect(instagramRefOf('https://www.instagram.com/someone/p/C1a2B3c4D5e/')).toEqual({ kind: 'p', code: 'C1a2B3c4D5e' });
        expect(instagramRefOf('https://www.instagram.com/reels/DLHx_WNoXoY/')).toEqual({ kind: 'reel', code: 'DLHx_WNoXoY' });
        expect(instagramRefOf('https://www.instagram.com/tv/B-abc_123/')).toEqual({ kind: 'reel', code: 'B-abc_123' });
        expect(instagramRefOf('https://m.instagram.com/p/C1a2B3c4D5e/embed/captioned/')).toEqual({ kind: 'p', code: 'C1a2B3c4D5e' });
        expect(instagramRefOf('https://instagr.am/p/C1a2B3c4D5e/')).toEqual({ kind: 'p', code: 'C1a2B3c4D5e' });
    });
    it('POSITIVE CONTROL: profiles, share links, other hosts and odd paths are not posts', () => {
        expect(instagramRefOf('https://www.instagram.com/mmeowmmia/')).toBeNull();
        expect(instagramRefOf('https://www.instagram.com/share/reel/BAabc123/')).toBeNull();
        expect(instagramRefOf('https://www.instagram.com/explore/tags/cats/')).toBeNull();
        expect(instagramRefOf('https://www.instagram.com/p/C1a2B3c4D5e/liked_by/')).toBeNull();
        expect(instagramRefOf('https://www.instagram.com/p/../../evil/')).toBeNull();
        expect(instagramRefOf('https://evil.example/p/C1a2B3c4D5e/')).toBeNull();
        expect(instagramRefOf('https://instagram.com.evil.example/p/C1a2B3c4D5e/')).toBeNull();
        expect(instagramRefOf('http://www.instagram.com/p/C1a2B3c4D5e/')).toBeNull();
        expect(instagramRefOf('https://www.instagram.com:8443/p/C1a2B3c4D5e/')).toBeNull();
    });
    it('builds the embed page on www.instagram.com only', () => {
        const reel = instagramPlayerFor('https://www.instagram.com/reel/DLHx_WNoXoY/?igsh=abc')!;
        expect(reel).toEqual({ provider: 'instagram', id: 'reel:DLHx_WNoXoY' });
        expect(playerFrameSrc(reel, null)).toBe('https://www.instagram.com/reel/DLHx_WNoXoY/embed/');
        expect(playerFrameSrc(instagramPlayerFor('https://instagram.com/p/C1a2B3c4D5e')!, null)).toBe('https://www.instagram.com/p/C1a2B3c4D5e/embed/');
        expect(playerIdForLink('instagram', 'https://www.instagram.com/p/C1a2B3c4D5e/')).toBe('p:C1a2B3c4D5e');
        expect(playerFrameSrc({ provider: 'instagram', id: 'reel:a/../../x' }, null)).toBeNull();
        expect(playerFrameSrc({ provider: 'instagram', id: 'story:DLHx_WNoXoY' }, null)).toBeNull();
        expect(playerFrameSrc({ provider: 'instagram', id: 'DLHx_WNoXoY' }, null)).toBeNull();
    });
    it('a message can never carry an Instagram player: only the reader builds it', () => {
        expect(trustedPlayer('https://www.instagram.com/reel/DLHx_WNoXoY/', { provider: 'instagram' as 'tiktok', id: 'reel:DLHx_WNoXoY' })).toBeNull();
    });
    it('splits og:title into caption and name', () => {
        expect(splitInstagramTitle('Mia & Jerrie | Purrfect challenges on Instagram: "New challenge \u{1F4E6} Mia is so gentle"'))
            .toEqual({ author: 'Mia & Jerrie | Purrfect challenges', title: 'New challenge \u{1F4E6} Mia is so gentle' });
        expect(splitInstagramTitle('NASA on Instagram')).toEqual({ author: 'NASA' });
        expect(splitInstagramTitle('Some page title')).toEqual({ title: 'Some page title' });
        expect(splitInstagramTitle(undefined)).toEqual({});
    });
});

describe('post text', () => {
    it('plain text with bare links only; trailing punctuation is not part of a link', () => {
        expect(postTextParts('see https://example.com/a. and (https://en.wikipedia.org/wiki/X_(y)) ok')).toEqual([
            { text: 'see ' }, { url: 'https://example.com/a' }, { text: '. and (' }, { url: 'https://en.wikipedia.org/wiki/X_(y)' }, { text: ') ok' },
        ]);
        expect(postTextParts('<b>hi</b> javascript:alert(1)')).toEqual([{ text: '<b>hi</b> javascript:alert(1)' }]);
        expect(postTextParts('')).toEqual([]);
    });
    it('counts', () => {
        expect(compactCount(212)).toBe('212');
        expect(compactCount(8421)).toBe('8421');
        expect(compactCount(151032)).toBe('151K');
        expect(compactCount(1_500_000)).toBe('1.5M');
        expect(compactCount(-3)).toBe('-3');
    });
});

describe('Instagram crop (2026-12-11): only the media shows, never Instagram\'s card', () => {
    // Measured live: header 54 px; a video's media box is width × 1.25 with the video contained in it.
    // Where the media lands inside the visible box, for a frame from instagramCrop.
    const mediaRect = (kind: 'p' | 'reel', w: number, a: number) => {
        const c = instagramCrop(kind, w, a);
        const boxH = kind === 'reel' ? c.frameW * 1.25 : c.frameW / instagramAspect('p', a);
        const vh = kind === 'reel' ? Math.min(boxH, c.frameW / a) : boxH;
        const vw = kind === 'reel' ? vh * a : c.frameW;
        const x = c.left + (c.frameW - vw) / 2, y = c.top + 54 + (boxH - vh) / 2;
        return { c, x, y, right: x + vw, bottom: y + vh };
    };
    const covers = (kind: 'p' | 'reel', w: number, a: number) => {
        const m = mediaRect(kind, w, a);
        // The media covers the whole box, overshooting by up to a couple of px (the bleed), never more.
        expect(m.x).toBeLessThanOrEqual(-0.5); expect(m.x).toBeGreaterThan(-3);
        expect(m.y).toBeLessThanOrEqual(-0.5); expect(m.y).toBeGreaterThan(-3);
        expect(m.right).toBeGreaterThanOrEqual(w + 0.5); expect(m.right).toBeLessThan(w + 3);
        expect(m.bottom).toBeGreaterThanOrEqual(m.c.boxH + 0.5); expect(m.bottom).toBeLessThan(m.c.boxH + 5);
        return m.c;
    };
    it('a 9:16 reel: the frame is widened so the video alone fills the box, bars and header outside', () => {
        const c = covers('reel', 252, 9 / 16);
        expect(c.boxH).toBeCloseTo(448, 0);
        expect(c.frameW).toBeGreaterThan(252 / (1.25 * 9 / 16));
        // The whole page fits in the frame (no inner scroll bar): header + media + footer.
        expect(c.frameH).toBeGreaterThan(54 + c.frameW * 1.25 + 160);
    });
    it('a reel whose picture is square or wide is drawn 9:16, never in a landscape box (owner 2026-12-12)', () => {
        // The picture is a square / social-card crop of a 9:16 video: the frame is the 9:16 one, which covers the box.
        const tall = covers('reel', 252, 9 / 16);
        expect(tall.boxH).toBeCloseTo(448, 0);
        for (const a of [1, 1200 / 630, 16 / 9]) expect(instagramCrop('reel', 252, a)).toEqual(tall);
        // a 4:5 reel keeps its shape
        expect(covers('reel', 320, 0.8).boxH).toBeCloseTo(400, 0);
    });
    it('a photo post: the photo\'s own box, past the header', () => {
        const c = covers('p', 400, 1.5);
        expect(c.boxH).toBeCloseTo(266.67, 1);
        covers('p', 391, 0.8);
        covers('reel', 180, 0.6);
    });
    it('a /p/ link whose picture is taller than any Instagram photo is a reel; vertical players stay vertical', () => {
        expect(instagramLayout('p', 361 / 640)).toBe('reel');
        expect(instagramLayout('p', 0.8)).toBe('p');
        expect(instagramLayout('p', 1.5)).toBe('p');
        expect(instagramLayout('p', null)).toBe('p');
        expect(instagramLayout('reel', 2)).toBe('reel');
        expect(verticalAspect(361 / 640)).toBeCloseTo(361 / 640);
        expect(verticalAspect(0.8)).toBeCloseTo(0.8);
        expect(verticalAspect(1)).toBeCloseTo(9 / 16);
        expect(verticalAspect(16 / 9)).toBeCloseTo(9 / 16);
        expect(verticalAspect(undefined)).toBeCloseTo(9 / 16);
        expect(verticalAspect(Number.NaN)).toBeCloseTo(9 / 16);
    });
    it('shapes: a reel keeps its cover\'s shape (9:16 unknown); a post stays in 4:5..1.91:1', () => {
        expect(instagramAspect('reel', undefined)).toBeCloseTo(9 / 16);
        expect(instagramAspect('reel', 361 / 640)).toBeCloseTo(361 / 640);
        expect(instagramAspect('reel', 1)).toBeCloseTo(9 / 16);
        expect(instagramAspect('reel', 1.91)).toBeCloseTo(9 / 16);
        expect(instagramAspect('p', undefined)).toBe(0.8);
        expect(instagramAspect('p', 0.5)).toBe(0.8);
        expect(instagramAspect('p', 3)).toBe(1.91);
        expect(instagramAspect('p', Number.NaN)).toBe(0.8);
    });
});
