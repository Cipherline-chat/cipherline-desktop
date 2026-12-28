import { describe, it, expect } from 'vitest';
import { FACE_STEP_PX, NAMED_STEP_PX, peopleInLine } from './peopleInLine';

const same = (l: string[]) => l;
const crowd = ['me', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];

describe('peopleInLine', () => {
    it('says the names only when there is room for everybody with one', () => {
        expect(peopleInLine(crowd.slice(0, 4), 4 * NAMED_STEP_PX, true, same).named).toBe(true);
        expect(peopleInLine(crowd.slice(0, 5), 4 * NAMED_STEP_PX, true, same).named).toBe(false);
        expect(peopleInLine(crowd.slice(0, 2), 400, false, same).named).toBe(false);
    });
    it('loses nobody: who does not fit is behind the +N, which has a place of its own', () => {
        for (let n = 1; n <= crowd.length; n++) for (let w = FACE_STEP_PX; w < 500; w += 13) {
            const r = peopleInLine(crowd.slice(0, n), w, false, same);
            expect([...r.shown, ...r.hidden].sort()).toEqual(crowd.slice(0, n).sort());
            if (w >= 2 * FACE_STEP_PX) expect((r.shown.length + (r.hidden.length ? 1 : 0)) * FACE_STEP_PX).toBeLessThanOrEqual(w);
            if (n * FACE_STEP_PX <= w) expect(r.hidden).toEqual([]);
        }
    });
    it('brings who talks into sight, with this member still first', () => {
        const r = peopleInLine(crowd, 4 * FACE_STEP_PX, false, l => ['i', ...l.filter(x => x !== 'i')]);
        expect(r.shown).toEqual(['me', 'i', 'a']);
        expect(r.hidden).toHaveLength(7);
    });
});
