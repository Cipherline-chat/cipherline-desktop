import { describe, expect, it } from 'vitest';
import { placePrivate, type PlacedRow } from './privatePlacement';

const row = (ms: number, over: Partial<PlacedRow> = {}): PlacedRow => ({ ms, visible: true, sending: false, ...over });
const ids = (m: Map<number, { id: string; at: number }[]>) => Object.fromEntries([...m].map(([i, l]) => [i, l.map((x) => x.id)]));

describe('placePrivate', () => {
    it('keeps a private reply above a message sent after it', () => {
        expect(ids(placePrivate([row(10), row(30)], [{ id: 'p', at: 20 }]))).toEqual({ 1: ['p'] });
    });
    it('leaves one newer than every message for the tail', () => {
        expect(placePrivate([row(10)], [{ id: 'p', at: 20 }]).size).toBe(0);
        expect(placePrivate([], [{ id: 'p', at: 20 }]).size).toBe(0);
    });
    it('keeps several in time order', () => {
        expect(ids(placePrivate([row(10), row(40)], [{ id: 'b', at: 30 }, { id: 'a', at: 20 }]))).toEqual({ 1: ['a', 'b'] });
    });
    it('a message still sending goes below, even when this device clock is behind', () => {
        expect(ids(placePrivate([row(10), row(15, { sending: true })], [{ id: 'p', at: 20 }]))).toEqual({ 1: ['p'] });
    });
    it('never anchors to a row that draws nothing', () => {
        expect(ids(placePrivate([row(10), row(25, { visible: false }), row(30)], [{ id: 'p', at: 20 }]))).toEqual({ 2: ['p'] });
    });
});
