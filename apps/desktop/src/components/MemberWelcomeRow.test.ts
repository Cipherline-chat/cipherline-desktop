// @vitest-environment jsdom
/**
 * Owner, 2026-12-04: "make sure you can click the thing too and it shows their
 * profile". A click anywhere on a welcome card (avatar, line, name) opens the
 * member's profile, once; the name is the keyboard button for it. A deleted
 * account opens nothing, and finishing a text selection on the card is not a click.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The avatar and decoration pull in the encrypted-media stack; the card's own wiring is what is under test.
const avatarProps: Array<Record<string, unknown>> = [];
vi.mock('./EncryptedAvatar', () => ({ EncryptedAvatar: (p: Record<string, unknown>) => { avatarProps.push(p); return React.createElement('img', { 'data-testid': 'avatar', alt: '' }); } }));
const decorationCalls: unknown[] = [];
vi.mock('./ProfileCosmetics', () => ({ AvatarDecoration: (p: { children: React.ReactNode }) => { decorationCalls.push(p); return React.createElement('span', null, p.children); } }));

import { MemberWelcomeRow, type MemberWelcomeRowProps } from './MemberWelcomeRow';
import { ProfileOpenContext, type OpenProfileFn } from '../contexts/ProfileOpenContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); window.getSelection()?.removeAllRanges(); });

const base: MemberWelcomeRowProps = {
    rowId: '44444444-4444-4444-8444-444444444441', kind: 'join', userId: 'u-mira', name: 'mira', avatarId: 'att-1',
    token: 't', timeLabel: 'Today at 3:42 PM', bypassFriendGate: true,
};
const render = (el: React.ReactElement) => act(() => root.render(el));
const card = (p: Partial<MemberWelcomeRowProps> = {}) => React.createElement(MemberWelcomeRow, { ...base, ...p });
const withOpener = (open: OpenProfileFn, el: React.ReactElement) => React.createElement(ProfileOpenContext.Provider, { value: open }, el);
const click = (el: Element, init: MouseEventInit = {}) =>
    act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: 30, clientY: 40, ...init })); });
const q = (sel: string) => host.querySelector(sel)!;

describe('a welcome card opens the member profile on click', () => {
    it.each([
        ['the avatar', '[data-testid="avatar"]'],
        ['the line', '.cl-welcome__line'],
        ['the name', 'button.cl-welcome__name'],
        ['the eyebrow', '.cl-welcome__eyebrow'],
        ['the card itself', '.cl-welcome'],
    ])('clicking %s opens the profile once, at the click', (_what, sel) => {
        const onOpenProfile = vi.fn();
        render(card({ onOpenProfile }));
        click(q(sel));
        expect(onOpenProfile).toHaveBeenCalledTimes(1);
        expect(onOpenProfile).toHaveBeenCalledWith({ x: 30, y: 40 });
    });

    it("the avatar's own profile click is off when the card opens the profile (one open, with the server context)", () => {
        avatarProps.length = 0;
        render(card({ onOpenProfile: vi.fn() }));
        expect(avatarProps.at(-1)?.disableClickProfile).toBe(true);
        avatarProps.length = 0;
        render(withOpener(vi.fn<OpenProfileFn>(), card()));
        expect(avatarProps.at(-1)?.disableClickProfile).toBe(false);
    });

    it('a leave card opens the profile too', () => {
        const onOpenProfile = vi.fn();
        render(card({ kind: 'leave', onOpenProfile }));
        click(q('[data-testid="avatar"]'));
        expect(onOpenProfile).toHaveBeenCalledTimes(1);
    });

    it('without a handler it falls back to the global profile opener, with the member id', () => {
        const open = vi.fn<OpenProfileFn>();
        render(withOpener(open, card()));
        click(q('[data-testid="avatar"]'));
        expect(open).toHaveBeenCalledWith('u-mira', { x: 30, y: 40 });
    });

    it('the name is a real button (keyboard reachable) and the card shows it is clickable', () => {
        render(card({ onOpenProfile: vi.fn() }));
        expect(q('button.cl-welcome__name').textContent).toBe('mira');
        expect(q('.cl-welcome').classList.contains('cl-welcome--opens')).toBe(true);
    });

    it('a deleted account opens nothing and does not look clickable', () => {
        const onOpenProfile = vi.fn();
        const open = vi.fn<OpenProfileFn>();
        render(withOpener(open, card({ userId: null, name: 'Deleted user', onOpenProfile })));
        click(q('.cl-welcome__line'));
        click(q('.cl-welcome'));
        expect(onOpenProfile).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();
        expect(host.querySelector('button')).toBeNull();
        expect(q('.cl-welcome').classList.contains('cl-welcome--opens')).toBe(false);
    });

    it('finishing a text selection on the card is not a click', () => {
        const onOpenProfile = vi.fn();
        render(card({ onOpenProfile }));
        const line = q('.cl-welcome__line');
        const range = document.createRange();
        range.selectNodeContents(line);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        click(line);
        expect(onOpenProfile).not.toHaveBeenCalled();
        // ...and a plain click afterwards (selection gone) opens it.
        window.getSelection()!.removeAllRanges();
        click(line);
        expect(onOpenProfile).toHaveBeenCalledTimes(1);
    });

    it('a middle / right button click does not open it (right-click is the delete menu)', () => {
        const onOpenProfile = vi.fn();
        render(card({ onOpenProfile }));
        click(q('.cl-welcome__line'), { button: 1 });
        click(q('.cl-welcome__line'), { button: 2 });
        expect(onOpenProfile).not.toHaveBeenCalled();
    });
});

describe('the avatar carries no corner badge (owner, 2026-12-04: "leave that out")', () => {
    it.each([
        ['a join', { kind: 'join' as const }],
        ['a leave', { kind: 'leave' as const }],
        ['a deleted account', { kind: 'join' as const, userId: null, name: 'Deleted user' }],
    ])('%s: the avatar slot holds the avatar and nothing else', (_what, p) => {
        render(card(p));
        expect(host.querySelector('.cl-welcome__badge')).toBeNull();
        expect(host.querySelectorAll('.cl-welcome__av svg')).toHaveLength(0);
        expect(host.querySelectorAll('.cl-welcome svg')).toHaveLength(0);
    });
});

describe('just the picture: no decoration and no ring round it (owner, 2026-12-04: "just do their pic")', () => {
    it.each([
        ['a join', { kind: 'join' as const }],
        ['a leave', { kind: 'leave' as const }],
    ])('%s: the avatar sits straight in its slot, with no decoration wrapper and no ring', (_what, p) => {
        decorationCalls.length = 0;
        render(card(p));
        expect(decorationCalls).toHaveLength(0);
        const slot = q('.cl-welcome__av');
        expect(slot.children).toHaveLength(1);
        expect(slot.firstElementChild?.getAttribute('data-testid')).toBe('avatar');
        expect(host.querySelector('.cl-welcome__deco')).toBeNull();
    });

    it('the stylesheet draws no ring or badge round the avatar', () => {
        const css = readFileSync(join(__dirname, '../styles/member-welcome.css'), 'utf8');
        expect(css).not.toMatch(/cl-welcome__(deco|badge)/);
        const avatarRules = css.match(/[^{}]*cl-welcome__av[^{}]*\{[^}]*\}/g) ?? [];
        expect(avatarRules.length).toBeGreaterThan(0);
        for (const r of avatarRules) expect(r).not.toMatch(/box-shadow|outline|border/);
    });
});
