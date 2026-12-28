import { describe, expect, it } from 'vitest';
import { HOLD_MS, NOBODY, QUIET_MS, nextTalker, withVideo, type TalkState } from './talker';
import { PROMOTE_AFTER_TICKS, DEMOTE_AFTER_MS, advanceSpeakerTicks } from '../../../utils/overflowPriority';

const at = (now: number, talking: string[], promoted: string[], pool = ['a', 'b', 'c'], order: string[] = promoted) =>
    ({ pool: pool.map((identity) => ({ identity, speaking: talking.includes(identity) })), promoted, order, now });

describe('whose video floats over a full-screen app', () => {
    it('is the others with video on; your own only when nobody else has any; never one you hid', () => {
        const p = (identity: string, isCameraEnabled = true) => ({ identity, isCameraEnabled });
        const ids = (l: { identity: string }[]) => l.map((x) => x.identity);
        expect(ids(withVideo([p('me'), p('a'), p('b', false)], 'me', new Set()))).toEqual(['a']);
        expect(ids(withVideo([p('me'), p('a', false)], 'me', new Set()))).toEqual(['me']);
        expect(ids(withVideo([p('me'), p('a')], 'me', new Set(['a'])))).toEqual(['me']);
        expect(ids(withVideo([p('me', false), p('a', false)], 'me', new Set()))).toEqual([]);
    });
    it('starts with who is talking, else who talked last, else anybody', () => {
        expect(nextTalker(NOBODY, at(5, [], ['b'])).shown).toBe('b');
        expect(nextTalker(NOBODY, at(5, [], [], undefined, ['x', 'c'])).shown).toBe('c');
        expect(nextTalker(NOBODY, at(5, [], [])).shown).toBe('a');
        expect(nextTalker(NOBODY, at(5, [], [], []))).toBe(NOBODY);
    });
    it('keeps the picture while nobody talks, and does not make a new state for it', () => {
        const s: TalkState = { shown: 'a', since: 0, heard: 0 };
        for (const now of [1_000, 60_000, 3_600_000]) expect(nextTalker(s, at(now, [], ['b']))).toBe(s);
    });
    it('changes to who talks once the face has stood and the person in it is quiet', () => {
        const s: TalkState = { shown: 'a', since: 0, heard: HOLD_MS - 100 };
        expect(nextTalker(s, at(HOLD_MS - 1, ['b'], ['b', 'a'])).shown).toBe('a');
        expect(nextTalker(s, at(HOLD_MS, ['b'], ['b', 'a'])).shown).toBe('a');
        const now = HOLD_MS - 100 + QUIET_MS;
        expect(nextTalker(s, at(now, ['b'], ['b', 'a']))).toEqual({ shown: 'b', since: now, heard: now });
    });
    it('a cough does not count: only who has been talking for a moment', () => {
        expect(nextTalker({ shown: 'a', since: 0, heard: 0 }, at(9_000, ['b'], [])).shown).toBe('a');
    });
    it('two people talking over each other: the picture stays with the first until they stop', () => {
        let s: TalkState = { shown: 'a', since: 0, heard: 0 };
        for (let now = 400; now < 60_000; now += 400) { s = nextTalker(s, at(now, ['a', 'b'], ['b', 'a'])); expect(s.shown).toBe('a'); }
    });
    it('leaves at once when that person turns the video off or leaves, without waiting', () => {
        expect(nextTalker({ shown: 'a', since: 100, heard: 100 }, at(101, ['c'], ['c'], ['b', 'c'])).shown).toBe('c');
        expect(nextTalker({ shown: 'a', since: 100, heard: 100 }, at(101, [], [], [])).shown).toBeNull();
    });
    it('a lively hour never changes faster than the hold time (with the call\'s real promotion rules)', () => {
        let seed = 7; const rnd = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
        const ticks: Record<string, number> = {}; let promoted: string[] = []; const gone = new Map<string, number>();
        let s = NOBODY, last = -Infinity, changes = 0, wrong = 0; const talking = new Set<string>();
        for (let now = 0; now < 3_600_000; now += 200) {
            for (const id of ['a', 'b', 'c']) if (rnd() < 0.06) { if (talking.has(id)) talking.delete(id); else if (rnd() < 0.5) talking.add(id); }
            if (now % 1_000 === 0) {
                const r = advanceSpeakerTicks(ticks, ['a', 'b', 'c'].map((identity) => ({ identity, isSpeaking: talking.has(identity) })));
                for (const id of r.promote) { gone.delete(id); promoted = [id, ...promoted.filter((x) => x !== id)]; }
                for (const id of r.demote) gone.set(id, now + DEMOTE_AFTER_MS);
                for (const [id, when] of gone) if (now >= when) { gone.delete(id); promoted = promoted.filter((x) => x !== id); }
            }
            if (now % 400) continue;
            const next = nextTalker(s, at(now, [...talking], promoted));
            if (next.shown !== s.shown) { if (s.shown) { changes++; expect(now - last).toBeGreaterThanOrEqual(HOLD_MS); if (!talking.has(next.shown!)) wrong++; } last = now; }
            s = next;
        }
        expect(PROMOTE_AFTER_TICKS).toBeGreaterThan(1);
        expect(changes).toBeGreaterThan(50);
        expect(wrong).toBe(0);
    });
});
