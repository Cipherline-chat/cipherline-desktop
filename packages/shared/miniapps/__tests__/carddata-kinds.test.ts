import { describe, it, expect } from 'vitest';
import { readCardData } from '../carddata';

const good = [
    { kind: 'table', art: 'chess', seats: 2 },
    { kind: 'table', art: 'table' },
    { kind: 'result', art: 'four', board: { style: 'four', cells: '.'.repeat(41) + 'a' } },
    { kind: 'result', art: 'quiz', players: [{ name: 'Ada', points: 0 }] },
    { kind: 'event', start: 1_800_000_000_000, end: 1_800_000_003_600, where: 'The park' },
    { kind: 'event', date: '2026-12-31' },
    { kind: 'form', questions: 4, closes: 1_800_000_000_000 },
    { kind: 'form', limited: true },
    { kind: 'post', replies: 0 },
    { kind: 'post', replies: 3, by: 'Ada' },
    { kind: 'door' },
    { kind: 'stall', sign: 'A job for a goat', line: 'Lighthouse keeper', seller: 'Ada', coins: 14 },
    { kind: 'frontpage', headline: 'Town bans whistling on Tuesdays', by: 'Ada' },
    { kind: 'museum', title: 'A snail on moving day', by: 'Ada', ops: ['sa1AAAAAAAA'] },
    { kind: 'postcard', place: 'Soggy Point', line: 'The hotel is mostly pond', by: 'Ada' },
    { kind: 'postcard', place: 'Soggy Point', line: 'Wish you were here', by: 'Ada', ops: ['sa1AAAAAAAA'] },
    { kind: 'house', people: [{ name: 'Ada', light: 0 }, { name: 'Bo', light: 6 }] },
    { kind: 'stage', line: 'Order a coffee', lost: 'Bo' },
];
const bad = [
    { kind: 'stall', sign: 'x', line: 'y', seller: 'Ada', coins: -1 },
    { kind: 'stall', sign: 'x', line: 'y'.repeat(141), seller: 'Ada', coins: 1 },
    { kind: 'frontpage', headline: 'x', by: 'Ada', url: 'https://example.org' },
    { kind: 'museum', title: 'x', by: 'Ada', ops: ['<svg>'] },
    { kind: 'museum', title: 'x', by: 'Ada' },
    { kind: 'postcard', place: 'x', line: 'y', by: 'Ada', ops: [] },
    { kind: 'house', people: [{ name: 'Ada', light: 7 }] },
    { kind: 'house', people: [] },
    { kind: 'house', people: Array(13).fill({ name: 'a', light: 1 }) },
    { kind: 'stage', line: 'x' },
    { kind: 'table', art: 'poker' },
    { kind: 'table', art: 'chess', seats: 1 },
    { kind: 'table', art: 'chess', url: 'https://example.org/a.png' },
    { kind: 'result', art: 'four', board: { style: 'four', cells: '.'.repeat(64) } },
    { kind: 'result', art: 'four', board: { style: 'constructor', cells: '' } },
    { kind: 'result', art: 'quiz', players: [] },
    { kind: 'result', art: 'quiz', players: Array(9).fill({ name: 'a', points: 1 }) },
    { kind: 'result', art: 'quiz', players: [{ name: 'a', points: 1, face: 'x' }] },
    { kind: 'event' },
    { kind: 'event', start: 5, date: '2026-12-31' },
    { kind: 'event', start: 5, end: 4 },
    { kind: 'event', date: '2026-13-01' },
    { kind: 'form', limited: true, questions: 3 },
    { kind: 'form' },
    { kind: 'post', replies: -1 },
    { kind: 'door', to: 'x' },
    { kind: 'toString' },
];

describe('card data beyond the puzzle and the drawing (§30)', () => {
    it.each(good.map(g => [JSON.stringify(g), g]))('takes %s', (_, v) => { expect(readCardData(v)).toEqual(v); });
    it.each(bad.map(g => [JSON.stringify(g), g]))('refuses %s', (_, v) => { expect(readCardData(v)).toBeNull(); });
});
