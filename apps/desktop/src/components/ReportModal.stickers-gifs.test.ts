// @vitest-environment jsdom
/**
 * Report dialog + stickers and KLIPY GIFs (owner 2026-12-05: "make sure stickers and
 * custom emojis are working in reports too, as well as GIFs"). Custom emoji are covered
 * by ReportModal.emoji.test.ts; this file covers the other two the same way, through the
 * real franking build: what the dialog shows and what it sends.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { frankForSend, ingestInboundFranking, type ReportedMessageRef } from '../utils/franking';
import { personalEmojiIdFromBytes } from '../utils/personalEmoji/token';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
let urlCounter = 0;
URL.createObjectURL = () => `blob:emoji-${++urlCounter}`;
URL.revokeObjectURL = () => {};

const post = vi.fn();
vi.mock('axios', () => ({ default: { post: (...a: unknown[]) => post(...a) } }));
// The real EmojiImage decrypts through the network loader; the preview only needs to know it was asked.
vi.mock('./server/EmojiImage', () => ({
    EmojiImage: (p: { name: string; attachmentId: string }) => React.createElement('img', { 'data-testid': 'server-emoji-img', alt: p.name, 'data-att': p.attachmentId }),
    EmojiPlaceholder: () => null,
    MissingEmojiPlaceholder: () => null,
}));
const { ReportModal } = await import('./ReportModal');
const { emojiListCache } = await import('../utils/emojiListCache');

const SENDER = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const DEVICE = '1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e';
const CONV = '2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f';
const SRV_EMOJI = '0f1e2d3c-4b5a-4968-8776-655443322110';
const png = (n: number) => { const b = new Uint8Array(24); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); b[8] = n; return b; };

async function receivedMessage(content: object, franked = true): Promise<ReportedMessageRef> {
    if (!franked) return { content, franking: null, sender_user_id: SENDER };
    const sent = await frankForSend(JSON.stringify(content), { contextKind: 'dm', contextId: CONV, senderUserId: SENDER, senderDeviceId: DEVICE });
    const wire = { c: sent.commitment_b64!, t: Buffer.alloc(32, 2).toString('base64'), kid: 'k1', ts: Date.now() };
    const { content: stored, franking } = ingestInboundFranking(JSON.parse(sent.contentJson), {
        wire, contextKind: 'dm', contextId: CONV, senderUserId: SENDER, senderDeviceId: DEVICE,
    });
    return { content: stored, franking, sender_user_id: SENDER };
}

let root: Root;
let host: HTMLDivElement;
let mine: { id: string; bytes: Uint8Array };
let notHere: { id: string; bytes: Uint8Array };
let store: { read: ReturnType<typeof vi.fn> };
beforeEach(async () => {
    vi.useFakeTimers();
    post.mockReset();
    urlCounter = 0;
    mine = { bytes: png(1), id: '' };
    mine.id = await personalEmojiIdFromBytes(mine.bytes);
    notHere = { bytes: png(2), id: '' };
    notHere.id = await personalEmojiIdFromBytes(notHere.bytes);
    store = { read: vi.fn(async (id: string) => (id === mine.id ? mine.bytes : null)) };
    emojiListCache.set('srv-1', [{
        emoji_id: SRV_EMOJI, server_id: 'srv-1', name: 'clown', attachment_id: 'att-1', key_b64: 'k', nonce_b64: 'n',
        animated: false, created_by: null, created_at: '2026-11-01T00:00:00Z',
    }]);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; emojiListCache.delete('srv-1'); vi.useRealTimers(); });

async function settle(n = 8) { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); }
/** The personal-emoji image is decrypted asynchronously (WebCrypto + blob URL), which on a loaded machine can take
 *  longer than a fixed number of microtask ticks. Wait (fake-timer aware) until the message preview has drawn it. */
