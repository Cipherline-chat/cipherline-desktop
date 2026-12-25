// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';

vi.hoisted(() => {
    (window as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    });
});
const post = vi.fn();
const del = vi.fn();
vi.mock('axios', () => ({ default: { post: (...a: unknown[]) => post(...a), delete: (...a: unknown[]) => del(...a), isAxiosError: () => false } }));
const opened: string[] = [];
vi.mock('../../../utils/openExternalLink', () => ({ openExternalLink: (u: string) => { opened.push(u); return { ok: /^https:/.test(u) }; } }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push: vi.fn() }) }));
vi.mock('../../../hooks/useUserAchievements', () => ({ useUserAchievements: () => ({ data: { unlocked: [] } }) }));

import { ProfileGamesEditor } from './ProfileGamesEditor';
import { SteamConnect } from './SteamConnect';
import { SteamLinkRow } from './SteamLinkRow';
import { ProfileExtrasSection } from './ProfileExtrasSection';
import { ProfileSteamSection } from './ProfileSteamSection';
import { useSteamConnect } from '../../../hooks/useSteamConnect';
import { ProfileLinksEditor } from './ProfileLinksEditor';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = React.createElement as (...a: any[]) => React.ReactElement;
let host: HTMLDivElement; let root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); post.mockReset(); del.mockReset(); opened.length = 0; });
afterEach(() => { act(() => root.unmount()); host.remove(); });

const type = (el: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setter.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
};
const key = (el: Element, k: string, extra: KeyboardEventInit = {}) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...extra })); });

describe('ProfileGamesEditor (tag input)', () => {
    it('Enter and a comma add; duplicates and over-long names are refused inline', () => {
        const onChange = vi.fn();
        act(() => root.render(h(ProfileGamesEditor, { games: ['Hades'], onChange })));
        const input = host.querySelector<HTMLInputElement>('#pc-game-input')!;
        type(input, 'Celeste'); key(input, 'Enter');
        expect(onChange).toHaveBeenLastCalledWith(['Hades', 'Celeste']);
        type(input, 'Outer Wilds,');
        expect(onChange).toHaveBeenLastCalledWith(['Hades', 'Outer Wilds']);
        type(input, 'hades'); key(input, 'Enter');
        expect(host.querySelector('[role="alert"]')!.textContent).toMatch(/Already on your list/);
        type(input, 'x'.repeat(41)); key(input, 'Enter');
        expect(host.querySelector('[role="alert"]')!.textContent).toMatch(/under 41 characters/);
        expect(onChange).toHaveBeenCalledTimes(2);
        expect(host.textContent).not.toMatch(/filter/i);
    });
    it('Backspace on an empty field removes the last game; full list disables the field', () => {
        const onChange = vi.fn();
        act(() => root.render(h(ProfileGamesEditor, { games: ['A', 'B'], onChange })));
        key(host.querySelector('#pc-game-input')!, 'Backspace');
        expect(onChange).toHaveBeenLastCalledWith(['A']);
        act(() => root.render(h(ProfileGamesEditor, { games: ['1', '2', '3', '4', '5'], onChange })));
        expect(host.querySelector('#pc-game-input')!.hasAttribute('disabled')).toBe(true);
    });
});

describe('SteamConnect', () => {
    it('Connect asks the server for a one-time link and opens it in the browser, then waits', async () => {
        post.mockResolvedValue({ data: { url: 'https://api.cipherline.chat/v1/steam/openid/start?state=abc' } });
        act(() => root.render(h(SteamConnect, { token: 't', userId: 'u', linked: false, card: null, onChanged: vi.fn() })));
        const btn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Connect Steam')!;
        await act(async () => { btn.click(); });
        expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/steam\/link$/), {}, expect.any(Object));
        expect(opened).toEqual(['https://api.cipherline.chat/v1/steam/openid/start?state=abc']);
        expect(host.textContent).toMatch(/Finish in your browser/);
    });
    it('never sends a SteamID; unlink asks first', async () => {
        del.mockResolvedValue({ data: { ok: true } });
        const onChanged = vi.fn();
        act(() => root.render(h(SteamConnect, { token: 't', userId: 'u', linked: true, card: { steam_id: '76561197960287930', persona_name: 'gabe', avatar: null }, onChanged })));
        expect(host.textContent).toMatch(/Verified by Steam/);
        act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Unlink')!.click());
        expect(host.textContent).toMatch(/Unlink\?/);
        await act(async () => { [...host.querySelectorAll('button')].filter((b) => b.textContent === 'Unlink').pop()!.click(); });
        expect(del).toHaveBeenCalledTimes(1);
        expect(onChanged).toHaveBeenCalled();
        expect(JSON.stringify(post.mock.calls)).not.toMatch(/7656119/);
    });
});

