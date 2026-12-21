/**
 * The host media slot (contract §9.2) and its YouTube player protocol, without a browser:
 *  - nothing loads before the member's yes (owner decision D2), and only a yes is remembered;
 *  - every request is strictly validated (bad ids, extra fields, odd rates);
 *  - only messages from the exact player origin AND the exact player frame are read;
 *  - commands wait for the player to answer, then go out in order to the player origin only.
 */
import { describe, expect, it, vi } from 'vitest';
import { MediaSlotController, MediaSlotError, PLAYER_QUIET_MS, type MediaStateEvent } from './slotController';
import { parseMediaRequest } from './mediaParams';
import { createConsentStore, consentKey, parseConsent } from './youtubeConsent';
import { controlledPlayerSrc, readPlayerMessage, PLAYER_ORIGIN } from './youtubeProtocol';

const V = 'dQw4w9WgXcQ';

function memStore() {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m };
}

function rig(opts: { granted?: boolean } = {}) {
    const store = memStore();
    const consent = createConsentStore('u1', store);
    if (opts.granted) consent.grant('srv1');
    const events: MediaStateEvent[] = [];
    let t = 1000;
    const c = new MediaSlotController({ serverId: 'srv1', consent, emit: (e) => events.push(e), now: () => t, fetchMeta: async (id) => ({ title: `T ${id}`, author: 'A' }) });
    const sent: Array<{ msg: unknown; origin: string }> = [];
    const frame = { postMessage: (msg: string, origin: string) => sent.push({ msg: JSON.parse(msg), origin }) };
    const fromPlayer = (data: unknown, source: unknown = frame, origin = PLAYER_ORIGIN) =>
        c.onWindowMessage({ origin, source, data: typeof data === 'string' ? data : JSON.stringify(data) });
    return { c, consent, store, events, sent, frame, fromPlayer, tick: (ms: number) => { t += ms; } };
}

describe('consent', () => {
    it('load waits for the consent card; nothing mounts before the yes', async () => {
        const r = rig();
        const p = r.c.handle('media.youtube.load', { video_id: V });
        await Promise.resolve();
        expect(r.c.snapshot().asking).toBe(true);
        expect(r.c.snapshot().video).toBeNull();
        r.c.answerConsent(true);
        await p;
        expect(r.c.snapshot().video?.id).toBe(V);
        expect(r.consent.get('srv1')).toBe('granted');
        expect(parseConsent(r.store.m.get(consentKey('u1')))).toEqual(['srv1']);
    });

    it('"Not now" rejects with MINIAPP_NO_CONSENT, is not saved, and blocks later loads until Turn on', async () => {
        const r = rig();
        const p = r.c.handle('media.youtube.load', { video_id: V });
        r.c.answerConsent(false);
        await expect(p).rejects.toMatchObject({ code: 'MINIAPP_NO_CONSENT' });
        expect(r.store.m.size).toBe(0);
        await expect(r.c.handle('media.youtube.load', { video_id: V })).rejects.toMatchObject({ code: 'MINIAPP_NO_CONSENT' });
        expect(r.c.snapshot().asking).toBe(false); // the app cannot make the card come back
        r.c.turnOn();
        expect(r.events.at(-1)?.consent).toBe('granted');
        await r.c.handle('media.youtube.load', { video_id: V });
        expect(r.c.snapshot().video?.id).toBe(V);
    });

    it('a remembered yes for this server loads straight away; another server asks again', async () => {
        const r = rig({ granted: true });
        await r.c.handle('media.youtube.load', { video_id: V });
        expect(r.c.snapshot().video?.id).toBe(V);
        expect(r.consent.get('srv2')).toBe('unknown');
    });

    it('title lookups need the yes too (they reach YouTube)', async () => {
        const r = rig();
        await expect(r.c.handle('media.youtube.info', { video_id: V })).rejects.toMatchObject({ code: 'MINIAPP_NO_CONSENT' });
        r.consent.grant('srv1');
        r.c.turnOn();
        expect(await r.c.handle('media.youtube.info', { video_id: V })).toEqual({ title: `T ${V}`, author: 'A' });
    });

    it('closing the app answers a pending load with no consent', async () => {
        const r = rig();
        const p = r.c.handle('media.youtube.load', { video_id: V });
        r.c.dispose();
        await expect(p).rejects.toBeInstanceOf(MediaSlotError);
    });
});

