import { describe, expect, it } from 'vitest';
import { nextPair, type FramePair } from '../framePair';
import type { OpenView } from '../store';

const v = (sessionId: string, releaseId = 'r1') => ({ installId: 'i', sessionId, releaseId }) as OpenView;
const start: FramePair = { n: 0, view: v('lobby'), old: null };

describe('moving an app between its lobby and a room', () => {
    it('keeps the old screen until the new one has drawn', () => {
        const p = nextPair(start, v('room'), { shown: true, room: true });
        expect(p.old).toEqual({ n: 0, view: start.view });
        expect(p.n).toBe(1);
    });
    it('does nothing when only a detail of the view changed', () => {
        const same = v('lobby');
        expect(nextPair(start, same, { shown: true, room: true })).toEqual({ n: 0, view: same, old: null });
    });
    it('two quick moves keep the last screen that was really seen', () => {
        const a = nextPair(start, v('room1'), { shown: true, room: true });
        const b = nextPair(a, v('room2'), { shown: false, room: true });
        expect(b.old).toEqual({ n: 0, view: start.view });
        expect(b.n).toBe(2);
    });
    it('moving straight back is a fresh page, never the unhooked one', () => {
        const a = nextPair(start, v('room'), { shown: true, room: true });
        const b = nextPair(a, v('lobby'), { shown: false, room: true });
        expect(b.n).not.toBe(b.old!.n);
    });
    it('keeps nothing when the host has no place for a second page, or its own video lies over the app', () => {
        expect(nextPair(start, v('room'), { shown: true, room: false }).old).toBeNull();
    });
});
