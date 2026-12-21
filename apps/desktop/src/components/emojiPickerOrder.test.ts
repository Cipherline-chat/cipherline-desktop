/**
 * Emoji picker section order (owner 2026-12-05): Frequently used, Server emojis
 * (server context only), My Emojis, then the standard library. Plus: empty
 * custom sections are hidden from the list (their tab stays).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import data from '@emoji-mart/data';
import { buildEmojiTabCategories, emptySectionHideCss, pickerCategoryOrder } from './emojiPickerTabs';

const LIB = (data as { categories: { id: string }[] }).categories.map(c => c.id).filter(id => id !== 'frequent');
const e = (id: string) => ({ id, name: id, src: `blob:${id}` });

describe('pickerCategoryOrder', () => {
    it('in a server: Frequent, Server emojis, My Emojis, then every library category in dataset order', () => {
        const { categories } = buildEmojiTabCategories([e('s1')], [e('p1')], 'ph', true);
        const order = pickerCategoryOrder(categories.map(c => c.id), LIB);
        expect(order.slice(0, 3)).toEqual(['frequent', 'server_emojis', 'my_emojis']);
        expect(order.slice(3)).toEqual(LIB);
        expect(LIB[0]).toBe('people');
        expect(LIB).toContain('flags');
    });

    it('in a DM: no Server emojis at all; Frequent, My Emojis, library', () => {
        const { categories } = buildEmojiTabCategories([e('s1')], [], 'ph', false);
        const order = pickerCategoryOrder(categories.map(c => c.id), LIB);
        expect(order).not.toContain('server_emojis');
        expect(order.slice(0, 2)).toEqual(['frequent', 'my_emojis']);
    });

    it('never lists frequent twice or a custom id among the library', () => {
        const order = pickerCategoryOrder(['my_emojis'], ['frequent', 'people', 'my_emojis', 'flags']);
        expect(order).toEqual(['frequent', 'my_emojis', 'people', 'flags']);
    });
});

describe('emptySectionHideCss', () => {
    it('hides only the empty sections, by emoji-mart category data-id', () => {
        expect(emptySectionHideCss([])).toBe('');
        expect(emptySectionHideCss(['server'])).toBe('.category[data-id="server_emojis"] { display: none !important; }');
        const both = emptySectionHideCss(['server', 'mine']);
        expect(both).toContain('[data-id="server_emojis"]');
        expect(both).toContain('[data-id="my_emojis"]');
    });
});

describe('EmojiPicker wiring', () => {
    const src = readFileSync(resolve(__dirname, './EmojiPicker.tsx'), 'utf8');
    it('passes the order to emoji-mart and keeps its original-category list current', () => {
        expect(src).toMatch(/categories=\{categoryOrder\}/);
        // Every custom category of this open (server, My Emojis and the Other-servers group).
        expect(src).toMatch(/const categories = \[\.\.\.built\.categories, \.\.\.others\.categories\]/);
        expect(src).toMatch(/syncOriginalCategories\(categories\)/);
        expect(src).toMatch(/emptySectionHideCss\(emptyTabs\)/);
    });
});
