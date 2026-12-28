import { describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { Miniapps } from '@cipherline/shared';
import { MEDIA_FRAME_ORIGINS, playerFor } from './players';
import { createConsentStore } from './youtubeConsent';
import { MediaSlotController, type MediaStateEvent } from './slotController';
import { mediaPlaces } from '../stage';
import { FULLSCREEN_EMBED_ORIGINS } from '../../../electron/permission-policy';

const { parseMediaLink, isMediaKey } = Miniapps;
const PAGE = 'http://127.0.0.1:42937';

describe('pasted links name one video key', () => {
    const ok: Array<[string, string, number]> = [
        ['https://youtu.be/dQw4w9WgXcQ?t=43', 'dQw4w9WgXcQ', 43],
        ['dQw4w9WgXcQ', 'dQw4w9WgXcQ', 0],
        ['https://www.twitch.tv/videos/2931745878?t=1h2m3s', 'twitch:v2931745878', 3723],
        ['twitch.tv/SomeChannel', 'twitch:live:somechannel', 0],
        ['https://vimeo.com/76979871#t=1m5s', 'vimeo:76979871', 65],
        ['https://vimeo.com/123456789/abcdef0123', 'vimeo:123456789/abcdef0123', 0],
        ['https://player.vimeo.com/video/76979871?h=abcdef01', 'vimeo:76979871/abcdef01', 0],
        ['https://soundcloud.com/Forss/Flickermood#t=1:20', 'soundcloud:forss/flickermood', 80],
        ['https://streamable.com/moo', 'streamable:moo', 0],
        ['https://www.tiktok.com/@someone/video/6718335390845095173', 'tiktok:6718335390845095173', 0],
    ];
    it.each(ok)('%s', (url, key, start) => {
        expect(parseMediaLink(url)).toEqual({ ok: true, media: { video_id: key, start } });
        expect(isMediaKey(key)).toBe(true);
        expect(parseMediaLink(Miniapps.mediaPageUrl(key)!)).toMatchObject({ ok: true, media: { video_id: key } });
    });
    it.each([
        ['https://clips.twitch.tv/SomeClip', 'twitch_clip'],
        ['https://www.twitch.tv/name/clip/SomeClip', 'twitch_clip'],
        ['https://vm.tiktok.com/ZM123/', 'short_link'],
        ['https://on.soundcloud.com/abc', 'short_link'],
        ['https://soundcloud.com/forss/sets/soulhack', 'soundcloud_set'],
        ['https://twitch.tv/directory', 'not_a_link'],
        ['https://evil.com/watch?v=dQw4w9WgXcQ', 'not_a_link'],
        ['https://user:pw@vimeo.com/76979871', 'not_a_link'],
        ['javascript:alert(1)', 'not_a_link'],
    ])('refuses %s', (url, problem) => expect(parseMediaLink(url)).toEqual({ ok: false, problem }));
    it('a key is one of the shapes or nothing', () => {
        for (const bad of ['twitch:x', 'vimeo:12/../3', 'soundcloud:a/b/c', 'tiktok:1', 'other:abc', 'streamable:a?b']) expect(isMediaKey(bad)).toBe(false);
    });
});

describe('each site has its own player', () => {
    const keys: Record<Miniapps.MediaProvider, string> = {
        youtube: 'dQw4w9WgXcQ', twitch: 'twitch:v1', vimeo: 'vimeo:76979871', soundcloud: 'soundcloud:forss/flickermood', streamable: 'streamable:moo', tiktok: 'tiktok:6718335390845095173',
    };
    it('its frame sits on its own origin, which both desktop apps allow in the CSP', () => {
        const electron = /"frame-src ([^"]+)"/.exec(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'electron', 'main.ts'), 'utf8'))![1].split(/\s+/);
        const next = /"frame-src ([^"]+)"/.exec(fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'desktop-host', 'src', 'static_server.rs'), 'utf8'))![1].split(/\s+/);
        for (const p of Miniapps.MEDIA_PROVIDERS) {
            const origin = MEDIA_FRAME_ORIGINS[p];
            expect(new URL(playerFor(keys[p])!.src(keys[p], PAGE, 0)!).origin).toBe(origin);
            expect(electron).toContain(origin);
            expect(next).toContain(origin);
            // SoundCloud is sound only: nothing of it goes full screen.
            if (p !== 'soundcloud') expect(FULLSCREEN_EMBED_ORIGINS).toContain(origin);
        }
    });
    it('Twitch is told the page it sits in; a live channel has nothing to jump to', () => {
        expect(playerFor('twitch:v1')!.src('twitch:v1', PAGE, 3723)).toBe('https://player.twitch.tv/?parent=127.0.0.1&autoplay=true&muted=false&video=v1&time=1h2m3s');
        const live = playerFor('twitch:live:somechannel')!;
        expect(live.src('twitch:live:somechannel', PAGE, 50)).toContain('channel=somechannel');
        expect(live.seek(10)).toEqual([]);
        expect(live.read({ namespace: 'twitch-embed-player-proxy', eventName: 'UPDATE_STATE', params: { playback: 'Playing', currentTime: 99, duration: 500 } })).toEqual([{ kind: 'info', info: { state: 'playing' } }]);
    });
    it('reads what each player says, and nothing from a shape it does not know', () => {
        expect(playerFor(keys.vimeo)!.read('{"event":"playProgress","data":{"seconds":5,"duration":61}}')).toEqual([{ kind: 'info', info: { seconds: 5, duration: 61 } }]);
        expect(playerFor(keys.soundcloud)!.read('{"method":"pause","value":{"currentPosition":32000}}')).toEqual([{ kind: 'info', info: { seconds: 32, state: 'paused' } }]);
        expect(playerFor(keys.streamable)!.read('{"context":"player.js","event":"timeupdate","value":{"seconds":2,"duration":12}}')).toEqual([{ kind: 'info', info: { seconds: 2, duration: 12 } }]);
        expect(playerFor(keys.tiktok)!.read({ 'x-tiktok-player': true, type: 'onStateChange', value: 2 })).toEqual([{ kind: 'info', info: { state: 'paused' } }]);
        for (const p of Miniapps.MEDIA_PROVIDERS) for (const junk of [null, 5, 'x', '[]', {}, { type: 'play' }]) expect(playerFor(keys[p])!.read(junk)).toEqual([]);
    });
});