describe('Links editor Steam row (verify-only)', () => {
    const steamProps = (over: Record<string, unknown> = {}) => ({
        token: 't', userId: 'u', linked: false, card: null, onChanged: vi.fn(), ...over,
    });
    const btn = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)!;

    it('is the first thing in the editor, ahead of the link chips and the input', () => {
        act(() => root.render(h(ProfileLinksEditor, { links: [{ platform: 'x', handle: 'jack' }], onChange: vi.fn(), steam: steamProps() })));
        const editor = host.querySelector('[data-testid="links-editor"]')!;
        expect(editor.firstElementChild!.getAttribute('data-testid')).toBe('steam-link-row');
    });
    it('not connected: a keyboard-reachable Connect Steam button with the sign-in copy, no text field for Steam', () => {
        act(() => root.render(h(SteamLinkRow, steamProps())));
        expect(host.textContent).toMatch(/Sign in with Steam to show your verified account\./);
        expect(btn('Connect Steam').tagName).toBe('BUTTON');
        expect(btn('Connect Steam').hasAttribute('disabled')).toBe(false);
        expect(host.querySelector('input')).toBeNull();
    });
    it('Connect runs the same flow as the Steam section: one-time link, system browser, then waits (and can cancel)', async () => {
        post.mockResolvedValue({ data: { url: 'https://api.cipherline.chat/v1/steam/openid/start?state=abc' } });
        act(() => root.render(h(SteamLinkRow, steamProps())));
        await act(async () => { btn('Connect Steam').click(); });
        expect(post).toHaveBeenCalledWith(expect.stringMatching(/\/steam\/link$/), {}, expect.any(Object));
        expect(opened).toEqual(['https://api.cipherline.chat/v1/steam/openid/start?state=abc']);
        expect(host.textContent).toMatch(/Finish in your browser/);
        expect(host.querySelector('[data-testid="steam-link-row"]')!.getAttribute('data-state')).toBe('waiting');
        act(() => btn('Cancel').click());
        expect(host.querySelector('[data-testid="steam-link-row"]')!.getAttribute('data-state')).toBe('connect');
    });
    it('a failed start shows an inline error and the button stays usable', async () => {
        post.mockRejectedValue(new Error('down'));
        act(() => root.render(h(SteamLinkRow, steamProps())));
        await act(async () => { btn('Connect Steam').click(); });
        expect(host.querySelector('[role="alert"]')!.textContent).toMatch(/unavailable right now/);
        expect(opened).toEqual([]);
        expect(btn('Connect Steam').hasAttribute('disabled')).toBe(false);
    });
    it('no session: Connect is disabled instead of firing a request', () => {
        act(() => root.render(h(SteamLinkRow, steamProps({ token: null }))));
        expect(btn('Connect Steam').hasAttribute('disabled')).toBe(true);
    });
    it('verified: shows the persona and a tick, and Unlink asks first (never sends a SteamID)', async () => {
        del.mockResolvedValue({ data: { ok: true } });
        const onChanged = vi.fn();
        const card = { steam_id: '76561197960287930', persona_name: 'gabe', avatar: null };
        act(() => root.render(h(ProfileLinksEditor, { links: [], onChange: vi.fn(), steam: steamProps({ linked: true, card, onChanged }) })));
        const row = host.querySelector('[data-testid="steam-link-row"]')!;
        expect(row.getAttribute('data-state')).toBe('verified');
        expect(row.textContent).toContain('gabe');
        expect(row.textContent).toMatch(/Steam, verified/);
        expect(row.querySelector('input')).toBeNull();
        act(() => btn('Unlink').click());
        expect(del).not.toHaveBeenCalled();
        expect(host.textContent).toMatch(/Unlink\?/);
        await act(async () => { [...host.querySelectorAll('button')].filter((b) => b.textContent === 'Unlink').pop()!.click(); });
        expect(del).toHaveBeenCalledTimes(1);
        expect(onChanged).toHaveBeenCalled();
        expect(JSON.stringify(post.mock.calls)).not.toMatch(/7656119/);
    });
    it('the verified row is not one of the removable link chips', () => {
        const card = { steam_id: '76561197960287930', persona_name: 'gabe', avatar: null };
        act(() => root.render(h(ProfileLinksEditor, { links: [{ platform: 'x', handle: 'jack' }], onChange: vi.fn(), steam: steamProps({ linked: true, card }) })));
        expect(host.querySelectorAll('[data-chip]')).toHaveLength(1);
    });
    it('disabled (a save in flight) disables Connect', () => {
        act(() => root.render(h(ProfileLinksEditor, { links: [], disabled: true, onChange: vi.fn(), steam: steamProps() })));
        expect(btn('Connect Steam').hasAttribute('disabled')).toBe(true);
    });
});

describe('Showcase Steam row "Connect Steam" link', () => {
    const Pane = () => {
        const flow = useSteamConnect({ token: 't', userId: 'u', linked: false, onChanged: vi.fn() });
        return h(React.Fragment, null,
            h(ProfileExtrasSection, { token: 't', userId: 'u', saved: { profile_showcase: { blocks: ['steam'], top_achievements: [] } }, onSaved: vi.fn(), steamFlow: flow }),
            h(ProfileSteamSection, { token: 't', userId: 'u', linked: false, onChanged: vi.fn(), flow }));
    };
    it('starts the same sign-in as the Steam account button, and both show the wait; Cancel ends both', async () => {
        post.mockResolvedValue({ data: { url: 'https://api.cipherline.chat/v1/steam/openid/start?state=abc' } });
        act(() => root.render(h(Pane)));
        act(() => { (host.querySelector('.ps-sec-main') as HTMLElement).click(); });
        const pointer = () => host.querySelector('[data-testid="showcase-steam-pointer"]')!;
        const card = () => host.querySelector('[data-testid="steam-connect"]')!;
        await act(async () => { pointer().querySelector('button')!.click(); });
        expect(post).toHaveBeenCalledTimes(1);
        expect(opened).toEqual(['https://api.cipherline.chat/v1/steam/openid/start?state=abc']);
        expect(card().textContent).toMatch(/Finish in your browser/);
        expect(pointer().textContent).toMatch(/Finish in your browser.*Cancel/);
        act(() => { pointer().querySelector('button')!.click(); });
        expect(card().textContent).toMatch(/Connect Steam/);
        expect(pointer().textContent).toMatch(/Connect Steam/);
    });
});