describe('requests are validated', () => {
    it.each([
        ['media.youtube.load', { video_id: 'nope' }],
        ['media.youtube.load', { video_id: `${V}x` }],
        ['media.youtube.load', { video_id: V, start: -1 }],
        ['media.youtube.load', { video_id: V, url: 'https://evil.example' }],
        ['media.youtube.load', undefined],
        ['media.youtube.seek', { seconds: '10' }],
        ['media.youtube.seek', { seconds: Infinity }],
        ['media.youtube.rate', { rate: 3 }],
        ['media.youtube.rate', { rate: 1.1 }],
        ['media.youtube.play', { now: true }],
        ['media.youtube.embed', {}],
    ])('%s %j is rejected', (m, p) => {
        expect(parseMediaRequest(m, p)).toBeNull();
    });

    it('a bad request never shows the consent card', async () => {
        const r = rig();
        await expect(r.c.handle('media.youtube.load', { video_id: '../../x' })).rejects.toMatchObject({ code: 'MINIAPP_BAD_REQUEST' });
        expect(r.c.snapshot().asking).toBe(false);
    });

    it('the player URL is built from the id only, on youtube-nocookie', () => {
        const src = controlledPlayerSrc(V, 'http://localhost:5174', 61.7, true);
        const u = new URL(src);
        expect(u.origin).toBe('https://www.youtube-nocookie.com');
        expect(u.pathname).toBe(`/embed/${V}`);
        expect(Object.fromEntries(u.searchParams)).toEqual({ enablejsapi: '1', origin: 'http://localhost:5174', playsinline: '1', rel: '0', autoplay: '1', start: '61' });
        expect(() => controlledPlayerSrc('x"><script>', 'o', 0, true)).toThrow();
    });
});

