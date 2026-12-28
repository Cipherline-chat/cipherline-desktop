/** `media.youtube.place` (the app puts the video where it wants inside its own frame) and `media.youtube.volume`. */
import { describe, expect, it } from 'vitest';
import { MediaSlotController } from './slotController';
import { parseMediaRequest } from './mediaParams';
import { createConsentStore } from './youtubeConsent';
import { appBox, PLACE_MAX_RADIUS } from '../stage';
import { PLAYER_ORIGIN } from './youtubeProtocol';

const V = 'dQw4w9WgXcQ';

function rig() {
    const m = new Map<string, string>();
    const consent = createConsentStore('u1', { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); } });
    consent.grant('srv1');
    const c = new MediaSlotController({ serverId: 'srv1', consent, emit: () => {} });
    const sent: Array<Record<string, unknown>> = [];
    const frame = { postMessage: (msg: string) => sent.push(JSON.parse(msg)) };
    const answer = () => c.onWindowMessage({ origin: PLAYER_ORIGIN, source: frame, data: JSON.stringify({ event: 'onReady' }) });
    const funcs = () => sent.filter((s) => s.event === 'command').map((s) => [s.func, s.args]);
    return { c, frame, sent, answer, funcs };
}

describe('media.youtube.place', () => {
    it('keeps the rectangle the app asked for, and null takes it back', async () => {
        const r = rig();
        expect(r.c.snapshot().placed).toBeNull();
        await r.c.handle('media.youtube.place', { rect: { x: 12, y: 600.4, width: 356, height: 200, radius: 10 } });
        expect(r.c.snapshot().placed).toEqual({ x: 12, y: 600.4, width: 356, height: 200, radius: 10 });
        await r.c.handle('media.youtube.place', { rect: null });
        expect(r.c.snapshot().placed).toBeNull();
    });

    it('refuses anything else', () => {
        for (const bad of [undefined, {}, { rect: {} }, { rect: { x: 0, y: 0, width: 300 } }, { rect: { x: 0, y: 0, width: 300, height: 200, z: 1 } },
            { rect: { x: Infinity, y: 0, width: 300, height: 200 } }, { rect: { x: 0, y: 0, width: -1, height: 200 } }, { rect: null, extra: 1 }]) {
            expect(parseMediaRequest('media.youtube.place', bad)).toBeNull();
        }
    });

    it('puts the player in any corner of the app, never under 200 x 200 and never outside the frame', () => {
        const frame = { width: 1395, height: 900 };
        expect(appBox(frame, { x: 16, y: 620, width: 356, height: 200 })).toEqual({ left: 16, top: 620, width: 356, height: 200, radius: 0 });
        expect(appBox(frame, { x: 5000, y: 5000, width: 356, height: 200 })).toEqual({ left: 1039, top: 700, width: 356, height: 200, radius: 0 });
        expect(appBox(frame, { x: -40, y: -40, width: 10, height: 10 })).toEqual({ left: 0, top: 0, width: 200, height: 200, radius: 0 });
        expect(appBox(frame, { x: 0, y: 0, width: 9000, height: 9000 })).toEqual({ left: 0, top: 0, width: 1395, height: 900, radius: 0 });
    });

    it('rounds corners only a little, so nothing of YouTube\'s is cut off', () => {
        expect(appBox({ width: 800, height: 600 }, { x: 0, y: 0, width: 400, height: 225, radius: 500 }).radius).toBe(PLACE_MAX_RADIUS);
    });

    it('gives a site with a larger smallest size (Twitch) that size', () => {
        expect(appBox({ width: 800, height: 600 }, { x: 0, y: 0, width: 200, height: 200 }, { width: 400, height: 300 }))
            .toMatchObject({ width: 400, height: 300 });
    });
});

describe('media.youtube.volume', () => {
    it('sets this member\'s volume, and keeps it for the next video', async () => {
        const r = rig();
        await r.c.handle('media.youtube.volume', { volume: 30 });
        await r.c.handle('media.youtube.load', { video_id: V });
        r.c.attachFrame(r.frame);
        r.answer();
        expect(r.funcs()).toContainEqual(['setVolume', [30]]);
        r.sent.length = 0;
        await r.c.handle('media.youtube.volume', { volume: 30, muted: true });
        expect(r.funcs()).toContainEqual(['mute', []]);
        r.sent.length = 0;
        await r.c.handle('media.youtube.volume', { volume: 80, muted: false });
        expect(r.funcs()).toEqual([['setVolume', [80]], ['unMute', []]]);
    });

    it('refuses a volume out of range', () => {
        for (const bad of [{ volume: -1 }, { volume: 101 }, { volume: 1.5 }, {}, { volume: 5, muted: 'yes' }]) {
            expect(parseMediaRequest('media.youtube.volume', bad)).toBeNull();
        }
    });
});
