import { describe, expect, it } from 'vitest';
import { settle, type Box, type Room } from '../../../miniapps/mini/geometry';
import { TALK_PLACE, TALK_W, TALK_W_MIN, talkLayout } from './talkingPlace';

const room = (width: number, height: number, top = 74): Room => ({ width, height, top, rtl: false });
const meets = (a: Box, b: Box) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

describe('where the floating video stands', () => {
    it.each([[1000, 720], [1366, 768], [1920, 1080], [2560, 1440]])('is whole and below the bar at %dx%d, in every corner', (w, h) => {
        const r = room(w, h);
        for (const x of [0, 1]) for (const y of [0, 1]) {
            const { box } = talkLayout({ x, y, w: TALK_W }, r, [], [], [])!;
            expect(box.left).toBeGreaterThanOrEqual(0); expect(box.top).toBeGreaterThanOrEqual(74);
            expect(box.left + box.width).toBeLessThanOrEqual(w); expect(box.top + box.height).toBeLessThanOrEqual(h);
            expect(box.width / box.height).toBeCloseTo(16 / 9, 1);
        }
        expect(talkLayout(TALK_PLACE, r, [], [], [])!.box.left).toBe(w - TALK_W - 12);
    });
    it('a drop goes to the nearest corner and stays there at another size', () => {
        const r = room(1920, 1080), size = { width: TALK_W, height: 162 };
        const p = settle({ left: 40, top: 900 }, size, r, TALK_W);
        expect(p).toMatchObject({ x: 0, y: 1 });
        expect(talkLayout(p, room(1000, 720), [], [], [])!.box).toMatchObject({ left: 12, top: 720 - 162 - 12 });
    });
    it('steps off our own windows and bars', () => {
        const mini: Box = { left: 700, top: 86, width: 288, height: 300 };
        expect(meets(talkLayout(TALK_PLACE, room(1000, 720), [mini], [], [])!.box, mini)).toBe(false);
    });
    it('never covers YouTube\'s player: beside it, smaller beside it, or not at all', () => {
        const wide: Box = { left: 0, top: 74, width: 1500, height: 844 };
        expect(meets(talkLayout(TALK_PLACE, room(1920, 1080), [], [wide], [])!.box, wide)).toBe(false);
        const narrow: Box = { left: 0, top: 74, width: 766, height: 646 };
        const l = talkLayout({ ...TALK_PLACE, w: 420 }, room(1000, 720), [], [narrow], [])!;
        expect(meets(l.box, narrow)).toBe(false); expect(l.box.width).toBe(TALK_W_MIN);
        expect(talkLayout(TALK_PLACE, room(1000, 720), [], [{ left: 0, top: 74, width: 1000, height: 646 }], [])).toBeNull();
    });
    it('the player wins over our own things when both cannot be kept free', () => {
        const player: Box = { left: 0, top: 74, width: 1000, height: 420 }, bar: Box = { left: 0, top: 500, width: 1000, height: 220 };
        expect(meets(talkLayout(TALK_PLACE, room(1000, 720), [bar], [player], [])!.box, player)).toBe(false);
    });
    it('stands behind a menu that opens over it', () => {
        expect(talkLayout(TALK_PLACE, room(1000, 720), [], [], [{ left: 800, top: 100, width: 150, height: 200 }])!.covered).toBe(true);
        expect(talkLayout(TALK_PLACE, room(1000, 720), [], [], [{ left: 10, top: 100, width: 150, height: 200 }])!.covered).toBe(false);
    });
});