describe('player protocol', () => {
    it('subscribes, queues commands until the player answers, then flushes them to the player origin', async () => {
        vi.useFakeTimers();
        try {
            const r = rig({ granted: true });
            await r.c.handle('media.youtube.load', { video_id: V });
            r.c.attachFrame(r.frame);
            await r.c.handle('media.youtube.seek', { seconds: 12.5 });
            await r.c.handle('media.youtube.play');
            expect(r.sent.map((s) => (s.msg as { event: string }).event)).toEqual(['listening']);
            vi.advanceTimersByTime(600);
            expect(r.sent.filter((s) => (s.msg as { event: string }).event === 'listening').length).toBeGreaterThan(1);
            r.fromPlayer({ event: 'onReady', info: null });
            const cmds = r.sent.filter((s) => (s.msg as { event: string }).event === 'command').map((s) => s.msg as { func: string; args: unknown[] });
            expect(cmds.map((c) => [c.func, c.args])).toEqual([['seekTo', [12.5, true]], ['playVideo', []]]);
            expect(r.sent.every((s) => s.origin === PLAYER_ORIGIN)).toBe(true);
            expect(r.c.snapshot().connected).toBe(true);
            // A second video goes into the same player, no new frame.
            const key = r.c.snapshot().video?.key;
            await r.c.handle('media.youtube.load', { video_id: 'oHg5SJYRHA0', start: 5 });
            expect(r.c.snapshot().video?.key).toBe(key);
            expect(r.sent.at(-1)?.msg).toMatchObject({ func: 'loadVideoById', args: [{ videoId: 'oHg5SJYRHA0', startSeconds: 5 }] });
        } finally {
            vi.useRealTimers();
        }
    });

    it('a player that has gone quiet is replaced on the next load instead of reused', async () => {
        vi.useFakeTimers();
        try {
            const r = rig({ granted: true });
            await r.c.handle('media.youtube.load', { video_id: V });
            r.c.attachFrame(r.frame);
            r.fromPlayer({ event: 'onReady', info: null });
            const key = r.c.snapshot().video?.key;
            r.tick(PLAYER_QUIET_MS - 1);
            await r.c.handle('media.youtube.load', { video_id: 'oHg5SJYRHA0' });
            expect(r.c.snapshot().video?.key).toBe(key); // still talking: same frame
            r.fromPlayer({ event: 'infoDelivery', info: { currentTime: 1 } });
            r.tick(PLAYER_QUIET_MS + 1);
            const sentBefore = r.sent.length;
            await r.c.handle('media.youtube.load', { video_id: V });
            expect(r.c.snapshot().video?.key).not.toBe(key); // silent for > 5 s: a fresh frame
            expect(r.c.snapshot().video?.id).toBe(V);
            expect(r.sent.slice(sentBefore).some((m) => (m.msg as { func?: string }).func === 'loadVideoById')).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('turns infoDelivery into media.state, immediately on a state change and at most 5 a second otherwise', async () => {
        const r = rig({ granted: true });
        await r.c.handle('media.youtube.load', { video_id: V });
        r.c.attachFrame(r.frame);
        r.events.length = 0;
        r.fromPlayer({ event: 'infoDelivery', info: { playerState: 1, currentTime: 3.25, duration: 212, playbackRate: 1, videoData: { video_id: V, title: 'X', author: 'Y' } } });
        expect(r.events.at(-1)).toEqual({ state: 'playing', seconds: 3.25, rate: 1, duration: 212, video_id: V, consent: 'granted' });
        r.tick(50);
        r.fromPlayer({ event: 'infoDelivery', info: { currentTime: 3.3 } });
        expect(r.events.length).toBe(1);
        r.tick(200);
        r.fromPlayer({ event: 'infoDelivery', info: { currentTime: 3.55 } });
        expect(r.events.length).toBe(2);
        r.fromPlayer({ event: 'onStateChange', info: 2 });
        expect(r.events.at(-1)?.state).toBe('paused');
    });

    it('ignores messages from any other origin or frame, and junk', async () => {
        const r = rig({ granted: true });
        await r.c.handle('media.youtube.load', { video_id: V });
        r.c.attachFrame(r.frame);
        r.events.length = 0;
        r.fromPlayer({ event: 'infoDelivery', info: { playerState: 1 } }, {}, PLAYER_ORIGIN);       // another frame
        r.fromPlayer({ event: 'infoDelivery', info: { playerState: 1 } }, r.frame, 'https://www.youtube.com');
        r.fromPlayer({ event: 'infoDelivery', info: { playerState: 1 } }, r.frame, 'clapp://abc');
        r.fromPlayer('not json');
        r.fromPlayer({ event: 'infoDelivery', info: { currentTime: -5, duration: 'x' } });
        expect(r.events).toEqual([]);
        expect(r.c.snapshot().connected).toBe(false);
    });

    it('maps player errors to plain reasons', async () => {
        const r = rig({ granted: true });
        await r.c.handle('media.youtube.load', { video_id: V });
        r.c.attachFrame(r.frame);
        r.fromPlayer({ event: 'onError', info: 150 });
        expect(r.events.at(-1)).toMatchObject({ state: 'error', error: 'not_embeddable' });
        expect(readPlayerMessage({ origin: PLAYER_ORIGIN, source: r.frame, data: '{"event":"onError","info":100}' }, r.frame)).toEqual({ kind: 'error', code: 100 });
    });

    it('play before any load is MINIAPP_NOT_FOUND; close empties the slot', async () => {
        const r = rig({ granted: true });
        await expect(r.c.handle('media.youtube.play')).rejects.toMatchObject({ code: 'MINIAPP_NOT_FOUND' });
        await r.c.handle('media.youtube.load', { video_id: V });
        await r.c.handle('media.youtube.close');
        expect(r.c.snapshot().video).toBeNull();
        expect(r.events.at(-1)?.state).toBe('closed');
    });
});
