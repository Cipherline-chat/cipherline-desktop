/** Where the small window stands. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_PLACE, MARGIN, clampWidth, fitInto, nudge, parsePlace, pictureHeight, placeBox, settle, type Box, type Room } from '../mini/geometry';
import { KEEP_CLEAR } from '../mini/around';

const room: Room = { width: 1000, height: 720, top: 32, rtl: false };
const size = { width: 260, height: 300 };
const hit = (a: Box, b: Box) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

describe('the small window\'s place', () => {
    it('starts at the bottom end corner, mirrored right to left', () => {
        expect(placeBox(DEFAULT_PLACE, size, room)).toMatchObject({ left: 1000 - 260 - MARGIN, top: 720 - 300 - MARGIN });
        expect(placeBox(DEFAULT_PLACE, size, { ...room, rtl: true }).left).toBe(MARGIN);
    });
    it('keeps clear of the message box and call controls', () => {
        const composer = { left: 260, top: 650, width: 730, height: 60 };
        const call = { left: 730, top: 560, width: 260, height: 90 };
        const b = placeBox(DEFAULT_PLACE, size, room, [composer, call]);
        expect(hit(b, composer) || hit(b, call)).toBe(false);
        expect(b.left).toBeGreaterThanOrEqual(MARGIN);
        expect(b.top).toBeGreaterThanOrEqual(room.top);
    });
    it('moves off the "New unreads" button at the bottom of the channel list, so "Back to …" stays pressable', () => {
        expect(KEEP_CLEAR.split(', ')).toContain('.cl-unread-pill');
        for (const [width, height] of [[1000, 720], [1366, 768], [1920, 1080]]) {
            const here: Room = { width, height, top: 32, rtl: false };
            const pill = { left: 110, top: height - 96, width: 104, height: 28 };
            const at = placeBox({ x: 0, y: 1, w: 260 }, size, here, [pill]);
            expect(hit(at, pill)).toBe(false);
            expect(at.left).toBe(MARGIN);
        }
    });
    it('stays inside the window at any size', () => {
        for (const [width, height] of [[1920, 1080], [1366, 768], [1000, 720]]) {
            for (const x of [0, 0.5, 1]) for (const y of [0, 0.5, 1]) {
                const b = placeBox({ x, y, w: 260 }, size, { width, height, top: 32, rtl: false });
                expect(b.left).toBeGreaterThanOrEqual(0); expect(b.left + b.width).toBeLessThanOrEqual(width);
                expect(b.top).toBeGreaterThanOrEqual(32); expect(b.top + b.height).toBeLessThanOrEqual(height);
            }
        }
    });
    it('settles on the nearest edge or corner', () => {
        expect(settle({ left: 40, top: 200 }, size, room, 260)).toMatchObject({ x: 0 });
        expect(settle({ left: 700, top: 390 }, size, room, 260)).toMatchObject({ x: 1, y: 1 });
        const top = settle({ left: 350, top: 60 }, size, room, 260);
        expect(top.y).toBe(0); expect(top.x).toBeGreaterThan(0.3); expect(top.x).toBeLessThan(0.7);
        expect(settle({ left: -500, top: -500 }, size, room, 260)).toMatchObject({ x: 0, y: 0 });
        expect(settle({ left: 40, top: 200 }, size, { ...room, rtl: true }, 260).x).toBe(1);
    });
    it('moves with the arrow keys', () => {
        expect(nudge(DEFAULT_PLACE, 'ArrowUp', false)).toMatchObject({ y: 0 });
        expect(nudge(DEFAULT_PLACE, 'ArrowLeft', false)).toMatchObject({ x: 0 });
        expect(nudge(DEFAULT_PLACE, 'ArrowLeft', true)).toMatchObject({ x: 1 });
        expect(nudge(DEFAULT_PLACE, 'Enter', false)).toBeNull();
    });
    it('keeps the app\'s shape within limits and its width within 200 to 420', () => {
        expect(clampWidth(50, room)).toBe(200);
        expect(clampWidth(900, room)).toBe(420);
        expect(pictureHeight(260, { width: 600, height: 600 }, room)).toBe(258);
        expect(pictureHeight(260, { width: 300, height: 900 }, room)).toBeLessThanOrEqual(Math.round(720 * 0.45));
        expect(pictureHeight(260, { width: 1600, height: 300 }, room)).toBe(144);
        const fit = fitInto({ left: 10, top: 10, width: 258, height: 258 }, { width: 300, height: 600 });
        expect(fit.scale).toBeCloseTo(0.43);
        expect(fit.left).toBeCloseTo(10 + (258 - 129) / 2);
    });
    it('reads back only a sound stored place', () => {
        expect(parsePlace({ x: 2, y: -1, w: 9000 })).toEqual({ x: 1, y: 0, w: 420 });
        expect(parsePlace({ x: 'a', y: 0, w: 1 })).toBeNull();
        expect(parsePlace(null)).toBeNull();
    });
});
