/**
 * Card data (contract §30) and room invites (§19.4) as the phones must read them: the cases live here, the computers'
 * reader answers them into `vectors/card-v1.json`, and the phone core (cipherline-native) checks its own reader against
 * that file. After changing a shape: `UPDATE_VECTORS=1 npx vitest run card-vectors`, then copy the file over.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readCardData, DRAWING_LIMITS } from '../carddata';
import { splitEmojiText, plainEmojiText, clipEmojiText } from '../emojitext';
import { parseRoomInvite, roomInvitePayload, usesHostKey } from '../applink';

const five = { kind: 'five', day: 20_000, no: 12, lang: 'en', rows: ['00120', '22222'], streak: 3 };
const drawing = { kind: 'drawing', word: 'cat', by: 'Ann', ops: ['saAAAAA', '+AAAA', 'fbAAAAA', 'u'] };
const fours = '.'.repeat(40) + 'ab';

const DATA: unknown[] = [
    five, { ...five, rows: [] }, { ...five, rows: ['0012'] }, { ...five, lang: 'xx' }, { ...five, day: 0 }, { ...five, day: 1.5 }, { ...five, extra: 1 },
    drawing, { ...drawing, ops: [] }, { ...drawing, ops: ['nope'] }, { ...drawing, word: '   ' }, { ...drawing, word: 'x'.repeat(DRAWING_LIMITS.word + 1) },
    { ...drawing, ops: Array(DRAWING_LIMITS.fills + 1).fill('fbAAAAA') }, { ...drawing, ops: Array(DRAWING_LIMITS.ops + 1).fill('u') },
    { kind: 'table', art: 'chess' }, { kind: 'table', art: 'table', seats: 8 }, { kind: 'table', art: 'poker' }, { kind: 'table', art: 'ludo', seats: 1 }, { kind: 'table' },
    { kind: 'result', art: 'four', board: { style: 'four', cells: fours } }, { kind: 'result', art: 'four', board: { style: 'four', cells: 'ab' } },
    { kind: 'result', art: 'quiz', players: [{ name: 'Ann', points: 3 }] }, { kind: 'result', art: 'quiz', players: [] }, { kind: 'result', art: 'quiz', players: [{ name: 'Ann', points: -1 }] },
    { kind: 'result', art: 'chess', board: null }, { kind: 'result', art: 'chess' },
    { kind: 'event', start: 1_800_000_000_000 }, { kind: 'event', start: 10, end: 5 }, { kind: 'event', date: '2026-12-24', where: 'Home' },
    { kind: 'event', date: '2026-13-01' }, { kind: 'event' }, { kind: 'event', date: '2026-12-24', end: 5 }, { kind: 'event', date: '2026-12-24', start: 1 },
    { kind: 'form', questions: 4 }, { kind: 'form', questions: 4, closes: 1_800_000_000_000 }, { kind: 'form', limited: true }, { kind: 'form', limited: false, questions: 1 }, { kind: 'form', limited: true, questions: 1 },
    { kind: 'post', replies: 0 }, { kind: 'post', replies: 2, by: 'Ann' }, { kind: 'post' },
    { kind: 'door' }, { kind: 'door', x: 1 }, { kind: 'other' }, null, [], 'five', 7,
];

const room = '0f8fad5b-d9cb-469f-a165-70867728950e';
const code = 'AbC_-123AbC_-123';
const INVITES: unknown[] = [
    roomInvitePayload({ room, code }), { $room: room, c: code, more: 1 }, { $room: room }, { $room: 'short', c: code }, { $room: `${room}/x`, c: code },
    { $room: room, c: 'short' }, { $room: room, c: `${code} ` }, { $room: 1, c: code }, { a: 1 }, { $other: 1 }, [], 'text', null,
];

const T = '<:party_parrot:0f8fad5b-d9cb-469f-a165-70867728950e>';
const EMOJI: string[] = ['', 'plain', T, `Go ${T} now`, `${T}${T}`, '<:x:not-a-uuid>', `<a:${T.slice(2)}`, `${'x'.repeat(44)}${T}`, `${'x'.repeat(10)}${T} tail`, `${'é😀'.repeat(20)}`, `<: ${T}`];

const made = {
    emoji: EMOJI.map((s) => ({ in: s, parts: splitEmojiText(s).map((p) => ('token' in p ? { name: p.name, id: p.id } : p)), plain: plainEmojiText(s), clip45: clipEmojiText(s, 45) })),
    data: DATA.map((v) => ({ in: v, out: readCardData(v) })),
    invites: INVITES.map((v) => ({ in: v, room: parseRoomInvite(v), host_key: usesHostKey(v) })),
};
const file = fileURLToPath(new URL('../vectors/card-v1.json', import.meta.url));

describe('card vectors', () => {
    it('are what the computers read today', () => {
        const text = `${JSON.stringify(made, null, 1)}\n`;
        if (process.env.UPDATE_VECTORS) writeFileSync(file, text);
        expect(readFileSync(file, 'utf8')).toBe(text);
    });
    it('hold both yes and no for each', () => {
        expect(made.data.filter((c) => c.out).length).toBeGreaterThan(10);
        expect(made.data.filter((c) => !c.out).length).toBeGreaterThan(15);
        expect(made.invites.filter((c) => c.room).length).toBeGreaterThan(0);
    });
});
