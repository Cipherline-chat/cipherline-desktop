/**
 * The link shapes people actually paste (2026-11-28, embed-reliability):
 * share-sheet links with tracking parameters, short links, mobile hosts, the
 * redirect landings measured live. Each row: the link → what the unfurler
 * takes from it (the provider + id it asks about, or null = the generic page
 * card). The renderer's copy of these parsers is held equal by
 * provider-links.parity.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { redditRefOf, tikTokRefOf, twitchRefOf, xStatusRefOf } from './provider-links';
import { youTubeRefOf } from './providers';

describe('TikTok shapes', () => {
    it.each([
        // the web share button
        ['https://www.tiktok.com/@scout2015/video/6718335390845095173?is_from_webapp=1&sender_device=pc&web_id=7300000000000000000', { id: '6718335390845095173', handle: 'scout2015', short: false }],
        // the app's share sheet: short links (the id only after the redirect)
        ['https://vm.tiktok.com/ZMBJuCX77/', { id: null, handle: null, short: true }],
        ['https://vt.tiktok.com/ZSabc1234/', { id: null, handle: null, short: true }],
        ['https://www.tiktok.com/t/ZTabc123/', { id: null, handle: null, short: true }],
        // where a short link lands (measured live 2026-11-28: an EMPTY handle, tracking parameters)
        ['https://www.tiktok.com/@/video/7465319814823759110?_r=1&_d=secCgYIASAHKAE&u_code=e9i1lia56fmgj3&share_item_id=7465319814823759110&utm_source=short_fallback', { id: '7465319814823759110', handle: null, short: false }],
        ['https://m.tiktok.com/v/6718335390845095173.html', { id: '6718335390845095173', handle: null, short: false }],
        ['https://tiktok.com/@scout2015/video/6718335390845095173', { id: '6718335390845095173', handle: 'scout2015', short: false }],
        ['https://www.tiktok.com/embed/v2/6718335390845095173', { id: '6718335390845095173', handle: null, short: false }],
    ])('%s', (u, want) => { expect(tikTokRefOf(u)).toEqual(want); });

    it.each([
        // a photo post: TikTok's player and oEmbed take only videos (oEmbed answers 400 for /photo/, measured live): the page card.
        'https://www.tiktok.com/@scout2015/photo/6718335390845095173',
        // a LIVE, a profile, a sound, a tag: the page card
        'https://www.tiktok.com/@scout2015/live',
        'https://www.tiktok.com/@scout2015',
        'https://www.tiktok.com/music/original-sound-6718335390845095173',
        'https://www.tiktok.com/tag/cats',
        // look-alikes are other sites
        'https://www.tiktok.com.evil.example/@a/video/6718335390845095173',
        'http://www.tiktok.com/@a/video/6718335390845095173',
    ])('%s → page card', (u) => { expect(tikTokRefOf(u)).toBeNull(); });
});

describe('YouTube shapes', () => {
    it.each([
        ['https://youtu.be/jNQXAC9IVRw?si=AbCdEfGh12345678', { id: 'jNQXAC9IVRw', start: 0, short: false }],
        ['https://youtu.be/jNQXAC9IVRw?t=42', { id: 'jNQXAC9IVRw', start: 42, short: false }],
        ['https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PL1&index=2&pp=xyz', { id: 'jNQXAC9IVRw', start: 0, short: false }],
        ['https://m.youtube.com/watch?v=jNQXAC9IVRw&t=1m30s', { id: 'jNQXAC9IVRw', start: 90, short: false }],
        ['https://music.youtube.com/watch?v=jNQXAC9IVRw&feature=share', { id: 'jNQXAC9IVRw', start: 0, short: false }],
        ['https://www.youtube.com/shorts/jNQXAC9IVRw?feature=share', { id: 'jNQXAC9IVRw', start: 0, short: true }],
        ['https://www.youtube.com/live/jNQXAC9IVRw?si=x', { id: 'jNQXAC9IVRw', start: 0, short: false }],
    ])('%s', (u, want) => { expect(youTubeRefOf(u)).toEqual(want); });

    it.each([
        'https://www.youtube.com/@jawed',
        'https://www.youtube.com/playlist?list=PL1',
        'https://www.youtube.com/watch?v=short',
    ])('%s → page card', (u) => { expect(youTubeRefOf(u)).toBeNull(); });
});

describe('X, Reddit, Twitch shapes', () => {
    it('X: share links with tracking parameters; mirrors are other sites', () => {
        expect(xStatusRefOf('https://x.com/jack/status/20?s=46&t=AbCdEf')).toEqual({ id: '20', handle: 'jack' });
        expect(xStatusRefOf('https://twitter.com/jack/status/20')).toEqual({ id: '20', handle: 'jack' });
        expect(xStatusRefOf('https://fxtwitter.com/jack/status/20')).toBeNull();
        expect(xStatusRefOf('https://vxtwitter.com/jack/status/20')).toBeNull();
    });
    it('Reddit: old / new / np hosts, redd.it, the app\'s /s/ share links', () => {
        expect(redditRefOf('https://old.reddit.com/r/aww/comments/90bu6w/heat_index/?utm_source=share')).toEqual({ id: '90bu6w', sub: 'aww', share: null });
        expect(redditRefOf('https://new.reddit.com/r/aww/comments/90bu6w/')).toEqual({ id: '90bu6w', sub: 'aww', share: null });
        expect(redditRefOf('https://redd.it/90bu6w')).toEqual({ id: '90bu6w', sub: null, share: null });
        expect(redditRefOf('https://www.reddit.com/r/aww/s/AbCdEf1234')).toEqual({ id: null, sub: 'aww', share: 'AbCdEf1234' });
        // a v.redd.it link is a video FILE host, not a post: the media path (probed by its bytes) or the page card.
        expect(redditRefOf('https://v.redd.it/abc123def')).toBeNull();
    });
    it('Twitch: clips with share parameters, VODs, channels', () => {
        expect(twitchRefOf('https://clips.twitch.tv/DifficultBumblingHornetPeteZaroll-kszkMZEotS107MhR?tt_content=url')).toMatchObject({ kind: 'clip' });
        expect(twitchRefOf('https://www.twitch.tv/videos/2931745878?t=1h2m3s')).toMatchObject({ kind: 'video' });
        expect(twitchRefOf('https://m.twitch.tv/shroud')).toMatchObject({ kind: 'channel' });
    });
});
