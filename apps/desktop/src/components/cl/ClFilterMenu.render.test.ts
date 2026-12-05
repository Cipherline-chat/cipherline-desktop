// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    (window as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    });
});

import { ClFilterMenu } from './ClFilterMenu';

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const OPTS = [
    { value: 'members', label: 'Members', description: 'Joins, bans', count: 4 },
    { value: 'roles', label: 'Roles', count: 2 },
    { value: 'safety', label: 'Safety & reports', count: 0 },
];

function Harness({ multi }: { multi?: boolean }) {
    const [v, setV] = useState<string[]>([]);
    return React.createElement('div', null,
        React.createElement(ClFilterMenu, { label: 'Category', noun: 'categories', options: OPTS, value: v, onChange: setV, multi, clearLabel: multi ? undefined : 'Everything' }),
        React.createElement('output', { 'data-testid': 'val' }, v.join(',')));
}
const pill = () => host.querySelector('button.mk-pill') as HTMLButtonElement;
const items = () => [...document.querySelectorAll<HTMLElement>('[data-mk-item]')];
const val = () => host.querySelector('[data-testid=val]')!.textContent;

describe('ClFilterMenu', () => {
    it('shows its name, opens a portaled listbox on click and shows counts and descriptions', async () => {
        await act(async () => { root.render(React.createElement(Harness)); });
        expect(pill().textContent).toBe('Category');
        await act(async () => { pill().click(); });
        expect(pill().getAttribute('aria-expanded')).toBe('true');
        const menu = document.body.querySelector('.mk-menu')!;
        expect(menu.parentElement).toBe(document.body);          // portaled: no scroll container can clip it
        expect(menu.textContent).toContain('Joins, bans');
        expect(menu.textContent).toContain('Safety & reports');
    });

    it('single-select picks, shows the value on the pill (Lume) and closes', async () => {
        await act(async () => { root.render(React.createElement(Harness)); });
        await act(async () => { pill().click(); });
        const roles = [...document.querySelectorAll<HTMLButtonElement>('[role=option]')].find(b => /Roles/.test(b.textContent ?? ''))!;
        await act(async () => { roles.click(); });
        expect(val()).toBe('roles');
        expect(pill().textContent).toBe('Roles');
        expect(pill().classList.contains('is-active')).toBe(true);
        expect(document.body.querySelector('.mk-menu')).toBeNull();
    });

    it('multi-select stays open after each pick, words the pill, and Clear empties it', async () => {
        await act(async () => { root.render(React.createElement(Harness, { multi: true })); });
        await act(async () => { pill().click(); });
        const click = async (re: RegExp) => { await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('[role=option]')].find(b => re.test(b.textContent ?? ''))!.click(); }); };
        await click(/Members/); await click(/Roles/);
        expect(document.body.querySelector('.mk-menu')).not.toBeNull();
        expect(val()).toBe('members,roles');
        expect(pill().textContent).toBe('2 categories');
        await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('.mk-menu-foot button')].find(b => b.textContent === 'Clear')!.click(); });
        expect(val()).toBe('');
        await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('.mk-menu-foot button')].find(b => b.textContent === 'Done')!.click(); });
        expect(document.body.querySelector('.mk-menu')).toBeNull();
    });

    it('keyboard: ArrowDown opens and focuses the first item, arrows move, Escape closes and returns focus to the pill', async () => {
        await act(async () => { root.render(React.createElement(Harness, { multi: true })); });
        pill().focus();
        await act(async () => { pill().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
        await act(async () => { await new Promise(r => requestAnimationFrame(() => r(null))); });
        expect(document.activeElement).toBe(items()[0]);
        await act(async () => { items()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
        expect(document.activeElement).toBe(items()[1]);
        await act(async () => { items()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        expect(document.body.querySelector('.mk-menu')).toBeNull();
        expect(document.activeElement).toBe(pill());
    });

    it('an empty list says so instead of showing a blank box', async () => {
        await act(async () => { root.render(React.createElement(ClFilterMenu, { label: 'Channel', options: [], value: [], onChange: () => {}, emptyText: 'No channels yet.' })); });
        await act(async () => { pill().click(); });
        expect(document.body.querySelector('.mk-menu')!.textContent).toContain('No channels yet.');
    });
});
