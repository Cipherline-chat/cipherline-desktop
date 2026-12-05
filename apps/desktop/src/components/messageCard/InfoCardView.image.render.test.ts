// @vitest-environment jsdom
/**
 * The card's PICTURE as members see it: it goes through the same encrypted-attachment path as a link embed thumbnail (`useEmbedThumb`,
 * stubbed here for its three states) and through the same on-device explicit-image guard as a chat image (the REAL guard + hook, with only the
 * classifier model stubbed). Loading, failed and size-limit states never hide the card's words or buttons.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The dialog a role-menu button opens uses ClModal, whose spring module reads matchMedia at import.
vi.hoisted(() => {
    (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
});

const store = vi.hoisted(() => new Map<string, string>());
vi.mock('../../utils/secureLocalStore', () => ({
    default: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } },
}));
const classify = vi.hoisted(() => ({ image: vi.fn(), video: vi.fn() }));
vi.mock('../../utils/explicitBlur/client', async (orig) => ({
    ...(await orig<object>()),
    explicitClassifier: { classifyImageUrl: classify.image, classifyVideoUrl: classify.video },
}));
vi.mock('../../utils/openExternalLink', () => ({ openExternalLink: () => ({ ok: true }) }));
const thumb = vi.hoisted(() => ({ state: { url: null as string | null, failed: false }, seen: [] as unknown[] }));
vi.mock('../embeds/useEmbedThumb', () => ({ useEmbedThumb: (img: unknown) => { thumb.seen.push(img); return thumb.state; } }));

const { InfoCardView } = await import('./InfoCardView');
const { ExplicitViewContext } = await import('../explicit/ExplicitContext');
const { verdictCache, resetRevealsForTests } = await import('../../utils/explicitBlur/verdictCache');
const { updateExplicitBlurSettings } = await import('../../utils/explicitBlur/settings');
type View = import('../explicit/ExplicitContext').ExplicitViewValue;

const IMG = { mime: 'image/webp', width: 640, height: 360, attachment_id: '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a', file_key_b64: 'A'.repeat(43) + '=', file_nonce_b64: 'B'.repeat(16), byte_size: 48_000 };
const MENU = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CLEAR = { Drawing: 0.1, Hentai: 0, Neutral: 0.88, Porn: 0.01, Sexy: 0.01 };
const card = (extra: Record<string, unknown> = {}) => ({ card: { title: 'Rules', body: 'Be kind.', image: IMG, buttons: [{ kind: 'link', label: 'Read more', url: 'https://example.com/r' }, { kind: 'role_menu', label: 'Pick roles', menu_id: MENU }], ...extra }, fallback_text: 'Rules' });

let root: Root; let host: HTMLDivElement;
beforeEach(() => {
    store.clear(); resetRevealsForTests(); verdictCache.clear(); classify.image.mockReset();
    thumb.state = { url: null, failed: false }; thumb.seen = [];
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const q = (s: string) => host.querySelector<HTMLElement>(s);
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const mount = (content: unknown, view: View = { scope: 'server', selfUserId: 'me' }, props: Record<string, unknown> = {}) =>
    act(() => { root.render(React.createElement(ExplicitViewContext.Provider, { value: view }, React.createElement(InfoCardView, { content, ...props }))); });
let n = 0;
const freshUrl = () => `blob:card-${++n}-${Math.random().toString(36).slice(2)}`;
const answer = (scores: unknown) => classify.image.mockImplementation((u: string, k?: string) => verdictCache.resolve(k ?? u, async () => scores as never));

describe('card picture: states', () => {
    it('loading: a placeholder of the picture\'s own proportions (no layout jump); the words and buttons are already there', async () => {
        thumb.state = { url: null, failed: false };
        await mount(card());
        const ph = q('[data-testid="icard-img-loading"]')!;
        expect(ph.getAttribute('role')).toBe('status');
        expect(ph.getAttribute('aria-label')).toBe('Loading the picture');
        expect(ph.style.aspectRatio).toBe('640 / 360');
        expect(q('img')).toBeNull();
        expect(q('.icard-title')!.textContent).toBe('Rules');
        expect(host.querySelectorAll('.icard-btn')).toHaveLength(2);
    });

    it('failed (deleted attachment, bad key, not the declared image): a quiet note, the card is otherwise whole', async () => {
        thumb.state = { url: null, failed: true };
        await mount(card());
        expect(q('[data-testid="icard-img-failed"]')!.textContent).toContain('The picture could not be shown.');
        expect(q('img')).toBeNull();
        expect(q('.icard-title')!.textContent).toBe('Rules');
        expect(q('.icard-body')!.textContent).toBe('Be kind.');
        expect(host.querySelectorAll('.icard-btn')).toHaveLength(2);
    });

    it('a card with no picture draws no picture area and never calls the thumbnail path', async () => {
        await mount(card({ image: undefined }));
        expect(q('[data-testid="icard-img"]')).toBeNull();
        expect(q('[data-testid="icard-img-loading"]')).toBeNull();
        expect(thumb.seen).toEqual([]);
    });

    it('the thumbnail path gets the validated picture reference (key + nonce stay inside the message, nothing is fetched by URL)', async () => {
        await mount(card());
        expect(thumb.seen[0]).toMatchObject({ attachment_id: IMG.attachment_id, file_key_b64: IMG.file_key_b64, mime: 'image/webp', byte_size: 48_000 });
    });

    it('size limits: a picture over the 150 KB cap or 4096 px cap makes the whole card its plain fallback, and no picture is requested', async () => {
        for (const bad of [{ ...IMG, byte_size: 150 * 1024 + 1 }, { ...IMG, width: 5000 }]) {
            thumb.seen = [];
            await mount(card({ image: bad }));
            expect(q('[data-fallback="true"]')).not.toBeNull();
            expect(q('img')).toBeNull();
            expect(thumb.seen).toEqual([]);
        }
    });

    it('a decrypted picture is drawn as a plain <img> of the blob URL with its declared size, decorative alt, not draggable', async () => {
        thumb.state = { url: freshUrl(), failed: false };
        answer(CLEAR);
        await mount(card());
        await flush();
        const img = q('img.icard-img-el') as HTMLImageElement;
        expect(img.getAttribute('src')).toBe(thumb.state.url);
        expect(img.getAttribute('width')).toBe('640');
        expect(img.getAttribute('height')).toBe('360');
        expect(img.getAttribute('alt')).toBe('');
        expect(img.getAttribute('draggable')).toBe('false');
    });
});

describe('card picture: no viewer-side classification (D3a)', () => {
    it('is shown as it is: no guard, and the classifier is never asked, whatever the viewer\'s setting or the server\'s rule', async () => {
        updateExplicitBlurSettings({ mode: 'everywhere', level: 'strict', action: 'block' });
        thumb.state = { url: freshUrl(), failed: false };
        await mount(card(), { scope: 'server', selfUserId: 'me', serverId: 's1', channelId: 'c1', serverForcesBlur: () => true, serverBlocksExplicit: () => true });
        await flush();
        expect(q('.cl-xb')).toBeNull();
        expect(q('[data-testid="icard-img"] img')).not.toBeNull();
        expect(classify.image).not.toHaveBeenCalled();
    });
});
