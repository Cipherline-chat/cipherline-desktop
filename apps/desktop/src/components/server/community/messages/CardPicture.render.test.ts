// @vitest-environment jsdom
/**
 * The card builder's picture picker, through the REAL builder, preview, explicit-image guard and use dialogs. Stubbed: the network (axios), the
 * toast, the sealed post, the shrinker (`reencodeThumb`: needs a canvas), the attachment uploader, and the classifier model.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { Permissions } from '@cipherline/shared';

(globalThis as { Blob: unknown }).Blob = NodeBlob;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({ matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;

const get = vi.fn(); const post = vi.fn(); const put = vi.fn(); const del = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a) } }));
const push = vi.fn();
vi.mock('../../../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));
vi.mock('../../../../contexts/AuthContext', () => ({ useAuth: () => ({ deviceId: 'dev1', token: 'tok' }) }));
vi.mock('../../../../utils/openExternalLink', () => ({ openExternalLink: () => ({ ok: true }) }));

const mem = new Map<string, string>();
vi.mock('../../../../utils/secureLocalStore', () => {
    const s = {
        whenAccountReady: async () => {}, isLocked: () => false,
        getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); },
    };
    return { default: s, secureLocalStore: s };
});
const postContentNow = vi.fn(); const pinAsInfoCard = vi.fn();
vi.mock('../../../../utils/channelSeal', () => ({
    postContentNow: (...a: unknown[]) => postContentNow(...a), pinAsInfoCard: (...a: unknown[]) => pinAsInfoCard(...a),
    sealChannelContent: async () => ({ epoch: 1, nonce_b64: 'n', ciphertext_b64: 'c', signature_b64: 's' }),
}));

const shrink = vi.hoisted(() => ({ reencode: vi.fn() }));
vi.mock('../../../../utils/linkEmbeds/thumb', async (orig) => ({ ...(await orig<object>()), reencodeThumb: (...a: unknown[]) => shrink.reencode(...a) }));
const uploader = vi.hoisted(() => ({ upload: vi.fn(), made: vi.fn() }));
vi.mock('../../../../utils/linkEmbeds/uploadThumb', () => ({ createThumbUploader: (t: unknown) => { uploader.made(t); return uploader.upload; } }));
const classify = vi.hoisted(() => ({ image: vi.fn(), video: vi.fn() }));
vi.mock('../../../../utils/explicitBlur/client', async (orig) => ({
    ...(await orig<object>()),
    explicitClassifier: { classifyImageUrl: classify.image, classifyVideoUrl: classify.video },
}));

const { MessagesPanel } = await import('./MessagesPanel');
const { draftsKey, parseSaved } = await import('./messagesModel');
const { ExplicitViewContext } = await import('../../../explicit/ExplicitContext');
const { verdictCache, resetRevealsForTests } = await import('../../../../utils/explicitBlur/verdictCache');
const { PICTURE_COPY } = await import('../../../messageCard/cardPicture');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CH = '7d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f62';
const channels = [{ channel_id: CH, name: 'rules', kind: 'text' }];
const REF = { attachment_id: '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a', file_key_b64: 'A'.repeat(43) + '=', file_nonce_b64: 'B'.repeat(16), byte_size: 4000 };
const CLEAR = { Drawing: 0.1, Hentai: 0, Neutral: 0.88, Porn: 0.01, Sexy: 0.01 };

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const webp = (n: number) => { const b = new Uint8Array(n); b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]); return b; };
const encoded = (n = 4000, w = 640, h = 360) => ({ blob: new NodeBlob([webp(n)]), mime: 'image/webp', width: w, height: h });
const fileOf = (bytes: Uint8Array, name = 'p.png') => new NodeFile([bytes], name) as unknown as File;

/** jsdom has no image decoder: the picker opens the bytes before shrinking them (to tell a damaged file from a too-big one). */
const decode = vi.fn(async () => ({ close() {} }));
(globalThis as { createImageBitmap?: unknown }).createImageBitmap = (...a: unknown[]) => (decode as (...x: unknown[]) => Promise<unknown>)(...a);

