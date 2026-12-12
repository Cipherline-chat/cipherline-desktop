import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isLocalAttachmentId, pendingGifContent, uploadGif } from './gifSend';

vi.stubGlobal('window', { crypto: globalThis.crypto, btoa: globalThis.btoa, atob: globalThis.atob });
const file = new File([new Uint8Array([71, 73, 70, 56, 57, 97])], 'cat.gif', { type: 'image/gif' });
type Att = { attachment_id: string; file_key_b64: string; file_nonce_b64: string; content_sha256_b64?: string; client_msg_id: string; mime: string };
const deps = (putStatus = 200) => ({
    apiBase: 'https://api.test/v1',
    token: 't',
    post: vi.fn(async () => ({ data: { attachment_id: 'att-1', upload_url: 'https://media.test/put' } })),
    put: vi.fn(async () => new Response(null, { status: putStatus })) as unknown as typeof fetch,
});

describe('pending library GIF', () => {
    it('shows under a local placeholder id with no key material', () => {
        const c = pendingGifContent('m1', file) as unknown as Att;
        expect(isLocalAttachmentId(c.attachment_id)).toBe(true);
        expect(c.file_key_b64).toBe('');
        expect(isLocalAttachmentId('att-1')).toBe(false);
    });

    it('uploads ciphertext and swaps in the real attachment, keeping the message id', async () => {
        const d = deps();
        const out = await uploadGif(pendingGifContent('m1', file), file, { channelId: 'ch' }, d) as unknown as Att;
        expect(out.client_msg_id).toBe('m1');
        expect(out.attachment_id).toBe('att-1');
        expect(out.file_key_b64).not.toBe('');
        expect(out.file_nonce_b64).not.toBe('');
        const [, init] = vi.mocked(d.put).mock.calls[0];
        const sent = new Uint8Array(await (init!.body as Blob).arrayBuffer());
        expect(sent.length).toBeGreaterThan(file.size); // ciphertext + GCM tag, never the GIF itself
    });

    it('a refused upload throws, so the row is marked failed and no placeholder is sent', async () => {
        await expect(uploadGif(pendingGifContent('m1', file), file, { conversationId: 'c' }, deps(403))).rejects.toThrow('HTTP 403');
    });
});

describe('ChatPane GIF sends are instant', () => {
    const src = readFileSync(resolve(__dirname, '../components/ChatPane.tsx'), 'utf8');
    const block = (a: string, b: string) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));

    it.each([
        ['KLIPY', 'const handleSendKlipyGif = async', 'const handleSendLibraryGif'],
        ['library', 'const handleSendLibraryGif = async', 'Send a sticker (utils/stickers/wire.ts)'],
    ])('%s: the row is shown before any slow work, which runs in the delivery job', (_n, from, to) => {
        const b = block(from, to);
        const beforeShow = b.slice(0, b.indexOf('showSendingRow(content)'));
        expect(b).toContain('showSendingRow(content)');
        // Outside the finalize closure nothing is awaited before the row is on screen.
        expect(beforeShow.replace(/const finalize = async[\s\S]*?\n {8}\};/, '')).not.toContain('await ');
        expect(b.slice(b.indexOf('showSendingRow(content)'))).toContain('enqueueDelivery(');
    });

    it('Retry never sends a placeholder, and the feed never asks the server for one', () => {
        expect(block('const retrySend =', 'const discardUnsent')).toContain('if (unfinished && !reupload)');
        expect(src).toContain('if (isLocalAttachmentId(content.attachment_id)) return;');
    });
});
