/**
 * Music links (2026-12-08): the reader's own parse of the visible link decides the player; the frame URL is
 * built here on each service's exact origin, and that list IS the CSP frame-src. Links in the shapes the
 * services share were taken from their own share buttons / pages on 2026-12-08.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { MUSIC_FRAME_ORIGINS, musicCardText, musicFrameHeight, musicFrameSrc, readPlayerMessage, SOUNDCLOUD_SUBSCRIBE, formatPlayTime, musicNoun, musicRefOf, musicTitleFromLink, plainMusicText } from './musicLinks';
import { FULLSCREEN_EMBED_ORIGINS } from '../../../electron/permission-policy';

describe('musicRefOf: every shape each service shares', () => {
    it('Spotify', () => {
        expect(musicRefOf('https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8?si=abc123')).toEqual({ provider: 'spotify', kind: 'track', id: '4PTG3Z6ehGkBFwjybzWkR8' });
        expect(musicRefOf('https://open.spotify.com/intl-de/album/6N9PS4QXF1D0OWPk0Sxtb4')).toEqual({ provider: 'spotify', kind: 'album', id: '6N9PS4QXF1D0OWPk0Sxtb4' });
        expect(musicRefOf('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M')?.kind).toBe('playlist');
        expect(musicRefOf('https://open.spotify.com/episode/512ojhOuo1ktJprKbVcKyQ')?.kind).toBe('episode');
        expect(musicRefOf('https://open.spotify.com/show/2MAi0BvDc6GTFvKFPXnkCL')?.kind).toBe('show');
        expect(musicRefOf('https://open.spotify.com/artist/0gxyHStUsqpMadRV0Di1Qt')?.kind).toBe('artist');
        expect(musicRefOf('https://open.spotify.com/embed/track/4PTG3Z6ehGkBFwjybzWkR8')?.id).toBe('4PTG3Z6ehGkBFwjybzWkR8');
    });
    it('SoundCloud', () => {
        expect(musicRefOf('https://soundcloud.com/forss/flickermood')).toEqual({ provider: 'soundcloud', kind: 'track', id: 'forss/flickermood' });
        expect(musicRefOf('https://m.soundcloud.com/Forss/Flickermood?utm_source=clipboard')).toEqual({ provider: 'soundcloud', kind: 'track', id: 'forss/Flickermood' });
        expect(musicRefOf('https://soundcloud.com/forss/sets/soulhack')).toEqual({ provider: 'soundcloud', kind: 'playlist', id: 'forss/sets/soulhack' });
        expect(musicRefOf('https://soundcloud.com/forss/flickermood/s-AbCdEf123')).toEqual({ provider: 'soundcloud', kind: 'track', id: 'forss/flickermood/s-AbCdEf123' });
        expect(musicRefOf('https://soundcloud.com/forss')).toEqual({ provider: 'soundcloud', kind: 'profile', id: 'forss' });
    });
    it('Apple Music', () => {
        expect(musicRefOf('https://music.apple.com/us/album/whenever-you-need-somebody/1559523357')).toEqual({ provider: 'applemusic', kind: 'album', id: 'us/album/whenever-you-need-somebody/1559523357' });
        expect(musicRefOf('https://music.apple.com/us/album/never-gonna-give-you-up/1559523357?i=1559523359')).toEqual({ provider: 'applemusic', kind: 'track', id: 'us/album/never-gonna-give-you-up/1559523357?i=1559523359' });
        expect(musicRefOf('https://music.apple.com/gb/song/never-gonna-give-you-up/1559523359')?.kind).toBe('track');
        expect(musicRefOf('https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb')?.kind).toBe('playlist');
        expect(musicRefOf('https://music.apple.com/us/album/1559523357')?.id).toBe('us/album/_/1559523357');
    });
    it('Bandcamp, Deezer, TIDAL', () => {
        expect(musicRefOf('https://c418.bandcamp.com/album/minecraft-volume-alpha')).toEqual({ provider: 'bandcamp', kind: 'album', id: 'c418.bandcamp.com/album/minecraft-volume-alpha' });
        expect(musicRefOf('https://c418.bandcamp.com/track/sweden?from=embed')?.kind).toBe('track');
        expect(musicRefOf('https://www.deezer.com/track/3135556')).toEqual({ provider: 'deezer', kind: 'track', id: '3135556' });
        expect(musicRefOf('https://www.deezer.com/en/album/302127')).toEqual({ provider: 'deezer', kind: 'album', id: '302127' });
        expect(musicRefOf('https://tidal.com/browse/track/1781887')).toEqual({ provider: 'tidal', kind: 'track', id: '1781887' });
        expect(musicRefOf('https://tidal.com/track/1781887/u')).toBeNull();
        expect(musicRefOf('https://listen.tidal.com/album/1781800')).toEqual({ provider: 'tidal', kind: 'album', id: '1781800' });
        expect(musicRefOf('https://tidal.com/browse/album/1781800/track/1781887')).toEqual({ provider: 'tidal', kind: 'track', id: '1781887' });
        expect(musicRefOf('https://tidal.com/playlist/0b4d0a0c-1111-4a2b-9c3d-123456789abc')?.kind).toBe('playlist');
    });
    it('POSITIVE CONTROL: look-alikes, app pages, short links and bad ids are not music', () => {
        for (const u of [
            'http://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8',          // not https
            'https://open.spotify.com.evil.example/track/4PTG3Z6ehGkBFwjybzWkR8',
            'https://open.spotify.com/track/4PTG3Z6ehGk',                     // short id
            'https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8/extra',
            'https://open.spotify.com/user/someone',
            'https://spotify.link/AbCdEf',                                     // short link: target unknown
            'https://open.spotify.com:8443/track/4PTG3Z6ehGkBFwjybzWkR8',
            'https://user:pw@open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8',
            'https://soundcloud.com/discover',
            'https://soundcloud.com/forss/likes',
            'https://soundcloud.com/forss/flickermood/comments',
            'https://on.soundcloud.com/abc123',
            'https://soundcloud.com/forss/flicker%20mood',
            'https://music.apple.com/us/artist/rick-astley/669771',
            'https://music.apple.com/us/album/x/1559523357?i=abc',
            'https://music.apple.com/us/album/x/abc',
            'https://bandcamp.com/album/x',
            'https://daily.bandcamp.com/album/x',
            'https://c418.bandcamp.com/',
            'https://c418.bandcamp.com/music',
            'https://www.deezer.com/profile/123',
            'https://deezer.page.link/abc',
            'https://tidal.com/browse/artist/123',
            'https://tidal.com/playlist/not-a-uuid',
            'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            'javascript:alert(1)',
        ]) expect(musicRefOf(u), u).toBeNull();
    });
});

describe('musicFrameSrc: built here, on each service’s own player origin', () => {
    it('one player per service, from the parse', () => {
        const f = (u: string, o = {}) => musicFrameSrc(musicRefOf(u)!, o);
        expect(f('https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8')).toBe('https://open.spotify.com/embed/track/4PTG3Z6ehGkBFwjybzWkR8?theme=0');
        expect(f('https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8', { scheme: 'light' })).toBe('https://open.spotify.com/embed/track/4PTG3Z6ehGkBFwjybzWkR8?theme=1');
        const sc = new URL(f('https://soundcloud.com/forss/flickermood')!);
        expect(sc.origin).toBe('https://w.soundcloud.com');
        expect(sc.searchParams.get('url')).toBe('https://soundcloud.com/forss/flickermood');
        expect(sc.searchParams.get('visual')).toBe('false');
        expect(sc.searchParams.get('show_artwork')).toBe('false'); // the card shows the cover
        expect(sc.searchParams.get('color')).toBe('#ff5500'); // no accent given: SoundCloud's own
        expect(new URL(f('https://soundcloud.com/forss/flickermood', { accent: '#2DD4BF' })!).searchParams.get('color')).toBe('#2dd4bf');
        // POSITIVE CONTROL: anything but #rrggbb is not passed on
        expect(new URL(f('https://soundcloud.com/forss/flickermood', { accent: 'red&url=https://evil' })!).searchParams.get('color')).toBe('#ff5500');
        expect(f('https://music.apple.com/us/album/never-gonna-give-you-up/1559523357?i=1559523359')).toBe('https://embed.music.apple.com/us/album/never-gonna-give-you-up/1559523357?theme=dark&i=1559523359');
        expect(f('https://music.apple.com/us/album/1559523357')).toBe('https://embed.music.apple.com/us/album/x/1559523357?theme=dark');
        expect(f('https://www.deezer.com/track/3135556', { scheme: 'light' })).toBe('https://widget.deezer.com/widget/light/track/3135556?autoplay=true');
        expect(f('https://tidal.com/browse/track/1781887')).toBe('https://embed.tidal.com/tracks/1781887');
        expect(f('https://listen.tidal.com/album/1781800')).toBe('https://embed.tidal.com/albums/1781800');
        const bc = musicRefOf('https://c418.bandcamp.com/track/sweden')!;
        expect(musicFrameSrc(bc)).toBeNull(); // no id yet: nothing to frame
        expect(musicFrameSrc(bc, { bandcamp: { kind: 'track', id: '890894942' } })).toBe('https://bandcamp.com/EmbeddedPlayer/v=2/track=890894942/size=large/bgcol=333333/linkcol=0f91ff/tracklist=false/artwork=none/transparent=true/');
    });
    it('POSITIVE CONTROL: a forged ref or Bandcamp id builds nothing', () => {
        expect(musicFrameSrc({ provider: 'spotify', kind: 'track', id: '../../evil' })).toBeNull();
        expect(musicFrameSrc({ provider: 'spotify', kind: 'user' as 'track', id: '4PTG3Z6ehGkBFwjybzWkR8' })).toBeNull();
        expect(musicFrameSrc({ provider: 'soundcloud', kind: 'track', id: 'a/b?x=https://evil' })).toBeNull();
        expect(musicFrameSrc({ provider: 'applemusic', kind: 'album', id: 'us/album/x/1@evil.example' })).toBeNull();
        expect(musicFrameSrc({ provider: 'deezer', kind: 'track', id: '1/../../x' })).toBeNull();
        expect(musicFrameSrc({ provider: 'tidal', kind: 'artist', id: '1' })).toBeNull();
        const bc = musicRefOf('https://c418.bandcamp.com/track/sweden')!;
        expect(musicFrameSrc(bc, { bandcamp: { kind: 'track', id: '1/evil' } })).toBeNull();
        expect(musicFrameSrc(bc, { bandcamp: { kind: 'video' as 'track', id: '1' } })).toBeNull();
        expect(musicFrameSrc({ provider: 'vimeo' as 'spotify', kind: 'track', id: '4PTG3Z6ehGkBFwjybzWkR8' })).toBeNull();
    });
    it('the allowlist IS the CSP frame-src (exact origins, no wildcard); audio players get no fullscreen', () => {
        const main = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'electron', 'main.ts'), 'utf8');
        const frameSrc = /"frame-src ([^"]+)"/.exec(main)![1].split(/\s+/);
        // YouTube Music uses YouTube's own player origin (already allowed for every YouTube link).
        const { youtubemusic, ...audioOnly } = MUSIC_FRAME_ORIGINS;
        for (const o of youtubemusic) expect(frameSrc).toContain(o);
        const all = Object.values(audioOnly).flat();
        for (const o of all) {
            expect(frameSrc).toContain(o);
            expect(FULLSCREEN_EMBED_ORIGINS).not.toContain(o);
        }
        expect(frameSrc.filter((s) => /spotify|soundcloud|apple|bandcamp|deezer|tidal/.test(s)).sort()).toEqual([...all].sort());
        expect(frameSrc.some((s) => s.includes('*') && /spotify|soundcloud|apple|bandcamp|deezer|tidal/.test(s))).toBe(false);
    });
    it('a single track is the compact player, a list the tall one', () => {
        expect(musicFrameHeight(musicRefOf('https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8')!)).toBe(80);
        expect(musicFrameHeight(musicRefOf('https://open.spotify.com/album/6N9PS4QXF1D0OWPk0Sxtb4')!)).toBe(352);
        expect(musicFrameHeight(musicRefOf('https://soundcloud.com/forss/flickermood')!)).toBe(20);
        expect(musicFrameHeight(musicRefOf('https://tidal.com/browse/track/1781887')!)).toBe(120);
    });
});

describe('card words', () => {
    it("each service's page title and description (live 2026-12-08) become a title and an artist line", () => {
        const t = (u: string, title: string, d?: string) => musicCardText(musicRefOf(u)!, title, d);
        expect(t('https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8', 'Never Gonna Give You Up', 'Rick Astley · Whenever You Need Somebody · Song · 1987'))
            .toEqual({ title: 'Never Gonna Give You Up', subtitle: 'Rick Astley · Whenever You Need Somebody · Song · 1987' });
        expect(t('https://open.spotify.com/album/6N9PS4QXF1D0OWPk0Sxtb4', 'Listen to Whenever You Need Somebody - Album by Rick Astley | Spotify', 'Rick Astley · Album · 1987 · 10 songs'))
            .toEqual({ title: 'Whenever You Need Somebody', subtitle: 'Rick Astley · Album · 1987 · 10 songs' });
        expect(t('https://music.apple.com/us/album/x/1559523357', '3 Originals by Rick Astley on Apple Music', 'Album · 2002 · 31 Songs'))
            .toEqual({ title: '3 Originals', subtitle: 'Rick Astley · Album · 2002 · 31 Songs' });
        expect(t('https://c418.bandcamp.com/album/minecraft-volume-alpha', 'Minecraft - Volume Alpha, by C418', '24 track album'))
            .toEqual({ title: 'Minecraft - Volume Alpha', subtitle: 'C418 · 24 track album' });
        expect(t('https://www.deezer.com/track/3135556', 'Harder, Better, Faster, Stronger', 'Daft Punk - song - 2001'))
            .toEqual({ title: 'Harder, Better, Faster, Stronger', subtitle: 'Daft Punk · song · 2001' });
        expect(t('https://tidal.com/browse/track/1781887', 'Michael Jackson - Billie Jean', 'Listen to Billie Jean on TIDAL'))
            .toEqual({ title: 'Billie Jean', subtitle: 'Michael Jackson' });
        expect(t('https://soundcloud.com/forss/flickermood', 'Flickermood', 'From the Soulhack album,&nbsp;recently featured in this ad <a href="https://x.example/">https://x.example/</a>'))
            .toEqual({ title: 'Flickermood', subtitle: 'From the Soulhack album, recently featured in this ad https://x.example/' });
    });
    it('plain text only: tags go, entities decode, nothing executable survives', () => {
        expect(plainMusicText('<img src=x onerror=alert(1)>Hi &amp; bye &#x1F3B5;')).toBe('Hi & bye \u{1F3B5}');
        expect(plainMusicText('&lt;script&gt;')).toBe('<script>');
        expect(plainMusicText('   ')).toBeUndefined();
    });
    it('a link alone still names what it is', () => {
        expect(musicNoun(musicRefOf('https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8')!)).toBe('Spotify track');
        expect(musicNoun(musicRefOf('https://www.deezer.com/track/3135556')!)).toBe('Deezer song');
        expect(musicTitleFromLink(musicRefOf('https://soundcloud.com/forss/flickermood')!)).toEqual({ title: 'flickermood', author: 'forss' });
        expect(musicTitleFromLink(musicRefOf('https://c418.bandcamp.com/album/minecraft-volume-alpha')!)).toEqual({ title: 'minecraft volume alpha', author: 'c418' });
        expect(musicTitleFromLink(musicRefOf('https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8')!)).toEqual({});
    });
});

describe('readPlayerMessage: what a player reports, for display only', () => {
    it('Spotify playback_update (ms → s), started', () => {
        expect(readPlayerMessage('spotify', { type: 'playback_update', payload: { isPaused: false, isBuffering: false, position: 4800, duration: 30000 } }))
            .toEqual({ playing: true, pos: 4.8, dur: 30 });
        expect(readPlayerMessage('spotify', { type: 'playback_update', payload: { isPaused: true, position: 0, duration: 30000 } })!.playing).toBe(false);
        expect(readPlayerMessage('spotify', { type: 'playback_started', payload: {} })).toEqual({ playing: true });
        expect(readPlayerMessage('spotify', { type: 'ready' })).toEqual({ ready: true });
    });
    it('SoundCloud widget events (JSON strings)', () => {
        expect(readPlayerMessage('soundcloud', JSON.stringify({ widgetId: 'w', method: 'ready', value: null }))).toEqual({ ready: true });
        expect(readPlayerMessage('soundcloud', JSON.stringify({ method: 'playProgress', value: { currentPosition: 7300, relativePosition: 0.03 } }))).toEqual({ pos: 7.3 });
        expect(readPlayerMessage('soundcloud', JSON.stringify({ method: 'isPaused', value: true }))).toEqual({ playing: false });
        expect(readPlayerMessage('soundcloud', JSON.stringify({ method: 'isPaused', value: 'no' }))).toBeNull();
        expect(readPlayerMessage('soundcloud', JSON.stringify({ method: 'getDuration', value: 213000 }))).toEqual({ dur: 213 });
        expect(readPlayerMessage('soundcloud', JSON.stringify({ method: 'pause', value: null }))).toEqual({ playing: false });
        expect(SOUNDCLOUD_SUBSCRIBE.map((m) => JSON.parse(m).value ?? JSON.parse(m).method)).toEqual(['play', 'pause', 'finish', 'playProgress', 'getDuration', 'isPaused']);
    });
    it('POSITIVE CONTROL: junk, wrong types, absurd numbers and other services are ignored', () => {
        expect(readPlayerMessage('spotify', 'not json')).toBeNull();
        expect(readPlayerMessage('spotify', { type: 'playback_update', payload: { isPaused: 'no' } })).toBeNull();
        expect(readPlayerMessage('spotify', { type: 'playback_update', payload: { isPaused: false, position: -5, duration: 1e15 } })).toEqual({ playing: true, pos: undefined, dur: undefined });
        expect(readPlayerMessage('soundcloud', 'x'.repeat(5000))).toBeNull();
        expect(readPlayerMessage('soundcloud', JSON.stringify({ method: 'eval', value: 'alert(1)' }))).toBeNull();
        expect(readPlayerMessage('deezer', { type: 'playback_update', payload: { isPaused: false } })).toBeNull();
    });
    it('formatPlayTime', () => {
        expect(formatPlayTime(7.9)).toBe('0:07');
        expect(formatPlayTime(213)).toBe('3:33');
        expect(formatPlayTime(3725)).toBe('1:02:05');
    });
});