let root: Root; let host: HTMLDivElement;
beforeEach(() => {
    decode.mockReset(); decode.mockResolvedValue({ close() {} });
    [get, post, put, del, push, postContentNow, pinAsInfoCard, shrink.reencode, uploader.upload, uploader.made, classify.image].forEach(m => m.mockReset());
    mem.clear(); resetRevealsForTests(); verdictCache.clear();
    get.mockImplementation(async (url: string) => {
        if (/\/scheduled-messages$/.test(url)) return { data: { pending_migration: false, messages: [], series: [], refill_below: 4 } };
        throw new Error('unexpected GET ' + url);
    });
    shrink.reencode.mockResolvedValue(encoded());
    uploader.upload.mockResolvedValue(REF);
    classify.image.mockImplementation((u: string, k?: string) => verdictCache.resolve(k ?? u, async () => CLEAR as never));
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const settle = async (n = 12) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const q = (s: string) => document.querySelector<HTMLElement>(s);
const qa = (s: string) => Array.from(document.querySelectorAll<HTMLElement>(s));
const btn = (re: RegExp) => qa('button').find(b => re.test(b.textContent ?? '') || re.test(b.getAttribute('aria-label') ?? ''));
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const type = async (el: HTMLInputElement, v: string) => {
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
};
const choose = async (f: File) => {
    const input = q('[data-testid="msg-picture-input"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [f], configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle();
};
/** The builder, opened in a SERVER view (where the blur applies under the default "In servers only"). */
async function start() {
    const view = { scope: 'server' as const, selfUserId: 'u1' };
    await act(async () => {
        root.render(React.createElement(ExplicitViewContext.Provider, { value: view },
            React.createElement(MessagesPanel, { server: { server_id: SID, name: 'Game night' }, token: 'tok', userId: 'u1', myPermissions: Permissions.MANAGE_SERVER, roles: [], channels } as never)));
    });
    await settle();
    await click(btn(/New card/));
    await type(document.getElementById('msg-title') as HTMLInputElement, 'Rules');
}
const useDialogGo = (label: RegExp) => qa('[data-testid="msg-use-dialog"] button').find(b => label.test(b.textContent ?? ''));

describe('Add picture', () => {
    it('starts with an Add picture button and says what it takes; nothing is drawn in the preview', async () => {
        await start();
        expect(btn(/Add picture/)).toBeTruthy();
        expect(q('[data-testid="msg-picture"]')!.textContent).toMatch(/PNG, JPEG or WebP/);
        expect(q('[data-testid="msg-preview"] [data-testid="icard-img"]')).toBeNull();
        expect((q('[data-testid="msg-picture-input"]') as HTMLInputElement).accept).toBe('image/png,image/jpeg,image/webp');
    });

    it('a chosen picture is shrunk on this device and appears in the preview as it is (viewers never classify; a card carries no label)', async () => {
        await start();
        await choose(fileOf(PNG));
        expect(shrink.reencode).toHaveBeenCalledTimes(1);
        expect(q('[data-testid="msg-picture-label"]')!.textContent).toContain('Picture added');
        expect(q('[data-testid="msg-picture-label"]')!.textContent).toContain('640 × 360');
        const img = q('[data-testid="msg-preview"] [data-testid="icard-img"] img') as HTMLImageElement;
        expect(img.src.startsWith('data:image/webp;base64,')).toBe(true);
        expect(q('[data-testid="msg-preview"] .cl-xb')).toBeNull();
        expect(classify.image).not.toHaveBeenCalled();
        expect(uploader.upload).not.toHaveBeenCalled(); // nothing leaves this device until the card is used
    });
});

describe('error states', () => {
    it('wrong type: says so, attaches nothing, and the same file can be tried again', async () => {
        await start();
        await choose(fileOf(GIF, 'party.gif'));
        expect(q('[data-testid="msg-picture-error"]')!.textContent).toContain(PICTURE_COPY.type);
        expect(shrink.reencode).not.toHaveBeenCalled();
        expect(q('[data-testid="msg-preview"] [data-testid="icard-img"]')).toBeNull();
        expect(btn(/Add picture/)).toBeTruthy();
        expect((q('[data-testid="msg-picture-input"]') as HTMLInputElement).value).toBe('');
    });

    it('too big after compression: says the 150 KB limit, attaches nothing', async () => {
        shrink.reencode.mockResolvedValue(null);
        await start();
        await choose(fileOf(PNG));
        expect(q('[data-testid="msg-picture-error"]')!.textContent).toContain('150 KB');
        expect(q('[data-testid="msg-preview"] [data-testid="icard-img"]')).toBeNull();
        expect(q('[data-testid="msg-picture-error"]')!.getAttribute('role')).toBe('alert');
    });

    it('a damaged file (right header, cannot be opened): says it could not be read, not "too big"', async () => {
        decode.mockRejectedValue(new Error('bad image'));
        await start();
        await choose(fileOf(PNG, 'broken.png'));
        expect(q('[data-testid="msg-picture-error"]')!.textContent).toContain(PICTURE_COPY.unreadable);
        expect(shrink.reencode).not.toHaveBeenCalled();
        expect(q('[data-testid="msg-preview"] [data-testid="icard-img"]')).toBeNull();
    });

    it('a failed attempt keeps the picture already attached, and a later good one clears the error', async () => {
        await start();
        await choose(fileOf(PNG));
        shrink.reencode.mockResolvedValue(null);
        await choose(fileOf(PNG, 'big.png'));
        expect(q('[data-testid="msg-picture-error"]')).not.toBeNull();
        expect(q('[data-testid="msg-preview"] [data-testid="icard-img"]')).not.toBeNull(); // the earlier one is still there
        shrink.reencode.mockResolvedValue(encoded(5000, 800, 400));
        await choose(fileOf(PNG, 'ok.png'));
        expect(q('[data-testid="msg-picture-error"]')).toBeNull();
        expect(q('[data-testid="msg-picture-label"]')!.textContent).toContain('800 × 400');
    });
});

describe('replace and remove', () => {
    it('Replace swaps the picture; Remove takes it out of the card and brings back Add picture', async () => {
        await start();
        await choose(fileOf(PNG));
        shrink.reencode.mockResolvedValue(encoded(6000, 1000, 500));
        await click(btn(/^Replace$/));
        await choose(fileOf(PNG, 'second.png'));
        expect(q('[data-testid="msg-picture-label"]')!.textContent).toContain('1000 × 500');
        await click(btn(/^Remove$/));
        expect(q('[data-testid="msg-preview"] [data-testid="icard-img"]')).toBeNull();
        expect(q('[data-testid="msg-picture-label"]')).toBeNull();
        expect(btn(/Add picture/)).toBeTruthy();
    });
});

describe('using the card uploads the picture to THAT channel, encrypted, and puts the reference in the card', () => {
    it('Post now: uploads to the chosen channel first, then posts a card whose `image` carries the id and key (never the bytes)', async () => {
        postContentNow.mockResolvedValue('m1');
        await start();
        await choose(fileOf(PNG));
        await click(btn(/Post now/));
        await click(useDialogGo(/^Post now$/));
        expect(uploader.made).toHaveBeenCalledWith(expect.objectContaining({ token: 'tok', channelId: CH }));
        expect(uploader.upload).toHaveBeenCalledTimes(1);
        expect(postContentNow).toHaveBeenCalledTimes(1);
        const content = postContentNow.mock.calls[0][0] as { card: { image?: Record<string, unknown> } };
        expect(content.card.image).toMatchObject({ mime: 'image/webp', width: 640, height: 360, ...REF });
        expect(JSON.stringify(content)).not.toContain('UklGR'); // base64 of the RIFF header: the raw picture is not in the message
        expect(uploader.upload.mock.invocationCallOrder[0]).toBeLessThan(postContentNow.mock.invocationCallOrder[0]);
    });

    it('upload failed: says so, posts NOTHING, and the dialog stays so it can be tried again', async () => {
        uploader.upload.mockRejectedValue(new Error('network'));
        await start();
        await choose(fileOf(PNG));
        await click(btn(/Post now/));
        await click(useDialogGo(/^Post now$/));
        expect(q('[data-testid="msg-use-error"]')!.textContent).toBe(PICTURE_COPY.upload);
        expect(postContentNow).not.toHaveBeenCalled();
        expect(q('[data-testid="msg-use-dialog"]')).not.toBeNull();
        uploader.upload.mockResolvedValue(REF);
        postContentNow.mockResolvedValue('m2');
        await click(useDialogGo(/^Post now$/));
        expect(postContentNow).toHaveBeenCalledTimes(1);
    });

    it('Pin as info card saves the picture with the card (its attachment id goes to the pin), so it outlives the relay', async () => {
        postContentNow.mockResolvedValue('m9');
        pinAsInfoCard.mockResolvedValue(undefined);
        await start();
        await choose(fileOf(PNG));
        await click(btn(/Pin as info card/));
        await click(useDialogGo(/Post and pin/));
        expect(pinAsInfoCard).toHaveBeenCalledWith(SID, CH, 'm9', 'top', 'tok', [REF.attachment_id]);
    });

    it('a card with no picture uploads nothing and pins with no attachment list (as before)', async () => {
        postContentNow.mockResolvedValue('m9');
        pinAsInfoCard.mockResolvedValue(undefined);
        await start();
        await click(btn(/Pin as info card/));
        await click(useDialogGo(/Post and pin/));
        expect(uploader.upload).not.toHaveBeenCalled();
        expect(pinAsInfoCard).toHaveBeenCalledWith(SID, CH, 'm9', 'top', 'tok');
    });
});

describe('saved drafts', () => {
    it('keep the picture on this device and bring it back when reopened', async () => {
        await start();
        await choose(fileOf(PNG));
        await click(btn(/Save draft/));
        const saved = parseSaved(mem.get(draftsKey('u1')));
        expect(saved[0].draft.picture).toMatchObject({ mime: 'image/webp', width: 640, height: 360, bytes: 4000 });
        await click(btn(/^Close$/));
        await click(btn(/Open/));
        expect(q('[data-testid="msg-picture-label"]')!.textContent).toContain('Picture added');
        expect(q('[data-testid="msg-preview"] [data-testid="icard-img"]')).not.toBeNull();
    });
});
