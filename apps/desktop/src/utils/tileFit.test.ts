import { describe, it, expect } from 'vitest';
import { fitTiles, layOutAboveChat, layOutInPanel, MIN_GRID_TILE_PX, listTileWidth, PEOPLE_LINE_PX, TILE_ASPECT } from './tileFit';

describe('fitTiles', () => {
    it('never draws more than there is room for, whatever the shape of the room', () => {
        for (const count of [1, 2, 3, 4, 6, 9]) for (const w of [220, 344, 560]) for (const h of [60, 150, 320, 700]) {
            const f = fitTiles(count, w, h, 6)!;
            const rows = Math.ceil(count / f.cols);
            expect(f.cols * f.width + (f.cols - 1) * 6).toBeLessThanOrEqual(w);
            expect(rows * f.height + (rows - 1) * 6).toBeLessThanOrEqual(h + 1);
            expect(f.width / f.height).toBeCloseTo(TILE_ASPECT, 0);
        }
    });
    it('puts tiles under each other where there is height, side by side where there is not', () => {
        expect(fitTiles(2, 344, 500, 6)!.cols).toBe(1);
        expect(fitTiles(2, 344, 110, 6)!.cols).toBe(2);
        expect(fitTiles(6, 344, 180, 6)!.cols).toBeGreaterThan(2);
    });
    it('is nothing without tiles or without room', () => {
        expect(fitTiles(0, 344, 300, 6)).toBeNull();
        expect(fitTiles(2, 344, 0, 6)).toBeNull();
    });
});

describe('layOutAboveChat', () => {
    const at = (o: Partial<Parameters<typeof layOutAboveChat>[0]>) => layOutAboveChat({ tiles: 2, others: 2, width: 344, height: 400, list: 190, gap: 6, padY: 16, ...o });
    it('shows the usual list when two rows of it fit under the tiles', () => {
        const at700 = at({ height: 700 });
        expect(at700.people).toBe('list');
        expect(at700.tile!.width).toBe(344);
    });
    it('shows the line, and larger tiles, when they do not', () => {
        const r = at({ height: 400 });
        expect(r.people).toBe('line');
        expect(r.tile).toEqual(fitTiles(2, 344, 400 - PEOPLE_LINE_PX - 16, 6));
    });
    it('gives the tiles all of it when everybody has one', () => {
        expect(at({ others: 0, height: 400 }).tile).toEqual(fitTiles(2, 344, 400 - 16, 6));
    });
    it('without video goes by the rows alone, and never shows a line of nobody', () => {
        expect(at({ tiles: 0, others: 4, height: 200 })).toEqual({ people: 'list', tile: null });
        expect(at({ tiles: 0, others: 4, height: 180 })).toEqual({ people: 'line', tile: null });
        expect(at({ tiles: 0, others: 0, height: 20 }).people).toBe('list');
    });
    it('a folded list (no rows) is the line at any height', () => {
        expect(at({ list: Infinity, height: 900 }).people).toBe('line');
        expect(at({ tiles: 0, others: 3, list: Infinity, height: 900 }).people).toBe('line');
    });
    it('always leaves two rows or the line in sight, for every height, and changes from one to the other once while the divider moves', () => {
        for (const tiles of [1, 2, 3, 6]) for (const others of [0, 1, 5]) {
            let was = 'line', turns = 0;
            for (let height = 90; height <= 1000; height += 4) {
                const r = at({ tiles, others, height });
                const rows = Math.ceil(tiles / r.tile!.cols), used = rows * r.tile!.height + (rows - 1) * 6 + 16;
                expect(used + (r.people === 'list' ? 190 : others ? PEOPLE_LINE_PX : 0)).toBeLessThanOrEqual(height + 1);
                if (r.people === 'list') expect(r.tile!.width).toBeGreaterThanOrEqual(listTileWidth(tiles, 344, 6));
                if (r.people !== was) { turns++; was = r.people; }
            }
            expect(turns).toBeLessThanOrEqual(1);
        }
    });
});

describe('layOutInPanel', () => {
    const at = (o: Partial<Parameters<typeof layOutInPanel>[0]>) => layOutInPanel({ tiles: 4, others: 0, width: 320, height: 800, list: 120, gap: 6, padY: 16, ...o });
    it('leaves the usual view while the tiles fit under each other', () => {
        expect(at({})).toBeNull();                       // 4 x 180 + 18 = 738 of 784
        expect(at({ tiles: 0 })).toBeNull();
        expect(at({ tiles: 1, height: 100 })).toBeNull(); // nothing to put beside it
    });
    it('puts them side by side once they do not, two across and as wide as the panel allows', () => {
        const r = at({ tiles: 6 })!;
        expect(r.tile).toEqual({ cols: 2, width: 157, height: 88 });
        expect(r.people).toBe('list');
    });
    it('does the same when the window gets low', () => {
        expect(at({ height: 500 })!.tile.cols).toBe(2);
    });
    it('adds columns when two are not enough', () => {
        expect(at({ tiles: 14, height: 500 })!.tile.cols).toBe(3);
    });
    it('shows the line of people off camera when their list has no room', () => {
        expect(at({ tiles: 14, others: 5, height: 720 })!.people).toBe('line');
        expect(at({ tiles: 6, others: 5, height: 800 })!.people).toBe('list');
    });
    it('keeps a smallest tile in a very big call and lets the panel scroll', () => {
        const r = at({ tiles: 60, height: 500 })!;
        expect(r.tile.width).toBeGreaterThanOrEqual(MIN_GRID_TILE_PX);
        expect(r.tile.cols).toBe(3);
        expect(r.people).toBe('list');
    });
});
