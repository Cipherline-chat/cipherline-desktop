/** Contract §24: captions off at the start of a visit, `hands`, room for the app's windows, preview pictures. */
import { describe, expect, it, vi } from 'vitest';
import { MediaSlotController, HANDS_LINGER_MS, type MediaStateEvent } from './slotController';
import { parseMediaRequest } from './mediaParams';
import { createConsentStore } from './youtubeConsent';
import { PLAYER_ORIGIN, readPlayerMessage } from './youtubeProtocol';
import { createThumbLoader, FETCHES_PER_MIN } from './thumbs';

const V = 'dQw4w9WgXcQ';
const id = (n: number) => `vid${String(n).padStart(8, '0')}`;

function rig(granted = true) {
    const m = new Map<string, string>();
    const consent = createConsentStore('u1', { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); } });
    if (granted) consent.grant('srv1');
    const events: MediaStateEvent[] = [];
    let t = 1000;
    const thumbs = vi.fn(async (ids: string[]) => ids.map((x) => ({ id: x, mime: 'image/jpeg' as const, bytes: new ArrayBuffer(4) })));
    const c = new MediaSlotController({ serverId: 'srv1', consent, emit: (e) => events.push(e), now: () => t, thumbs });
    const sent: Array<{ event: string; func?: string; args?: unknown[] }> = [];
    const frame = { postMessage: (msg: string) => sent.push(JSON.parse(msg)) };
    const fromPlayer = (data: unknown) => c.onWindowMessage({ origin: PLAYER_ORIGIN, source: frame, data: JSON.stringify(data) });
    const playing = async () => {
        await c.handle('media.youtube.load', { video_id: V });
        c.attachFrame(frame);
        fromPlayer({ event: 'onReady' });
        fromPlayer({ event: 'infoDelivery', info: { playerState: 1, currentTime: 3, duration: 60 } });
    };
    return { c, events, sent, fromPlayer, playing, thumbs, tick: (ms: number) => { t += ms; } };
}
const captions = (language: string | null, list = 1) => ({ event: 'apiInfoDelivery', info: { namespaces: ['captions'], captions: { track: language ? { languageCode: language } : {}, tracklist: Array(list).fill({}) } } });
const offs = (r: ReturnType<typeof rig>) => r.sent.filter((s) => s.func === 'setOption');

describe('captions are off when a visit starts', () => {
    it('switches them off once, and leaves them to the viewer afterwards', async () => {
        const r = rig();
        await r.playing();
        r.fromPlayer(captions('en'));
        expect(offs(r)).toEqual([expect.objectContaining({ args: ['captions', 'track', {}] })]);
        r.fromPlayer(captions('en')); // the viewer turned them on: the next video shows them
        expect(offs(r)).toHaveLength(1);
    });
    it('already off: nothing to do, and captions seen later are the viewer\'s own choice', async () => {
        const r = rig();
        await r.playing();
        r.fromPlayer(captions(null));
        r.fromPlayer(captions('en'));
        expect(offs(r)).toHaveLength(0);
    });
    it('a first video without captions settles nothing', async () => {
        const r = rig();
        await r.playing();
        r.fromPlayer(captions(null, 0));
        r.fromPlayer(captions('en'));
        expect(offs(r)).toHaveLength(1);
    });
    it('reads only well formed messages', () => {
        const frame = {};
        const read = (info: unknown) => readPlayerMessage({ origin: PLAYER_ORIGIN, source: frame, data: { event: 'apiInfoDelivery', info } }, frame);
        expect(read({ namespaces: [] })).toBeNull();
        expect(read({ captions: { track: { languageCode: 7 }, tracklist: 'x' } })).toEqual({ kind: 'captions', on: false, has: false });
    });
});

describe('hands', () => {
    it('is not sent until the app asks: an older release would drop the whole event', async () => {
        const r = rig();
        r.c.watchKeys(() => true);
        await r.playing();
        expect(r.events.every((e) => !('hands' in e))).toBe(true);
    });
    it('says whether the pointer or the keyboard is on the player, a moment past leaving', async () => {
        const r = rig();
        let keys = false;
        r.c.watchKeys(() => keys);
        await r.c.handle('media.youtube.hands');
        await r.playing();
        const say = (s: number) => { r.fromPlayer({ event: 'infoDelivery', info: { playerState: s } }); return r.events.at(-1)!.hands; };
        expect(say(2)).toBe(false);
        r.c.pointer(true);
        expect(say(1)).toBe(true);
        r.c.pointer(false);
        r.tick(HANDS_LINGER_MS - 100);
        expect(say(2)).toBe(true);
        r.tick(200);
        expect(say(1)).toBe(false);
        keys = true;
        expect(say(2)).toBe(true);
    });
    it('a new speed is told at once, and what a paused player says is not lost to the rate gate', async () => {
        vi.useFakeTimers();
        const r = rig();
        await r.playing();
        r.fromPlayer({ event: 'infoDelivery', info: { playbackRate: 1.5 } });
        expect(r.events.at(-1)?.rate).toBe(1.5);
        r.fromPlayer({ event: 'infoDelivery', info: { playerState: 2 } });
        r.fromPlayer({ event: 'infoDelivery', info: { currentTime: 40 } });
        expect(r.events.at(-1)?.seconds).toBe(3);
        await vi.advanceTimersByTimeAsync(300);
        expect(r.events.at(-1)?.seconds).toBe(40);
        r.c.dispose();
        vi.useRealTimers();
    });
});

