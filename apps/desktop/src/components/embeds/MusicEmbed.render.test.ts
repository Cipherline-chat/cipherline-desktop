// @vitest-environment jsdom
/**
 * Music embeds on the RECEIVER, mounted for real (2026-12-08):
 *   - the card draws from the message (sender's cover + words) or the link alone: no window.fetch, no XHR,
 *     no main-process call, no iframe before play;
 *   - play mounts the service's own player, built here from the visible link, on its exact origin;
 *   - Bandcamp asks main for its id only on play; a failed read shows an error, no frame;
 *   - one player at a time: another embed claiming the scope unmounts the frame;
 *   - POSITIVE CONTROL: a look-alike link (not music) draws the ordinary card, never a player.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { LinkEmbed } from '@cipherline/shared';

vi.hoisted(() => {
    const w = globalThis as unknown as { window?: { matchMedia?: unknown } };
    if (w.window && typeof w.window.matchMedia !== 'function') {
        w.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    }
});
const show = vi.hoisted(() => ({ on: true }));
vi.mock('../../hooks/usePrivacySettings', () => ({
    usePrivacySettings: () => ({ settings: { imageAutoLoad: 'known' } }),
    useShowEmbeds: () => show.on,
}));
vi.mock('../../utils/attachmentDownload', () => ({ downloadEncryptedAttachment: async () => { throw new Error('no attachment thumbs in this test'); } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ token: 't' }) }));
const opened = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock('../../utils/openExternalLink', () => ({ openExternalLink: (u: string) => { opened.urls.push(u); } }));

import { SenderEmbed } from './SenderEmbed';
import { MessageEmbed } from './MessageEmbed';
import { waveBars } from '../../utils/linkEmbeds/musicLinks';
import { EmbedPlaybackContext, PlaybackScope } from './embedPlayback';
import { bytesToBase64 } from '../../utils/linkEmbeds/thumb';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement;
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, ...new Array(40).fill(7)]);
const pic = (w: number, hh: number) => ({ mime: 'image/webp' as const, width: w, height: hh, inline_b64: bytesToBase64(WEBP) });

let root: Root | null = null;
let host: HTMLDivElement;
let api: Record<string, ReturnType<typeof vi.fn>>;
let netFetch: ReturnType<typeof vi.fn>;
let xhrOpen: ReturnType<typeof vi.fn>;
let scope: PlaybackScope;

beforeEach(() => {
    show.on = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    api = {
        fetchBinary: vi.fn(async () => { throw new Error('must not be called'); }),
        youtubeOEmbed: vi.fn(async () => null),
        unfurlLink: vi.fn(async () => ({ ok: false, reason: 'failed' })),
        bandcampPlayer: vi.fn(async () => ({ kind: 'track', id: '890894942' })),
    };
    (window as unknown as { electronAPI: unknown }).electronAPI = api;
    netFetch = vi.fn(async () => { throw new Error('no network in this test'); });
    (window as unknown as { fetch: unknown }).fetch = netFetch;
    xhrOpen = vi.fn();
    (window as unknown as { XMLHttpRequest: unknown }).XMLHttpRequest = class { open = xhrOpen; send() {} setRequestHeader() {} };
    opened.urls = [];
});
afterEach(() => { act(() => root?.unmount()); root = null; host.remove(); });

function render(nodes: React.ReactNode[]) {
    scope = new PlaybackScope();
    act(() => { root!.render(h(EmbedPlaybackContext.Provider, { value: scope }, ...nodes)); });
}
const noRequests = () => {
    expect(netFetch).not.toHaveBeenCalled();
    expect(xhrOpen).not.toHaveBeenCalled();
    for (const [name, fn] of Object.entries(api)) expect(fn, name).not.toHaveBeenCalled();
    expect(host.querySelector('iframe')).toBeNull();
};
const click = (el: Element | null) => act(() => { (el as HTMLElement).click(); });
const card = (p: string) => host.querySelector(`[data-embed="music"][data-music-provider="${p}"]`) as HTMLElement;

const SPOTIFY: LinkEmbed = {
    url: 'https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8', kind: 'card', site: 'Spotify',
    title: 'Never Gonna Give You Up', description: 'Rick Astley · Whenever You Need Somebody · Song · 1987', thumb: pic(640, 640),
};
const SOUNDCLOUD: LinkEmbed = {
    url: 'https://soundcloud.com/forss/flickermood', kind: 'card', site: 'SoundCloud', title: 'Flickermood',
    description: 'From the Soulhack album,&nbsp;recently <a href="https://x.example/">featured</a>', thumb: pic(500, 500),
};
const BANDCAMP: LinkEmbed = {
    url: 'https://c418.bandcamp.com/track/sweden', kind: 'card', site: 'C418', title: 'Sweden, by C418', thumb: pic(700, 700),
};

describe('music cards draw from the message alone', () => {
    it('sender previews: cover, words, Play; zero requests and no frame before play', async () => {
        render([SPOTIFY, SOUNDCLOUD, BANDCAMP].map((e, i) => h(SenderEmbed, { key: i, embed: e })));
        await flush();
        const sp = card('spotify');
        expect(sp.querySelector('.cl-se-title')!.textContent).toBe('Never Gonna Give You Up');
        expect(sp.querySelector('.cl-mu-sub')!.textContent).toBe('Rick Astley · Whenever You Need Somebody · Song · 1987');
        expect(sp.querySelector('.cl-mu-cover img')).not.toBeNull();
        expect(sp.querySelector('.cl-mu-play')!.getAttribute('aria-label')).toMatch(/^Play preview: /);
        // SoundCloud's description is plain text: its HTML is gone, its entity decoded.
        expect(card('soundcloud').querySelector('.cl-mu-sub')!.textContent).toBe('From the Soulhack album, recently featured');
        expect(card('soundcloud').querySelector('.cl-mu-sub a')).toBeNull();
        expect(card('soundcloud').querySelector('.cl-mu-play')!.getAttribute('aria-label')).toMatch(/^Play: /);
        expect(card('bandcamp').querySelector('.cl-se-title')!.textContent).toBe('Sweden');
        expect(card('bandcamp').querySelector('.cl-mu-sub')!.textContent).toBe('C418');
        noRequests();
    });

    it('no sender preview: the card from the link alone, still no request', async () => {
        render([h(MessageEmbed, { key: 1, url: 'https://open.spotify.com/album/6N9PS4QXF1D0OWPk0Sxtb4' }), h(MessageEmbed, { key: 2, url: 'https://soundcloud.com/forss/flickermood' })]);
        await flush();
        expect(card('spotify').querySelector('.cl-se-title')!.textContent).toBe('Spotify album');
        expect(card('spotify').querySelector('.cl-mu-cover--none')).not.toBeNull();
        expect(card('soundcloud').querySelector('.cl-se-title')!.textContent).toBe('flickermood');
        expect(card('soundcloud').querySelector('.cl-mu-sub')!.textContent).toBe('forss');
        noRequests();
    });

    it('"Show embeds" off: nothing at all', async () => {
        show.on = false;
        render([h(SenderEmbed, { key: 1, embed: SPOTIFY }), h(MessageEmbed, { key: 2, url: 'https://soundcloud.com/forss/flickermood' })]);
        await flush();
        expect(host.querySelector('[data-embed]')).toBeNull();
        noRequests();
    });

    it('POSITIVE CONTROL: a look-alike host is the ordinary web card, never a player', async () => {
        render([h(SenderEmbed, { key: 1, embed: { ...SPOTIFY, url: 'https://open.spotify.com.evil.example/track/4PTG3Z6ehGkBFwjybzWkR8' } })]);
        await flush();
        expect(host.querySelector('[data-embed="music"]')).toBeNull();
        expect(host.querySelector('[data-embed="web"]')).not.toBeNull();
    });
});

describe('play', () => {
    it("mounts the service's own player on its exact origin; close unmounts it", async () => {
        render([h(SenderEmbed, { key: 1, embed: SPOTIFY })]);
        await flush();
        click(card('spotify').querySelector('.cl-mu-play'));
        await flush();
        const f = host.querySelector('iframe')!;
        expect(f.getAttribute('src')).toBe('https://open.spotify.com/embed/track/4PTG3Z6ehGkBFwjybzWkR8?theme=0');
        expect(f.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation');
        expect(f.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');
        expect((f.parentElement as HTMLElement).style.height).toBe('80px');
        // our card stays around the player: cover, title and the site, with Open and Close
        const c = card('spotify');
        expect(c.querySelector('.cl-mu-row .cl-se-title')!.textContent).toBe('Never Gonna Give You Up');
        expect(c.querySelector('.cl-mu-chip')!.textContent).toContain('Spotify');
        // Spotify's own controls are in its bar now: no second Play button of ours
        expect(c.querySelector('.cl-mu-play')).toBeNull();
        expect(c.querySelector('.cl-mu-deck iframe')).toBe(f);
        expect(c.querySelector('.cl-mu-deck')!.getAttribute('data-loaded')).toBeNull(); // placeholder until the page loads
        f.dispatchEvent(new Event('load'));
        await flush();
        expect(c.querySelector('.cl-mu-deck')!.getAttribute('data-loaded')).toBe('true');
        expect(netFetch).not.toHaveBeenCalled();
        click(host.querySelector('.cl-mu-close'));
        expect(host.querySelector('iframe')).toBeNull();
        expect(card('spotify').querySelector('.cl-mu-play')).not.toBeNull();
    });

    it("shows what the player reports (Playing, time, progress), only from its own frame and origin", async () => {
        render([h(SenderEmbed, { key: 1, embed: SPOTIFY })]);
        await flush();
        click(card('spotify').querySelector('.cl-mu-play'));
        await flush();
        const f = host.querySelector('iframe')!;
        const update = { type: 'playback_update', payload: { isPaused: false, isBuffering: false, position: 5000, duration: 30000 } };
        // POSITIVE CONTROL: the same message from the wrong origin, or not from our frame, changes nothing
        window.dispatchEvent(new MessageEvent('message', { data: update, origin: 'https://evil.example', source: f.contentWindow }));
        window.dispatchEvent(new MessageEvent('message', { data: update, origin: 'https://open.spotify.com', source: window }));
        await flush();
        expect(card('spotify').querySelector('.cl-mu-state')).toBeNull();
        window.dispatchEvent(new MessageEvent('message', { data: update, origin: 'https://open.spotify.com', source: f.contentWindow }));
        await flush();
        expect(card('spotify').querySelector('.cl-mu-state')!.getAttribute('data-state')).toBe('playing');
        expect(card('spotify').querySelector('.cl-mu-time')!.textContent).toBe('0:05 / 0:30');
        window.dispatchEvent(new MessageEvent('message', { data: { ...update, payload: { ...update.payload, isPaused: true } }, origin: 'https://open.spotify.com', source: f.contentWindow }));
        await flush();
        expect(card('spotify').querySelector('.cl-mu-state')!.getAttribute('data-state')).toBe('paused');
    });

    it('one player at a time: the second play unmounts the first', async () => {
        render([h(SenderEmbed, { key: 1, embed: SPOTIFY }), h(SenderEmbed, { key: 2, embed: SOUNDCLOUD })]);
        await flush();
        click(card('spotify').querySelector('.cl-mu-play'));
        click(card('soundcloud').querySelector('.cl-mu-play'));
        await flush();
        const frames = host.querySelectorAll('iframe');
        expect(frames.length).toBe(1);
        expect(new URL(frames[0].getAttribute('src')!).origin).toBe('https://w.soundcloud.com');
    });

    it('Bandcamp: main reads the id only on play; then its player', async () => {
        render([h(SenderEmbed, { key: 1, embed: BANDCAMP })]);
        await flush();
        expect(api.bandcampPlayer).not.toHaveBeenCalled();
        click(card('bandcamp').querySelector('.cl-mu-play'));
        await flush();
        expect(api.bandcampPlayer).toHaveBeenCalledWith('https://c418.bandcamp.com/track/sweden');
        expect(host.querySelector('iframe')!.getAttribute('src')).toMatch(/^https:\/\/bandcamp\.com\/EmbeddedPlayer\/v=2\/track=890894942\//);
    });

    it('Bandcamp read fails: an error and Open, no frame; pressing Play asks again', async () => {
        api.bandcampPlayer.mockResolvedValue(null);
        render([h(SenderEmbed, { key: 1, embed: BANDCAMP })]);
        await flush();
        click(card('bandcamp').querySelector('.cl-mu-play'));
        await flush();
        expect(host.querySelector('iframe')).toBeNull();
        expect(card('bandcamp').querySelector('.cl-mu-err')!.textContent).toMatch(/can.t open here/);
        api.bandcampPlayer.mockResolvedValue({ kind: 'track', id: '890894942' });
        click(card('bandcamp').querySelector('.cl-mu-play'));
        await flush();
        expect(api.bandcampPlayer).toHaveBeenCalledTimes(2);
        expect(host.querySelector('iframe')).not.toBeNull();
    });
});

// ── redesign 2026-12-12 ───────────────────────────────────────────────────
const SC_RICH: LinkEmbed = {
    ...SOUNDCLOUD, description: 'Forss',
    music: { duration_s: 214, plays: 977316, likes: 2626, reposts: 414, genre: 'Electronic', released: '2003-06-02', wave: Array.from({ length: 96 }, (_, i) => 40 + (i % 9) * 6) },
};
const scFrame = () => host.querySelector('.cl-mu-engine iframe') as HTMLIFrameElement;
const fromSc = (data: unknown, f: HTMLIFrameElement) => window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data), origin: 'https://w.soundcloud.com', source: f.contentWindow }));

describe('the card carries the sender\'s music facts (no request)', () => {
    it('Stage: stats and the waveform from the message', async () => {
        render([h(SenderEmbed, { key: 1, embed: SC_RICH, layout: 'expanded' })]);
        await flush();
        const c = card('soundcloud');
        expect(c.getAttribute('data-layout')).toBe('stage');
        expect(c.querySelector('.cl-mu-stats')!.textContent).toMatch(/3:34.*977.*2\.6.*414.*Electronic/);
        expect(c.querySelectorAll('.cl-mu-wave i').length).toBe(72);
        expect(c.querySelector('.cl-mu-time')!.textContent).toBe('3:34');
        expect(c.querySelector('.cl-mu-chip svg')).not.toBeNull(); // SoundCloud's mark
        noRequests();
    });
    it('Strip (compact embeds): one row, Play on the cover, the waveform below', async () => {
        render([h(SenderEmbed, { key: 1, embed: SC_RICH, layout: 'compact' })]);
        await flush();
        const c = card('soundcloud');
        expect(c.getAttribute('data-layout')).toBe('strip');
        expect(c.querySelector('.cl-mu-cover .cl-mu-play')).not.toBeNull();
        expect(c.querySelectorAll('.cl-mu-wave i').length).toBe(96);
        noRequests();
    });
    it('a message without facts still draws (older sender)', async () => {
        render([h(SenderEmbed, { key: 1, embed: SOUNDCLOUD })]);
        await flush();
        expect(card('soundcloud').querySelector('.cl-mu-wave')).toBeNull();
        expect(card('soundcloud').querySelector('.cl-mu-line')).not.toBeNull();
    });
});

describe('SoundCloud plays on our own controls', () => {
    it('its player runs out of sight; ours plays, pauses and seeks it through the Widget API, only on its origin', async () => {
        render([h(SenderEmbed, { key: 1, embed: SC_RICH, layout: 'expanded' })]);
        await flush();
        click(card('soundcloud').querySelector('.cl-mu-play'));
        await flush();
        const f = scFrame();
        expect(f).not.toBeNull();
        expect(f.getAttribute('aria-hidden')).toBe('true');
        expect(new URL(f.src).origin).toBe('https://w.soundcloud.com');
        expect(card('soundcloud').querySelector('.cl-mu-credit')!.textContent).toMatch(/Streams from SoundCloud.*Listen on SoundCloud/);
        const sent: string[] = [];
        const post = vi.fn((m: string, o: string) => { expect(o).toBe('https://w.soundcloud.com'); sent.push(m); });
        Object.defineProperty(f.contentWindow!, 'postMessage', { value: post, configurable: true });
        // POSITIVE CONTROL: "ready" from another origin is ignored
        window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ method: 'ready' }), origin: 'https://evil.example', source: f.contentWindow }));
        expect(sent).toEqual([]);
        fromSc({ method: 'ready' }, f);
        expect(sent.some((m) => m.includes('playProgress'))).toBe(true);
        fromSc({ method: 'play' }, f);
        fromSc({ method: 'playProgress', value: { currentPosition: 97000 } }, f);
        await flush();
        expect(card('soundcloud').querySelector('.cl-mu-time')!.textContent).toBe('1:37 / 3:34');
        expect(card('soundcloud').querySelectorAll('.cl-mu-wave i.on').length).toBeGreaterThan(25);
        // pause through our button
        sent.length = 0;
        click(card('soundcloud').querySelector('.cl-mu-play'));
        expect(sent).toEqual([JSON.stringify({ method: 'pause' })]);
        // seek: a click at 50% of the waveform
        sent.length = 0;
        const wave = card('soundcloud').querySelector('.cl-mu-wave') as HTMLElement;
        wave.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, height: 40, right: 200, bottom: 40, x: 0, y: 0, toJSON() {} });
        act(() => { wave.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 100 })); });
        expect(sent).toEqual([JSON.stringify({ method: 'seekTo', value: 107000 })]);
        // SoundCloud reports the new position after a seek while paused: the button must stay on Play
        fromSc({ method: 'pause' }, f);
        fromSc({ method: 'playProgress', value: { currentPosition: 107000 } }, f);
        await flush();
        expect(card('soundcloud').querySelector('.cl-mu-play')!.getAttribute('aria-label')).toMatch(/^Play: /);
        sent.length = 0;
        click(card('soundcloud').querySelector('.cl-mu-play'));
        expect(sent).toEqual([JSON.stringify({ method: 'play' })]);
        // keyboard: → is five seconds on
        sent.length = 0;
        act(() => { wave.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
        expect(sent.length).toBe(1);
    });
});

describe('YouTube Music', () => {
    const YTM: LinkEmbed = {
        url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ', kind: 'player', site: 'YouTube', title: 'Never Gonna Give You Up',
        author: 'Rick Astley - Topic', player: { provider: 'youtube', id: 'dQw4w9WgXcQ' }, thumb: pic(1280, 720),
    };
    it('a music card, and on play YouTube\'s player takes the cover square at 200 x 200 (no wide video)', async () => {
        render([h(SenderEmbed, { key: 1, embed: YTM, layout: 'expanded' })]);
        await flush();
        const c = card('youtubemusic');
        expect(c.querySelector('.cl-mu-sub')!.textContent).toBe('Rick Astley');
        noRequests();
        click(c.querySelector('.cl-mu-play'));
        await flush();
        const f = host.querySelector('.cl-mu-cover--player iframe') as HTMLIFrameElement;
        expect(new URL(f.src).origin).toBe('https://www.youtube-nocookie.com');
        expect(new URL(f.src).pathname).toBe('/embed/dQw4w9WgXcQ');
        expect(host.querySelector('.cl-mu-deck')).toBeNull();
    });
    it('a plain YouTube link is still the video player', async () => {
        render([h(MessageEmbed, { key: 1, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })]);
        await flush();
        expect(host.querySelector('[data-embed="music"]')).toBeNull();
    });
});

describe('waveBars', () => {
    it('resamples to the bar count and stretches 0..1', () => {
        const b = waveBars(Array.from({ length: 96 }, (_, i) => 20 + (i % 10) * 5), 72);
        expect(b.length).toBe(72);
        expect(Math.max(...b)).toBeLessThanOrEqual(1);
        expect(Math.min(...b)).toBeGreaterThan(0);
        expect(Math.max(...b) - Math.min(...b)).toBeGreaterThan(0.5);
    });
    it('a flat wave draws flat, not noise', () => {
        const b = waveBars(Array(96).fill(50), 40);
        expect(new Set(b).size).toBe(1);
    });
});
