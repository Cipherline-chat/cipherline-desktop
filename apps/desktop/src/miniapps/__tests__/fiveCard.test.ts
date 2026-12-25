// A five-letter puzzle's result in chat (contract §30): only exactly the shape Cipherline draws, no letters, the button
// follows the day and whether this member has played it, and old or broken cards still say it in words.
// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { Miniapps } from '@cipherline/shared';
import { parseMiniappCard } from '../cards/cardModel';
import { MiniappCardView } from '../cards/MiniappCardView';
import { markCardDone } from '../cards/cardDone';
import { setMiniappsIdentity } from '../runtime/records';
import { encode, isOp } from '../../../../../packages/miniapps-builtin/partynight/src/ink/codec';

vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
const store = vi.hoisted(() => new Map<string, string>());
vi.mock('../../utils/secureLocalStore', () => {
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
    return { default: s, secureLocalStore: s };
});

const today = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 60_000) / 86_400_000);
const data = (over: Record<string, unknown> = {}) => ({ kind: 'five', day: today(), no: 11, lang: 'en', rows: ['01002', '22222'], streak: 4, ...over });
const content = (d: unknown = data()) => ({ type: 'miniapp_card', install_id: 'inst1', app_id: 'cl.wordnight', title: 'Daily word #11: solved in 2 of 6', body: 'Solved in 2 of 6.', button: { label: "Play today's word", payload: '{"d":1}' }, data: d });

describe('card data at the boundary', () => {
    it('takes the one shape', () => expect(Miniapps.readCardData(data())).toEqual(data()));
    it.each([
        ['seven rows', { rows: Array(7).fill('00000') }], ['no rows', { rows: [] }], ['four marks', { rows: ['0000'] }], ['a letter', { rows: ['crane'] }],
        ['a language we do not have', { lang: 'xx' }], ['a day that is not a number', { day: '5' }], ['an extra field', { word: 'crane' }], ['another kind', { kind: 'six' }],
    ])('refuses %s, and the card keeps its words', (_n, over) => {
        const card = parseMiniappCard(content(data(over)));
        expect(Miniapps.readCardData(data(over))).toBeNull();
        expect(card?.title).toBe('Daily word #11: solved in 2 of 6');
        expect(card?.data).toBeUndefined();
    });
});