async function waitForEmojiPreview() {
    await vi.waitFor(async () => {
        await act(async () => { await Promise.resolve(); });
        if (!document.querySelector('[data-testid="report-verified-text"] [data-testid="report-emoji-img"]')) throw new Error('emoji preview not drawn yet');
    }, { timeout: 15_000, interval: 20 });
}
async function mount(props: Record<string, unknown> = {}) {
    await act(async () => {
        root.render(React.createElement(ReportModal, { targetUserId: SENDER, targetUsername: 'Mira', token: 'tok', onClose: () => {}, emojiStore: store, ...props } as never));
    });
    await act(async () => { vi.advanceTimersByTime(80); });
    await settle();
}
async function pickReason(label = 'Harassment') {
    await act(async () => { (document.querySelector('button.selt') as HTMLButtonElement).click(); });
    const opt = [...document.querySelectorAll('[role="option"]')].find(o => o.textContent?.includes(label)) as HTMLButtonElement;
    await act(async () => { opt.click(); });
    await act(async () => { vi.advanceTimersByTime(400); });
    await settle();
}
async function submit() {
    await act(async () => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await settle(12);
}
const emojiCalls = () => post.mock.calls.filter(c => /\/reports\/[^/]+\/emoji\?/.test(String(c[0]))) as [string, Blob, { headers: Record<string, string> }][];
const rows = () => [...document.querySelectorAll('[data-testid="report-emoji-row"]')] as HTMLElement[];

const SRV_ID = '7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d';
const SRV_STICKER = '9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a';

describe('stickers', () => {
    it('a personal sticker: the preview draws it, the verified text carries its token, and its image is uploaded after the report', async () => {
        post.mockImplementation(async (url: string) => (String(url).endsWith('/reports') ? { data: { id: 'r1', evidence: 'verified' } } : { data: {} }));
        await mount({ message: await receivedMessage({ type: 'text', text: '[Sticker: wave]', sticker: { source: 'personal', id: mine.id, name: 'wave', mime: 'image/png' } }) });
        await waitForEmojiPreview();
        const box = document.querySelector('[data-testid="report-verified-text"]')!;
        expect(box.textContent).not.toContain('<:');
        expect(box.querySelector(`[data-testid="report-emoji-img"][data-emoji-id="${mine.id}"]`)).not.toBeNull();
        expect(rows().map(r => r.getAttribute('data-emoji-source'))).toEqual(['personal']);

        await pickReason();
        await submit();
        const body = post.mock.calls.find(c => String(c[0]).endsWith('/reports'))![1] as { franked_message: { kind: string; text: string } };
        expect(body.franked_message.kind).toBe('text');
        expect(body.franked_message.text).toBe(`[Sticker: wave]\n<:wave:${mine.id}>`);
        const calls = emojiCalls();
        expect(calls).toHaveLength(1);
        expect(calls[0][0]).toMatch(new RegExp(`/reports/r1/emoji\\?emoji_id=${mine.id}&emoji_name=wave$`));
        expect(calls[0][1].size).toBe(mine.bytes.length);
        expect(document.body.textContent).toContain('Report sent');
    });

    it('a server sticker: the verified text carries its token and nothing is uploaded (the API copies its own image)', async () => {
        post.mockImplementation(async (url: string) => (String(url).endsWith('/reports') ? { data: { id: 'r1', evidence: 'verified' } } : { data: {} }));
        await mount({ message: await receivedMessage({ type: 'text', text: '[Sticker: party]', sticker: { source: 'server', id: SRV_STICKER, server_id: SRV_ID, name: 'party' } }) });
        await pickReason();
        await submit();
        const body = post.mock.calls.find(c => String(c[0]).endsWith('/reports'))![1] as { franked_message: { kind: string; text: string } };
        expect(body.franked_message.text).toBe(`[Sticker: party]\n<:party:${SRV_STICKER}>`);
        expect(emojiCalls()).toHaveLength(0);
        expect(rows().length === 0 || rows().every(r => r.getAttribute('data-emoji-source') === 'server')).toBe(true);
    });
});

describe('KLIPY GIFs', () => {
    const gif = { type: 'klipy_gif', slug: 'funny-cat', media: { url: 'https://static.klipy.com/ii/x/y.gif', mime: 'image/gif', width: 200, height: 150 } };

    it('the dialog shows the GIF itself (not "[GIF]"), and the report carries the verified KLIPY reference', async () => {
        post.mockImplementation(async (url: string) => (String(url).endsWith('/reports') ? { data: { id: 'r1', evidence: 'verified' } } : { data: {} }));
        await mount({ message: await receivedMessage(gif) });
        const img = document.querySelector('[data-testid="report-gif"]') as HTMLImageElement | null;
        expect(img).not.toBeNull();
        expect(img!.getAttribute('src')).toBe('https://static.klipy.com/ii/x/y.gif');
        expect(img!.getAttribute('referrerpolicy')).toBe('no-referrer');
        expect(document.querySelector('[data-testid="report-verified-text"]')!.textContent).not.toContain('[GIF]');
        await pickReason('Spam');
        await submit();
        const body = post.mock.calls.find(c => String(c[0]).endsWith('/reports'))![1] as { franked_message: { kind: string; klipy: { slug: string; url: string } } };
        expect(body.franked_message.kind).toBe('klipy_gif');
        expect(body.franked_message.klipy).toEqual({ slug: 'funny-cat', url: 'https://static.klipy.com/ii/x/y.gif' });
        expect(emojiCalls()).toHaveLength(0);
    });

    it('a GIF reference that is not on KLIPY\'s media hosts is never loaded: the dialog falls back to "[GIF]"', async () => {
        await mount({ message: await receivedMessage({ ...gif, media: { ...gif.media, url: 'https://evil.example/x.gif' } }) });
        expect(document.querySelector('[data-testid="report-gif"]')).toBeNull();
        expect(document.querySelector('[data-testid="report-verified-text"]')!.textContent).toBe('[GIF]');
    });
});
