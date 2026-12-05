import { describe, it, expect } from 'vitest';
import { INFO_CARD_LIMITS } from '@cipherline/shared';
import { blankCard, cardDraftProblems, type CardDraft } from '../../../messageCard/infoCardModel';
import {
    CARD_STARTERS, MAX_SAVED_CARDS, cleanDraft, formatTextCard, isBlankDraft, mapPostError, parseSaved, parseTextCard, postableChannels, removeSaved, savedNameFor, serializeSaved,
    textButtonOverflow, upsertSaved, type SavedCard,
} from './messagesModel';

const btn = (i: number, label = `L${i}`, url = `https://example.com/${i}`) => ({ id: `b${i}`, kind: 'link' as const, label, url, menu_id: '' });
const draft = (over: Partial<CardDraft> = {}): CardDraft => ({ ...blankCard(), title: 'Rules', body: 'Be kind.\nNo spam.', ...over });
const saved = (id: string, at = 1, d = draft()): SavedCard => ({ id, name: `n${id}`, draft: d, updated_at: at });

describe('text editor round trip', () => {
    it('a card with text and buttons survives format -> parse', () => {
        const d = draft({ buttons: [btn(1), btn(2)] });
        expect(parseTextCard(formatTextCard(d), d)).toEqual(d);
    });
    it('a title-only card', () => {
        const d = draft({ body: '' });
        expect(formatTextCard(d)).toBe('Rules');
        expect(parseTextCard('Rules', d)).toEqual(d);
    });
    it('the first line is the title, link lines become buttons, the rest is text', () => {
        const d = parseTextCard('Hello\n\nLine one\n[Docs](https://example.com/docs)\nLine two\n[Chat](https://example.com/chat)', blankCard());
        expect(d.title).toBe('Hello');
        expect(d.body).toBe('Line one\nLine two');
        expect(d.buttons.map(b => [b.label, b.url])).toEqual([['Docs', 'https://example.com/docs'], ['Chat', 'https://example.com/chat']]);
        expect(cardDraftProblems(d)).toEqual([]);
    });
    it('keeps the colour and button ids of the draft it edits', () => {
        const prev = draft({ color: '#4f8cff', buttons: [btn(7)] });
        const d = parseTextCard('T\n[A](https://a.example)', prev);
        expect(d.color).toBe('#4f8cff');
        expect(d.buttons[0].id).toBe('b7');
    });
    it('more than five buttons: five kept, the overflow is reported', () => {
        const t = `T\n${Array.from({ length: 7 }, (_, i) => `[B${i}](https://e.example/${i})`).join('\n')}`;
        expect(parseTextCard(t, blankCard()).buttons).toHaveLength(INFO_CARD_LIMITS.buttons);
        expect(textButtonOverflow(t)).toBe(2);
        expect(textButtonOverflow('T\n[A](https://a.example)')).toBe(0);
    });
    it('windows line endings and an empty text', () => {
        expect(parseTextCard('T\r\n\r\nbody\r\n', blankCard())).toMatchObject({ title: 'T', body: 'body' });
        expect(parseTextCard('', blankCard())).toMatchObject({ title: '', body: '', buttons: [] });
    });
    it('a bad link written in a button line is still caught by the shared checks', () => {
        const d = parseTextCard('T\n[Bad](javascript:alert(1))', blankCard());
        expect(cardDraftProblems(d)[0]).toMatch(/web link/);
    });
});

describe('cleanDraft / parseSaved (storage is not trusted)', () => {
    it('coerces every field to its limit and keeps only link buttons', () => {
        const d = cleanDraft({ title: 'x'.repeat(500), body: 'y'.repeat(5000), color: 'not-a-colour', buttons: [
            { id: 'b1', kind: 'role_menu', label: 'z'.repeat(99), url: 'u'.repeat(5000), menu_id: 'm' }, null, ...Array.from({ length: 9 }, (_, i) => btn(i + 2)),
        ] })!;
        expect(d.title).toHaveLength(INFO_CARD_LIMITS.title);
        expect(d.body).toHaveLength(INFO_CARD_LIMITS.body);
        expect(d.color).toBe('');
        expect(d.buttons.length).toBeLessThanOrEqual(INFO_CARD_LIMITS.buttons);
        expect(d.buttons.every(b => b.kind === 'link' && b.menu_id === '')).toBe(true);
        expect(d.buttons[0].label).toHaveLength(INFO_CARD_LIMITS.buttonLabel);
    });
    it.each([null, 5, 'x', []])('%j is not a draft', v => expect(cleanDraft(v)).toBeNull());
    it.each([null, '', 'not json', '{"a":1}', '5', 'null'])('garbage %j gives an empty list', raw => expect(parseSaved(raw)).toEqual([]));
    it('drops rows without an id or draft, de-duplicates, orders newest first, names untitled ones', () => {
        const raw = JSON.stringify([
            { id: 'a', name: '', draft: draft({ title: 'From title' }), updated_at: 5 }, { id: 'a', name: 'dup', draft: draft(), updated_at: 9 }, { name: 'no id', draft: draft() },
            { id: 'c', name: 'C', draft: 'nope' }, { id: 'd', name: '  ', draft: blankCard(), updated_at: 9 },
        ]);
        const out = parseSaved(raw);
        expect(out.map(c => c.id)).toEqual(['d', 'a']);
        expect(out[0].name).toBe('Untitled card');
        expect(out[1].name).toBe('From title');
    });
    it('is capped at the maximum', () => {
        const many = Array.from({ length: MAX_SAVED_CARDS + 10 }, (_, i) => saved(`id${i}`, i));
        expect(parseSaved(serializeSaved(many))).toHaveLength(MAX_SAVED_CARDS);
        expect(parseSaved(JSON.stringify(many))).toHaveLength(MAX_SAVED_CARDS);
    });
    it('round-trips', () => {
        const list = [saved('b', 2), saved('a', 1)];
        expect(parseSaved(serializeSaved(list))).toEqual(list);
    });
});

describe('upsert / remove', () => {
    it('a new card goes first; replacing keeps one copy', () => {
        let r = upsertSaved([saved('a', 1)], saved('b', 2));
        expect(r.list.map(c => c.id)).toEqual(['b', 'a']);
        r = upsertSaved(r.list, { ...saved('a', 3), name: 'renamed' });
        expect(r.list.map(c => c.id)).toEqual(['a', 'b']);
        expect(r.list[0].name).toBe('renamed');
        expect(r.full).toBe(false);
    });
    it('at the cap a NEW card is refused but a replace is fine', () => {
        const full = Array.from({ length: MAX_SAVED_CARDS }, (_, i) => saved(`id${i}`, i));
        expect(upsertSaved(full, saved('new')).full).toBe(true);
        expect(upsertSaved(full, saved('new')).list).toHaveLength(MAX_SAVED_CARDS);
        const r = upsertSaved(full, { ...saved('id3'), name: 'x' });
        expect(r.full).toBe(false);
        expect(r.list).toHaveLength(MAX_SAVED_CARDS);
    });
    it('remove', () => expect(removeSaved([saved('a'), saved('b')], 'a').map(c => c.id)).toEqual(['b']));
});

describe('small helpers', () => {
    it('starters are valid cards', () => { for (const s of CARD_STARTERS.filter(x => x.id !== 'announce')) expect(cardDraftProblems(s.draft()), s.id).toEqual([]); });
    it('blank detection and names', () => {
        expect(isBlankDraft(blankCard())).toBe(true);
        expect(isBlankDraft(draft())).toBe(false);
        expect(savedNameFor(blankCard())).toBe('Untitled card');
        expect(savedNameFor(draft({ title: 'x'.repeat(100) }))).toHaveLength(60);
    });
    it('only text channels can be posted to', () => {
        expect(postableChannels([{ channel_id: '1', name: 'a', kind: 'text' }, { channel_id: '2', name: 'b', kind: 'voice' }]).map(c => c.channel_id)).toEqual(['1']);
    });
});

describe('mapPostError', () => {
    const http = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });
    it.each([[403, /cannot post/], [404, /channel is gone/], [429, /too fast/]])('status %i', (s, re) => expect(mapPostError(http(s)).message).toMatch(re));
    it('a local sealing failure is said as it is', () => {
        const m = mapPostError(new Error('No channel key yet.'));
        expect(m.code).toBe('SEAL');
        expect(m.message).toContain('No channel key yet.');
    });
    it('migration pending, and a generic fallback', () => {
        expect(mapPostError(http(503, { code: 'MIGRATION_PENDING' })).kind).toBe('pending');
        expect(mapPostError(http(500)).message).toMatch(/connection/);
    });
});