describe('the card', () => {
    let el: HTMLElement;
    let root: Root;
    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        store.clear(); setMiniappsIdentity({ userId: 'me', deviceId: 'd' });
        el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
    });
    afterEach(() => { act(() => root.unmount()); el.remove(); setMiniappsIdentity(null); });
    const draw = (c: unknown, mine = false, picture?: string) => act(() => root.render(h(MiniappCardView, {
        content: c, serverId: 's1', player: { name: 'Robin', mine }, ...(picture ? { picture: h('img', { src: picture, alt: '' }) } : {}),
    })));
    const button = () => el.querySelector('.inv-action button')!.textContent;

    it('draws the rows as shapes with a spoken form, the player, the streak and one button, and no emoji', () => {
        draw(content());
        expect(el.querySelector('.inv-five')!.getAttribute('data-rows')).toBe('2');
        expect(el.querySelectorAll('.inv-five circle')).toHaveLength(6);
        expect(el.querySelector('.inv-five')!.getAttribute('aria-label')).toContain('Row 2: 5 in the right place');
        expect(el.textContent).toContain('Solved in 2');
        expect(el.textContent).toContain('Robin');
        expect(el.textContent).toContain('4 day streak');
        expect(el.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
        expect(el.querySelectorAll('button')).toHaveLength(1);
        expect(button()).toBe("Play today's word");
    });
    it('says Not today, and keeps a streak of one to itself', () => {
        draw(content(data({ rows: Array(6).fill('00000'), streak: 1 })));
        expect(el.textContent).toContain('Not today');
        expect(el.textContent).not.toContain('streak');
    });
    it('offers the results once I played it, also while it is on screen, and for my own card', () => {
        draw(content());
        act(() => markCardDone('me', 'inst1', today(), 'en'));
        expect(button()).toBe('See the results');
        store.clear();
        draw(content(), true);
        expect(button()).toBe('See the results');
    });
    it('the next day says it was yesterday\'s word and opens today\'s', () => {
        markCardDone('me', 'inst1', today() - 1, 'en');
        draw(content(data({ day: today() - 1 })));
        expect(el.textContent).toContain("Yesterday's word");
        expect(button()).toBe("Play today's word");
    });
    it('draws a website card with its tile where there is no picture, and the site\'s name (§27)', () => {
        draw({ ...content(undefined), data: undefined, title: 'Lunch menu', site: 'menu.example.org' });
        expect(el.querySelector('.inv-page .mapp-page-standin')!.textContent).toContain('menu.example.org');
        expect(el.querySelectorAll('.inv-action button')).toHaveLength(1);
    });
    it('draws a game, a board, points, a date, a form and a post from their data (§30)', () => {
        const show = (data: unknown) => draw({ ...content(undefined), title: 'Heading', body: 'Said in words.', data });
        show({ kind: 'table', art: 'chess', seats: 2 });
        expect(el.querySelector('.inv-banner [data-art="chess"]')).not.toBeNull();
        show({ kind: 'result', art: 'four', board: { style: 'four', cells: '.'.repeat(40) + 'ab' } });
        expect(el.querySelectorAll('.inv-board [data-c="a"]')).toHaveLength(1);
        show({ kind: 'result', art: 'quiz', players: [{ name: 'Jo', points: 3 }, { name: 'Ada', points: 9 }] });
        expect([...el.querySelectorAll('.inv-name')].map(n => n.textContent)).toEqual(['Ada', 'Jo']);
        expect(el.textContent).not.toContain('Said in words.');
        show({ kind: 'event', date: '2026-12-31' });
        expect(el.querySelector('time.inv-date')!.getAttribute('datetime')).toBe('2026-12-31');
        expect(el.querySelector('.inv-date-day')!.textContent).toBe('31');
        show({ kind: 'form', questions: 9 });
        expect(el.textContent).toContain('9 questions · about 3 min');
        show({ kind: 'form', limited: true });
        expect(el.textContent).not.toContain('questions');
        show({ kind: 'post', replies: 1, by: 'Robin' });
        expect(el.textContent).toContain('Robin · 1 reply');
        show({ kind: 'table', art: 'chess', picture: 'https://example.org/x.png' });
        expect(el.querySelector('[data-art]')).toBeNull();
        expect(el.textContent).toContain('Said in words.');
    });
    it('leaves room for a picture above any other card', () => {
        draw({ ...content(undefined), data: undefined, image: 'file1' }, false, 'blob:page');
        expect(el.querySelector('.inv > img')!.getAttribute('src')).toBe('blob:page');
    });
});

describe('a drawing on a card', () => {
    const op = `sa2${encode([[10, 10], [300, 300]], null)}`;
    const drawing = (over: Record<string, unknown> = {}) => ({ kind: 'drawing', word: 'boat', by: 'Robin', ops: [op, `fc${encode([[5, 5]], null)}`, 'x'], ...over });
    it('takes what the app really writes', () => expect(Miniapps.readCardData(drawing())).toEqual(drawing()));
    it.each([
        ['no steps', { ops: [] }], ['a step that is not one', { ops: ['<svg>'] }], ['a number', { ops: [4] }], ['too many steps', { ops: Array(501).fill('x') }],
        ['too many fills', { ops: Array(41).fill(`fc${encode([[5, 5]], null)}`) }], ['too much ink', { ops: Array(5).fill(`+${'ab'.repeat(1900)}`) }],
        ['no word', { word: ' ' }], ['a very long name', { by: 'x'.repeat(49) }], ['a link', { url: 'https://x' }],
    ])('refuses %s', (_n, over) => expect(Miniapps.readCardData(drawing(over))).toBeNull());
    it('agrees with the app about what a step is', () => {
        for (const s of [op, '+abcd', 'x', 'u', `fl${encode([[1, 1]], null)}`, 'sz9Aaaaa', 'f', '+a b']) {
            expect(Miniapps.readCardData(drawing({ ops: [s] })) !== null).toBe(isOp(s));
        }
    });
});
