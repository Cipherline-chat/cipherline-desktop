import { describe, expect, it } from 'vitest';
import cases from './__fixtures__/call-popout-cases.json';
import {
    choosePopoutPlace, displayKeys, parsePopoutPlaces, popoutMay, popoutOpenVerdict, rememberPopoutPlace, NO_PLACES,
    type OpenRequest, type PopoutDisplay, type PopoutPlaces, type Ticket,
} from './call-popout-policy';

describe('call pop-out: the one window the app may open', () => {
    for (const c of cases.open) {
        it(`${c.verdict}: ${c.what}`, () => {
            expect(popoutOpenVerdict(c.request as OpenRequest, c.ticket as Ticket | null, c.now, c.open)).toBe(c.verdict);
        });
    }
    it('its page may go full screen and nothing else', () => {
        expect(popoutMay('fullscreen', true)).toBe(true);
        expect(popoutMay('fullscreen', false)).toBe(false);
        for (const p of ['media', 'display-capture', 'clipboard-read', 'speaker-selection', 'notifications', 'openExternal', 'geolocation', 'pointerLock', '']) expect(popoutMay(p, true)).toBe(false);
    });
});

describe('call pop-out: where it stands', () => {
    for (const c of cases.place) {
        it(c.what, () => { expect(choosePopoutPlace(c.places as PopoutPlaces, c.displays as PopoutDisplay[])).toEqual(c.chosen); });
    }
    for (const c of cases.keys) it(`monitors: ${c.what}`, () => { expect(displayKeys(c.displays)).toEqual(c.keys); });
    it('reads back only what can be a window', () => {
        for (const bad of [null, 1, 'x', [], {}, { on: 5 }]) expect(parsePopoutPlaces(bad)).toEqual(NO_PLACES);
        expect(parsePopoutPlaces({ last: 'gone', alwaysOnTop: 'yes', on: { ok: { x: 1.4, y: 2, width: 500, height: 300 }, nan: { x: NaN, y: 0, width: 1, height: 1 }, huge: { x: 1e9, y: 0, width: 5, height: 5 }, zero: { x: 0, y: 0, width: 0, height: 5 } } }))
            .toEqual({ last: null, alwaysOnTop: false, on: { ok: { x: 1, y: 2, width: 500, height: 300, maximized: false } } });
    });
    it('remembers one place per monitor and forgets the oldest monitors', () => {
        let p = NO_PLACES;
        const at = (n: number) => ({ x: n, y: 0, width: 500, height: 300, maximized: false });
        for (let i = 0; i < 15; i++) p = rememberPopoutPlace(p, `m${i}`, at(i));
        p = rememberPopoutPlace(p, 'm5', at(99));
        expect(Object.keys(p.on)).toHaveLength(12);
        expect(p.last).toBe('m5');
        expect(p.on.m5.x).toBe(99);
        expect('m0' in p.on).toBe(false);
        expect(parsePopoutPlaces(JSON.parse(JSON.stringify(p)))).toEqual(p);
    });
});
