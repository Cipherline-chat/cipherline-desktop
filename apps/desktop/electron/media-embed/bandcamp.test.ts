/**
 * Bandcamp's player id, read by main on play (2026-12-08, music embeds). The fixture is the live head of
 * c418.bandcamp.com/track/sweden fetched with the link-preview UA (its <meta> tags only).
 */
import { describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { bandcampPageUrl, createBandcampResolver, parseBandcampPlayerId } from './bandcamp';
import { LINK_EMBED_CHANNELS, registerLinkEmbedIpc, type IpcMainLike } from './ipc';
import * as pinned from './pinned-fetch';

const head = fs.readFileSync(path.join(__dirname, '__fixtures__', 'bandcamp-track-head.html'), 'utf8');

describe('bandcamp page links', () => {
    it("only an artist's own album / track page", () => {
        expect(bandcampPageUrl('https://c418.bandcamp.com/track/Sweden?from=embed')).toBe('https://c418.bandcamp.com/track/sweden');
        expect(bandcampPageUrl('https://c418.bandcamp.com/album/minecraft-volume-alpha')).toBe('https://c418.bandcamp.com/album/minecraft-volume-alpha');
        for (const u of ['http://c418.bandcamp.com/track/sweden', 'https://bandcamp.com/track/sweden', 'https://daily.bandcamp.com/album/x',
            'https://c418.bandcamp.com.evil.example/track/sweden', 'https://c418.bandcamp.com:444/track/sweden', 'https://c418.bandcamp.com/music',
            'https://c418.bandcamp.com/track/a/b', 'https://music.c418.net/track/sweden', 42, null]) {
            expect(bandcampPageUrl(u), String(u)).toBeNull();
        }
    });
});

describe('parseBandcampPlayerId', () => {
    it('reads the live page head', () => {
        expect(parseBandcampPlayerId(head, 'track')).toEqual({ kind: 'track', id: '890894942' });
    });
    it("POSITIVE CONTROL: the other kind, another host's player, or the body's text are not taken", () => {
        expect(parseBandcampPlayerId(head, 'album')).toBeNull();
        expect(parseBandcampPlayerId('<meta property="twitter:player" content="https://evil.example/EmbeddedPlayer/v=2/track=1/">', 'track')).toBeNull();
        expect(parseBandcampPlayerId('<body>https://bandcamp.com/EmbeddedPlayer/v=2/track=1/</body>', 'track')).toBeNull();
        expect(parseBandcampPlayerId('<meta property="og:title" content="https://bandcamp.com/EmbeddedPlayer/v=2/track=1/">', 'track')).toBeNull();
        expect(parseBandcampPlayerId('<meta property="twitter:player" content="https://bandcamp.com/EmbeddedPlayer/v=2/track=1x/">', 'track')).toBeNull();
    });
});

describe('createBandcampResolver', () => {
    it('fetches the page from its own subdomain only, with the preview UA, and caches a hit', async () => {
        const spy = vi.spyOn(pinned, 'fetchTextPinned').mockResolvedValue({ text: head, finalUrl: 'https://c418.bandcamp.com/track/sweden' } as Awaited<ReturnType<typeof pinned.fetchTextPinned>>);
        const resolve = createBandcampResolver();
        expect(await resolve('https://c418.bandcamp.com/track/sweden')).toEqual({ kind: 'track', id: '890894942' });
        expect(await resolve('https://c418.bandcamp.com/track/Sweden')).toEqual({ kind: 'track', id: '890894942' });
        expect(spy).toHaveBeenCalledTimes(1);
        const [url, opts] = spy.mock.calls[0];
        expect(url).toBe('https://c418.bandcamp.com/track/sweden');
        expect(opts.userAgent).toBe(pinned.EMBED_PREVIEW_UA);
        expect(opts.hostAllowed!('c418.bandcamp.com')).toBe(true);
        expect(opts.hostAllowed!('bandcamp.com')).toBe(false);
        expect(opts.hostAllowed!('evil.example')).toBe(false);
        spy.mockRestore();
    });
    it('POSITIVE CONTROL: a non-Bandcamp URL is never fetched; a failure is a quiet null and not cached', async () => {
        const spy = vi.spyOn(pinned, 'fetchTextPinned').mockRejectedValue(new Error('boom'));
        const resolve = createBandcampResolver();
        expect(await resolve('https://evil.example/track/sweden')).toBeNull();
        expect(spy).not.toHaveBeenCalled();
        expect(await resolve('https://c418.bandcamp.com/track/sweden')).toBeNull();
        expect(await resolve('https://c418.bandcamp.com/track/sweden')).toBeNull();
        expect(spy).toHaveBeenCalledTimes(2);
        spy.mockRestore();
    });
    it('is registered on its IPC channel', async () => {
        const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
        const ipc: IpcMainLike = { handle: (c, l) => { handlers.set(c, l); } };
        registerLinkEmbedIpc(ipc);
        expect(LINK_EMBED_CHANNELS.bandcampPlayer).toBe('embed:bandcamp-player');
        expect(await handlers.get('embed:bandcamp-player')!({}, 'https://evil.example/')).toBeNull();
    });
});
