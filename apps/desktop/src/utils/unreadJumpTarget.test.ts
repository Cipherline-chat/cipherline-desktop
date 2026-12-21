import { describe, it, expect } from 'vitest';
import { pickUnreadJumpTarget, type JumpRow } from './unreadJumpTarget';

const rows = (n: number, mentionAt: number[] = [], mineAt: number[] = []): JumpRow[] =>
    Array.from({ length: n }, (_, i) => ({ id: `m${i}`, ms: 1000 + i, mention: mentionAt.includes(i), skip: mineAt.includes(i) }));

describe('pickUnreadJumpTarget', () => {
    it('lands on the oldest unread mention, not the newest', () => {
        expect(pickUnreadJumpTarget(rows(50, [10, 40]), { unread: 45, mentions: 2 })).toBe('m10');
    });
    it('ignores a mention that is already read (before the cursor)', () => {
        expect(pickUnreadJumpTarget(rows(50, [10, 40]), { unread: 5, mentions: 1, cursorMs: 1000 + 44 })).toBe('m45');
        expect(pickUnreadJumpTarget(rows(50, [10, 40]), { unread: 20, mentions: 1, cursorMs: 1000 + 30 })).toBe('m40');
    });
    it('falls back to the first unread when no loaded unread row mentions you', () => {
        expect(pickUnreadJumpTarget(rows(20), { unread: 3, mentions: 1 })).toBe('m17');
    });
    it('skips your own and system rows', () => {
        expect(pickUnreadJumpTarget(rows(10, [], [7, 8]), { unread: 2, mentions: 0 })).toBe('m6');
    });
    it('uses the cursor when there is one', () => {
        expect(pickUnreadJumpTarget(rows(10), { unread: 99, mentions: 0, cursorMs: 1006 })).toBe('m7');
    });
    it('returns null when nothing is unread or nothing is loaded', () => {
        expect(pickUnreadJumpTarget(rows(10), { unread: 0, mentions: 0 })).toBeNull();
        expect(pickUnreadJumpTarget([], { unread: 3, mentions: 0 })).toBeNull();
        expect(pickUnreadJumpTarget(rows(10), { unread: 1, mentions: 0, cursorMs: 5000 })).toBeNull();
    });
});
