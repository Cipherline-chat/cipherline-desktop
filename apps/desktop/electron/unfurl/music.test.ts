import { describe, expect, it } from 'vitest';
import { musicFactsFromHead, musicServiceOf, soundCloudFacts, waveFromJson, WAVE_BARS } from './music';

// Shapes measured 2026-12-12 (soundcloud.com/forss/flickermood, /forss/sets/ecclesia, open.spotify.com track);
// values trimmed, and the hydration's other entries (geo guess, ids) replaced by a stand-in.
const scPage = (entry: object) =>
    `<html><head><title>x</title></head><body><script>window.__sc_hydration = ${JSON.stringify([
        { hydratable: 'geoip', data: { country_code: 'XX', city: 'Nowhere' } },
        entry,
    ])};</script></body></html>`;

describe('music facts (sender side)', () => {
    it('knows which links have facts', () => {
        expect(musicServiceOf('https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8')).toBe('spotify');
        expect(musicServiceOf('https://www.deezer.com/track/3135556')).toBe('deezer');
        expect(musicServiceOf('https://soundcloud.com/forss/flickermood')).toBe('soundcloud');
        expect(musicServiceOf('https://soundcloud.com/forss')).toBeNull();
        expect(musicServiceOf('http://open.spotify.com/track/x')).toBeNull();
        expect(musicServiceOf('https://example.com/track')).toBeNull();
    });

    it('reads Spotify / Deezer music tags from the head', () => {
        const head = `<meta property="og:title" content="Never Gonna Give You Up"/><meta name="music:duration" content="214"/>
            <meta name="music:release_date" content="1987-11-16"/><meta name="music:album:track" content="1"/>`;
        expect(musicFactsFromHead(head)).toEqual({ duration_s: 214, released: '1987-11-16' });
        expect(musicFactsFromHead('<meta name="music:song_count" content="10"><meta name="music:release_date" content="2002">')).toEqual({ tracks: 10, released: '2002' });
        expect(musicFactsFromHead('<meta name="music:duration" content="-3">')).toBeNull();
        expect(musicFactsFromHead('<meta name="music:duration" content="1e9">')).toBeNull();
    });

    it('reads a SoundCloud track: numbers, genre, date, its waveform address; nothing else', () => {
        const f = soundCloudFacts(scPage({ hydratable: 'sound', data: {
            duration: 213886, full_duration: 213886, playback_count: 977316, likes_count: 2626, reposts_count: 414,
            genre: 'Electronic', release_date: '2003-06-02T00:00:00Z', display_date: '2007-09-22T14:45:46Z',
            waveform_url: 'https://wave.sndcdn.com/cWHNerOLlkUq_m.json', title: 'Flickermood', user_id: 1,
        } }));
        expect(f).toEqual({
            music: { duration_s: 214, plays: 977316, likes: 2626, reposts: 414, genre: 'Electronic', released: '2003-06-02' },
            waveUrl: 'https://wave.sndcdn.com/cWHNerOLlkUq_m.json',
        });
        expect(JSON.stringify(f)).not.toMatch(/Nowhere|XX/);
    });

    it('reads a SoundCloud playlist: track count and its first five tracks', () => {
        const tracks = Array.from({ length: 7 }, (_, i) => ({ title: `Track ${i + 1}`, duration: 200000 + i * 1000 }));
        const f = soundCloudFacts(scPage({ hydratable: 'playlist', data: { duration: 2384498, track_count: 10, likes_count: 3084, reposts_count: 553, genre: 'Electronic', release_date: '2012-06-12T00:00:00Z', tracks } }));
        expect(f?.music.tracks).toBe(10);
        expect(f?.music.duration_s).toBe(2384);
        expect(f?.music.list).toHaveLength(5);
        expect(f?.music.list?.[0]).toEqual({ title: 'Track 1', duration_s: 200 });
        expect(f?.music.plays).toBeUndefined();
        expect(f?.waveUrl).toBeUndefined();
    });

    it('takes a waveform only from SoundCloud\'s waveform host, in its own shape', () => {
        const at = (u: string) => soundCloudFacts(scPage({ hydratable: 'sound', data: { duration: 5000, waveform_url: u } }))?.waveUrl;
        expect(at('https://wave.sndcdn.com/abcdEF12_m.json')).toBe('https://wave.sndcdn.com/abcdEF12_m.json');
        expect(at('https://evil.example/abcd_m.json')).toBeUndefined();
        expect(at('http://wave.sndcdn.com/abcd_m.json')).toBeUndefined();
        expect(at('https://wave.sndcdn.com/../x_m.json?y=1')).toBeUndefined();
    });

    it('cleans SoundCloud words and refuses a page without the data', () => {
        const f = soundCloudFacts(scPage({ hydratable: 'sound', data: { genre: 'Deep‮ House\n', duration: 9000 } }));
        expect(f?.music.genre).toBe('Deep House');
        expect(soundCloudFacts('<html>no data</html>')).toBeNull();
        expect(soundCloudFacts('<script>window.__sc_hydration = [oops</script>')).toBeNull();
    });

    it('reduces a waveform to WAVE_BARS values 0-100', () => {
        const samples = Array.from({ length: 1800 }, (_, i) => (i < 900 ? 140 : 70));
        const w = waveFromJson(JSON.stringify({ width: 1800, height: 140, samples }))!;
        expect(w).toHaveLength(WAVE_BARS);
        expect(w[0]).toBe(100);
        expect(w[WAVE_BARS - 1]).toBe(50);
        expect(waveFromJson('{"height":140,"samples":[1,2]}')).toBeNull();
        expect(waveFromJson(JSON.stringify({ height: 140, samples: Array(200).fill('x') }))).toBeNull();
        expect(waveFromJson('nope')).toBeNull();
    });
});
