import { describe, it, expect } from 'vitest';
import {
    JOIN_LINES, LEAVE_LINES, GONE_JOIN_LINE, GONE_LEAVE_LINE, NAME_TOKEN, welcomeSeed, welcomeLineIndex, welcomeTemplate, welcomeLineParts, welcomeLineText,
} from './welcomeLines';

describe('welcome line pools', () => {
    it('are large: at least 60 join lines and 30 leave lines', () => {
        expect(JOIN_LINES.length).toBeGreaterThanOrEqual(60);
        expect(LEAVE_LINES.length).toBeGreaterThanOrEqual(30);
    });

    it.each([['join', JOIN_LINES], ['leave', LEAVE_LINES]] as const)('every %s line has exactly one {name}, no duplicates, no stray braces', (_k, pool) => {
        for (const line of pool) {
            expect(line.split(NAME_TOKEN).length - 1).toBe(1);
            expect(line.replace(NAME_TOKEN, '')).not.toMatch(/[{}]/);
            expect(line.trim()).toBe(line);
            expect(line.length).toBeLessThanOrEqual(60);
        }
        expect(new Set(pool).size).toBe(pool.length);
    });

    it('never assume a gender (no he/she/his/her)', () => {
        for (const line of [...JOIN_LINES, ...LEAVE_LINES]) expect(line).not.toMatch(/\b(he|she|his|her|hers|him)\b/i);
    });

    it('the pools are frozen (a caller cannot reorder them and desync the platforms)', () => {
        expect(Object.isFrozen(JOIN_LINES)).toBe(true);
        expect(Object.isFrozen(LEAVE_LINES)).toBe(true);
    });
});

describe('the pick is random but stable', () => {
    it('FNV-1a 32-bit over UTF-8: reference vectors', () => {
        // Standard FNV-1a test vectors.
        expect(welcomeSeed('')).toBe(0x811c9dc5);
        expect(welcomeSeed('a')).toBe(0xe40c292c);
        expect(welcomeSeed('foobar')).toBe(0xbf9cf968);
        // UTF-8 bytes, not UTF-16 code units: 'é' is two bytes (0xC3 0xA9).
        expect(welcomeSeed('é')).not.toBe(welcomeSeed('é'.normalize('NFD')));
    });

    it('the same id always gives the same line, for joins and leaves', () => {
        const id = '44444444-4444-4444-8444-444444444441';
        const j = welcomeLineIndex(id, 'join');
        const l = welcomeLineIndex(id, 'leave');
        for (let i = 0; i < 5; i++) {
            expect(welcomeLineIndex(id, 'join')).toBe(j);
            expect(welcomeLineIndex(id, 'leave')).toBe(l);
        }
    });

    // PARITY VECTORS - the phone port (cipherline-native core/cl-sync/src/welcome_lines.rs) pins the SAME ids to the
    // SAME indices. If these change, change them there too.
    it('pinned picks (the cross-platform contract)', () => {
        expect(welcomeLineIndex('44444444-4444-4444-8444-444444444441', 'join')).toBe(PINNED.join1);
        expect(welcomeLineIndex('44444444-4444-4444-8444-444444444441', 'leave')).toBe(PINNED.leave1);
        expect(welcomeLineIndex('0b6d2c1e-6f3a-4c55-9a0e-2f1d8e7b3c10', 'join')).toBe(PINNED.join2);
        expect(welcomeLineIndex('legacy-sys:member_join:u-3333:1760349600000', 'join')).toBe(PINNED.join3);
        expect(welcomeTemplate('0b6d2c1e-6f3a-4c55-9a0e-2f1d8e7b3c10', 'join')).toBe(JOIN_LINES[PINNED.join2]);
    });

    it('different rows spread across the pool (not stuck on a few lines)', () => {
        const seen = new Set<number>();
        for (let i = 0; i < 2000; i++) seen.add(welcomeLineIndex(`row-${i}-${i * 7919}`, 'join'));
        expect(seen.size).toBeGreaterThan(JOIN_LINES.length * 0.9);
    });
});

describe('the line around the name', () => {
    it('splits on {name} so the name can be styled and clicked on its own', () => {
        const id = '0b6d2c1e-6f3a-4c55-9a0e-2f1d8e7b3c10';
        const { before, after } = welcomeLineParts(id, 'join');
        expect(`${before}${NAME_TOKEN}${after}`).toBe(welcomeTemplate(id, 'join'));
        expect(welcomeLineText(id, 'join', 'Mira')).toBe(`${before}Mira${after}`);
    });

    it('a name that itself contains "{name}" is not re-substituted', () => {
        expect(welcomeLineText('x', 'leave', '{name}')).toBe(welcomeTemplate('x', 'leave').replace(NAME_TOKEN, '{name}'));
    });
});

// Computed independently (Python FNV-1a over UTF-8, 64 join / 32 leave lines): the values the phone port must reproduce.
const PINNED = { join1: 54, leave1: 22, join2: 8, join3: 5 };

describe('deleted accounts', () => {
    it('read a plain line, never a cheery welcome, whatever the row id', () => {
        for (const id of ['a', 'b', '44444444-4444-4444-8444-444444444441', 'legacy-sys:member_join:u:1']) {
            expect(welcomeLineText(id, 'join', 'Deleted user', true)).toBe('Deleted user joined the server.');
            expect(welcomeLineText(id, 'leave', 'Deleted user', true)).toBe('Deleted user left the server.');
        }
    });
});

describe('pool fingerprint (the cross-repo contract)', () => {
    // cipherline-native core/cl-sync/src/welcome_lines.rs pins the SAME number over the same text, so rewording,
    // adding or reordering a line in one repo fails that repo's tests until the other matches.
    it('FNV-1a over every line, in order, matches the phone core', () => {
        const all = [JOIN_LINES.join('\n'), LEAVE_LINES.join('\n'), `${GONE_JOIN_LINE}\n${GONE_LEAVE_LINE}`].join('\n\n');
        expect(welcomeSeed(all)).toBe(0x41d2a222);
    });
});
