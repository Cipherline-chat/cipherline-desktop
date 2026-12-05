// @vitest-environment jsdom
/** The card as members see it: plain text only, safe links through the leaving-Cipherline gate, a refused card shows its fallback text. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The dialog a role-menu button opens uses ClModal, whose spring module reads matchMedia at import.
vi.hoisted(() => {
    (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
});

const open = vi.fn((_url: string, _o?: unknown) => ({ ok: true }) as { ok: boolean; reason?: string });
vi.mock('../../utils/openExternalLink', () => ({ openExternalLink: (u: string, o?: unknown) => open(u, o) }));

const { InfoCardView } = await import('./InfoCardView');
const MENU = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';

let root: Root; let host: HTMLDivElement;
beforeEach(() => { open.mockClear(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const render = (el: React.ReactElement) => act(async () => { root.render(el); });
const q = (s: string) => host.querySelector<HTMLElement>(s);

describe('InfoCardView', () => {
    const card = { title: 'Rules', body: 'Be kind.', color: '#3ecf8e', buttons: [{ kind: 'link', label: 'Read more', url: 'https://example.com/rules' }, { kind: 'role_menu', label: 'Pick roles', menu_id: MENU }] };

    it('draws title, body, accent and buttons', async () => {
        await render(React.createElement(InfoCardView, { content: { card, fallback_text: 'Rules' } }));
        expect(q('.icard-title')?.textContent).toBe('Rules');
        expect(q('.icard-body')?.textContent).toBe('Be kind.');
        expect(q('.icard')?.style.getPropertyValue('--icard-accent')).toBe('#3ecf8e');
        expect(host.querySelectorAll('.icard-btn')).toHaveLength(2);
    });
    it('a link button asks the shared gate to open the exact link; a refusal is reported', async () => {
        const refused = vi.fn();
        await render(React.createElement(InfoCardView, { content: { card, fallback_text: 'x' }, onLinkRefused: refused }));
        await act(async () => { q('[data-kind="link"]')!.click(); });
        expect(open).toHaveBeenCalledWith('https://example.com/rules', { label: 'Read more' });
        open.mockReturnValueOnce({ ok: false, reason: 'blocked' });
        await act(async () => { q('[data-kind="link"]')!.click(); });
        expect(refused).toHaveBeenCalledWith('blocked');
    });
    it('a role-menu button is disabled without a host, and hands over the id with one', async () => {
        await render(React.createElement(InfoCardView, { content: { card, fallback_text: 'x' } }));
        expect((q('[data-kind="role_menu"]') as HTMLButtonElement).disabled).toBe(true);
        const onMenu = vi.fn();
        await render(React.createElement(InfoCardView, { content: { card, fallback_text: 'x' }, onOpenRoleMenu: onMenu }));
        await act(async () => { q('[data-kind="role_menu"]')!.click(); });
        expect(onMenu).toHaveBeenCalledWith(MENU);
    });
    it('markup in the words is text, never HTML', async () => {
        const evil = { title: '<b>bold</b>', body: '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script> [link](https://evil.example)', buttons: [] };
        await render(React.createElement(InfoCardView, { content: { card: evil, fallback_text: 'x' } }));
        expect(q('.icard-title')?.textContent).toBe('<b>bold</b>');
        expect(host.querySelector('img, script, b, a')).toBeNull();
        expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    });
    it('a javascript: link makes the whole card degrade to its fallback text, with no button at all', async () => {
        const bad = { title: 'x', body: '', buttons: [{ kind: 'link', label: 'go', url: 'javascript:alert(1)' }] };
        await render(React.createElement(InfoCardView, { content: { card: bad, fallback_text: 'The plain words' } }));
        expect(q('[data-fallback="true"]')).not.toBeNull();
        expect(q('.icard-body')?.textContent).toBe('The plain words');
        expect(host.querySelector('button')).toBeNull();
    });
    it('nothing usable at all still renders a sentence, not the raw object', async () => {
        await render(React.createElement(InfoCardView, { content: { type: 'card' } }));
        expect(host.textContent).toContain('A card that could not be shown.');
        expect(host.textContent).not.toContain('[object');
    });
});
