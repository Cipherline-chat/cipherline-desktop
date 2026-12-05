// @vitest-environment jsdom
/**
 * "Custom CSS for rules and info cards" (2026-11-28): an info card can carry a look, but only ever as the validated card-style OBJECT
 * (packages/shared/card-style.ts). These pin the safety properties the threat model in docs/plans/mod-ux-audit-2026-11-28.md relies on:
 * hostile CSS never becomes a style, a hostile style object is dropped or neutralised by every reader, and a card with a bad style still
 * shows its words.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CARD_STYLE_MAX_BYTES, infoCardProblem, parseCardStyleCss } from '@cipherline/shared';
import { blankCard, cardFromDraft, contentFromDraft } from './infoCardModel';
import { cleanDraft } from '../server/community/messages/messagesModel';
import { rulesCardDraft } from '../server/rules/rulesCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
});
vi.mock('../../utils/openExternalLink', () => ({ openExternalLink: () => ({ ok: true }) }));
const { InfoCardView } = await import('./InfoCardView');

const HOSTILE_CSS = `
  @import url("https://evil.example/x.css");
  @font-face { font-family: x; src: url(https://evil.example/beacon.woff); }
  background: url(https://evil.example/track.png);
  background-image: image-set("https://evil.example/a.png" 1x);
  position: fixed; inset: 0; z-index: 2147483647; top: 0; left: 0; transform: scale(40);
  width: 100vw; height: 100vh; content: "Enter your password";
  behavior: url(x.htc); -moz-binding: url(x.xml); filter: url(#x);
  animation: spin 0.001s infinite; transition: all 0s;
  color: expression(alert(1)); background-color: var(--cl-text);
`;

describe('custom CSS is parsed, never rendered', () => {
    it('hostile CSS yields no positioning, no URLs, no imports, no fonts, no expressions and no custom animation', () => {
        const r = parseCardStyleCss(HOSTILE_CSS);
        const json = JSON.stringify(r.style ?? {});
        for (const bad of ['url', 'http', 'import', 'font-face', 'fixed', 'z-index', 'zIndex', 'transform', 'expression', 'vw', 'vh', 'binding', 'behavior', 'var(', 'password', 'infinite']) {
            expect(json.toLowerCase(), bad).not.toContain(bad.toLowerCase());
        }
        expect(r.declarations.some(d => d.status === 'ignored')).toBe(true);
    });

    it('a draft turns its look into the validated object only; garbage and oversized styles are dropped before posting', () => {
        const good = parseCardStyleCss('background: #1b2a4a; border: 2px solid #f5a524; border-radius: 14px;').style;
        expect(good).toBeTruthy();
        expect(cardFromDraft({ ...blankCard(), title: 'Rules', style: good }).style).toEqual(good);
        expect(cardFromDraft({ ...blankCard(), title: 'Rules', style: { v: 99, position: 'fixed' } as never }).style).toBeUndefined();
        const huge = { ...good!, ['x'.repeat(10)]: 'y'.repeat(CARD_STYLE_MAX_BYTES * 2) } as never;
        expect(cardFromDraft({ ...blankCard(), title: 'Rules', style: huge }).style ?? {}).not.toHaveProperty('x'.repeat(10));
    });

    it('a saved draft keeps a valid look and drops an invalid one', () => {
        const style = parseCardStyleCss('border-radius: 20px; background: #102030;').style;
        expect(cleanDraft({ title: 'a', body: '', buttons: [], style })?.style).toEqual(style);
        expect(cleanDraft({ title: 'a', body: '', buttons: [], style: 'position:fixed' })?.style).toBeUndefined();
    });

    it('a card is never refused for its style (an older or newer style shape still shows the words)', () => {
        expect(infoCardProblem({ title: 'Rules', body: 'Be kind.', style: { v: 99, anything: true } })).toBeNull();
    });
});

describe('a styled card on screen', () => {
    let root: Root; let host: HTMLDivElement;
    beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
    afterEach(() => { act(() => root.unmount()); host.remove(); });
    const render = async (content: unknown) => { await act(async () => { root.render(React.createElement(InfoCardView, { content })); }); };

    it('draws inside the app’s contained card box with only concrete, URL-free inline values', async () => {
        const style = parseCardStyleCss('background: linear-gradient(135deg, #1b2a4a, #3a1b4a); border: 2px solid #f5a524; border-radius: 16px; color: #fff4d6;').style!;
        await render(contentFromDraft({ ...blankCard(), title: 'Rules', body: '1. Be kind.', style }));
        const box = host.querySelector<HTMLElement>('.cl-msg-card');
        expect(box).toBeTruthy();
        expect(host.querySelector('[data-styled="true"] .icard-title')?.textContent).toBe('Rules');
        const inline = box!.getAttribute('style') ?? '';
        expect(inline).not.toMatch(/url\(|position|z-index|transform|@import|expression/i);
    });

    it('a hostile style object is ignored and the plain card shows', async () => {
        await render({ type: 'card', card: { title: 'Rules', body: 'Be kind.', style: { v: 1, position: 'fixed', background: { type: 'solid', color: 'url(https://evil.example/x)' } } }, fallback_text: 'Rules' });
        expect(host.querySelector('.icard-title')?.textContent).toBe('Rules');
        expect(host.innerHTML).not.toMatch(/evil\.example|position:\s*fixed/);
    });
});

describe('Post the rules as a card', () => {
    it('numbers the rules, keeps details, and always fits the card limits', () => {
        const d = rulesCardDraft([{ title: 'Be kind' }, { title: ' ' }, { title: 'No spam', detail: 'Invite links count.' }], 'Game night');
        expect(d.title).toBe('Game night rules');
        expect(d.body).toBe('1. Be kind\n2. No spam\n    Invite links count.');
        const many = Array.from({ length: 25 }, (_, i) => ({ title: `Rule number ${i} `.repeat(6), detail: 'd'.repeat(280) }));
        const big = rulesCardDraft(many);
        expect(big.body.length).toBeLessThanOrEqual(2000);
        expect(big.body).toMatch(/and more/);
    });
});