describe('room for a window of the app\'s own, and pictures', () => {
    it('makeRoom only changes the slot; the player stays', async () => {
        const r = rig();
        await r.playing();
        const key = r.c.snapshot().video!.key;
        await r.c.handle('media.youtube.makeRoom', { on: true });
        expect(r.c.snapshot()).toMatchObject({ roomy: true, video: { key } });
        await r.c.handle('media.youtube.makeRoom', { on: false });
        expect(r.c.snapshot().roomy).toBe(false);
    });
    it('keeps the height the app says it needs, also when the video closes', async () => {
        const r = rig();
        await r.playing();
        await r.c.handle('media.youtube.makeRoom', { on: false, height: 380 });
        expect(r.c.snapshot()).toMatchObject({ roomy: false, need: 380 });
        await r.c.handle('media.youtube.close');
        expect(r.c.snapshot()).toMatchObject({ roomy: false, need: 380 });
    });
    it('takes a whole number of pixels only', () => {
        expect(parseMediaRequest('media.youtube.makeRoom', { on: true, height: 300 })).toEqual({ m: 'media.youtube.makeRoom', p: { on: true, height: 300 } });
        for (const height of [-1, 4001, 1.5, '300', null]) expect(parseMediaRequest('media.youtube.makeRoom', { on: true, height })).toBeNull();
    });
    it('no pictures without the member\'s yes, and no video needs to be loaded for them', async () => {
        const no = rig(false);
        expect(await no.c.handle('media.youtube.thumbs', { ids: [V] })).toEqual([]);
        expect(no.thumbs).not.toHaveBeenCalled();
        const yes = rig();
        expect(await yes.c.handle('media.youtube.thumbs', { ids: [V, V] })).toHaveLength(1);
    });
    it.each([
        ['media.youtube.thumbs', { ids: [] }], ['media.youtube.thumbs', { ids: Array(21).fill(V) }], ['media.youtube.thumbs', { ids: ['https://x'] }],
        ['media.youtube.thumbs', { ids: [V], more: 1 }], ['media.youtube.makeRoom', { on: 1 }], ['media.youtube.hands', { on: true }],
    ])('refuses %s %j', (m, p) => { expect(parseMediaRequest(m, p)).toBeNull(); });
});

describe('preview pictures', () => {
    function loader(allowed = true) {
        let t = 0;
        const fetch = vi.fn(async (x: string) => (x === 'bad00000000' ? null : new ArrayBuffer(8)));
        const settings = { allowed };
        return { load: createThumbLoader({ allowed: () => settings.allowed, fetch, now: () => t }), fetch, settings, tick: (ms: number) => { t += ms; } };
    }
    it('fetches each once and keeps it', async () => {
        const l = loader();
        const [a, b] = await Promise.all([l.load([id(1), id(2)]), l.load([id(2)])]);
        expect(a.map((x) => x.id)).toEqual([id(1), id(2)]);
        expect(b).toHaveLength(1);
        await l.load([id(1)]);
        expect(l.fetch).toHaveBeenCalledTimes(2);
    });
    it('nothing when the member loads no pictures from links, even ones already here', async () => {
        const l = loader();
        await l.load([id(1)]);
        l.settings.allowed = false;
        expect(await l.load([id(1), id(2)])).toEqual([]);
        expect(l.fetch).toHaveBeenCalledTimes(1);
    });
    it('a video without one is left alone for a while', async () => {
        const l = loader();
        expect(await l.load(['bad00000000'])).toEqual([]);
        await l.load(['bad00000000']);
        expect(l.fetch).toHaveBeenCalledTimes(1);
        l.tick(5 * 60_000 + 1);
        await l.load(['bad00000000']);
        expect(l.fetch).toHaveBeenCalledTimes(2);
    });
    it('a rate gate: no more than so many new ones a minute', async () => {
        const l = loader();
        for (let i = 0; i < 5; i++) await l.load(Array.from({ length: 20 }, (_, n) => id(i * 20 + n)));
        expect(l.fetch).toHaveBeenCalledTimes(FETCHES_PER_MIN);
        l.tick(60_001);
        await l.load([id(99)]);
        expect(l.fetch).toHaveBeenCalledTimes(FETCHES_PER_MIN + 1);
    });
});

describe('the member’s own control of the app in their call', () => {
    const vol = (r: ReturnType<typeof rig>) => r.sent.filter((s) => s.func === 'setVolume' || s.func === 'mute' || s.func === 'unMute').map((s) => [s.func, ...(s.func === 'setVolume' ? s.args ?? [] : [])]);
    it('mutes over the app’s level and gives it back after', async () => {
        const r = rig();
        await r.playing();
        await r.c.handle('media.youtube.volume', { volume: 60 });
        r.sent.length = 0;
        r.c.setCallMix(0);
        expect(vol(r)).toEqual([['setVolume', 60], ['mute']]);
        r.sent.length = 0;
        r.c.setCallMix(0.5);
        expect(vol(r)).toEqual([['setVolume', 30], ['unMute']]);
    });
    it('a player loaded while muted starts silent; stop closes it', async () => {
        const r = rig();
        r.c.setCallMix(0);
        await r.playing();
        expect(vol(r)).toContainEqual(['mute']);
        r.c.stop();
        expect(r.c.snapshot().video).toBeNull();
    });
});