const backing = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };

describe('a yes is for one site', () => {
    it('YouTube stays the bare server id; another site is named', () => {
        const store = backing();
        const c = createConsentStore('u', store);
        c.grant('s1');
        expect(c.get('s1', 'twitch')).toBe('unknown');
        c.grant('s1', 'twitch');
        expect(JSON.parse(store.getItem('cipherline_miniapps_yt_consent_u')!)).toEqual({ servers: ['s1', 'twitch:s1'] });
    });

    it('nothing of a second site loads before its own yes, and its player only hears its own origin', async () => {
        const events: MediaStateEvent[] = [];
        const consent = createConsentStore('u', backing());
        consent.grant('s1');
        const slot = new MediaSlotController({ serverId: 's1', consent, emit: (e) => events.push(e) });
        await slot.handle('media.youtube.load', { video_id: keys('youtube') });
        const load = slot.handle('media.youtube.load', { video_id: 'vimeo:76979871' });
        expect(slot.snapshot()).toMatchObject({ asking: true, provider: 'vimeo', video: null });
        slot.answerConsent(true);
        await load;
        expect(slot.snapshot().video?.id).toBe('vimeo:76979871');
        const post = vi.fn();
        const frame = { postMessage: post };
        slot.attachFrame(frame);
        expect(post).toHaveBeenCalledWith('{"method":"ping"}', 'https://player.vimeo.com');
        slot.onWindowMessage({ origin: 'https://evil.example', source: frame, data: '{"event":"play"}' });
        expect(slot.snapshot().state).toBe('unstarted');
        slot.onWindowMessage({ origin: 'https://player.vimeo.com', source: frame, data: '{"event":"play","data":{"seconds":1,"duration":60}}' });
        expect(slot.snapshot().state).toBe('playing');
        await slot.handle('media.youtube.seek', { seconds: 30 });
        expect(post).toHaveBeenCalledWith('{"method":"setCurrentTime","value":30}', 'https://player.vimeo.com');
        slot.dispose();
    });

    it('"Not now" for a site takes the player away, and the party can still move on to YouTube', async () => {
        const consent = createConsentStore('u', backing());
        consent.grant('s1');
        const slot = new MediaSlotController({ serverId: 's1', consent, emit: () => undefined });
        await slot.handle('media.youtube.load', { video_id: keys('youtube') });
        const load = slot.handle('media.youtube.load', { video_id: 'twitch:v1' });
        slot.answerConsent(false);
        await expect(load).rejects.toMatchObject({ code: 'MINIAPP_NO_CONSENT' });
        expect(slot.snapshot()).toMatchObject({ consent: 'declined', provider: 'twitch', video: null });
        await slot.handle('media.youtube.load', { video_id: keys('youtube') });
        expect(slot.snapshot()).toMatchObject({ consent: 'granted', provider: 'youtube' });
        slot.dispose();
    });
});

describe('Twitch gets its smallest size wherever there is room', () => {
    const min = playerFor('twitch:v1')!.minSize!;
    it.each([[560, 700], [900, 600], [1400, 800], [760, 640]])('slot %i x %i', (width, height) => {
        for (const roomy of [false, true]) {
            const { video, app, side } = mediaPlaces(width, height, roomy, { min });
            expect(video.width).toBeGreaterThanOrEqual(min.width);
            expect(video.height).toBeGreaterThanOrEqual(min.height);
            expect(side ? width - app.left : height - app.top).toBeGreaterThanOrEqual(200);
        }
    });
    it('a small slot still leaves the app 200, and other sites are laid out as before', () => {
        expect(mediaPlaces(360, 420, false, { min }).app.top).toBe(220);
        expect(mediaPlaces(900, 600, true)).toEqual(mediaPlaces(900, 600, true, {}));
    });
});

function keys(_p: 'youtube'): string { return 'dQw4w9WgXcQ'; }
