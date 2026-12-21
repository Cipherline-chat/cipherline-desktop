import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, Blob>();
const download = vi.fn();
const decrypt = vi.fn();
vi.mock('./attachmentCache', () => ({
    getEncryptedAttachment: async (id: string) => store.get(id) ?? null,
    putEncryptedAttachment: async (id: string, b: Blob) => { store.set(id, b); },
    deleteEncryptedAttachment: async (id: string) => { store.delete(id); },
}));
vi.mock('./attachmentDownload', () => ({ downloadEncryptedAttachment: (...a: unknown[]) => download(...a) }));
vi.mock('./crypto', () => ({ importKeyFromBase64: async (k: string) => { if (k === 'bad') throw new Error('x'); return k; }, decryptBlob: (...a: unknown[]) => decrypt(...a) }));

import { fetchAndDecryptAttachment, AttachmentOpenError } from './attachmentOpen';

const c = { attachment_id: 'a1', file_key_b64: 'k', file_nonce_b64: 'n', mime: 'image/png' };
const good = new Blob(['good']), bad = new Blob(['bad']);

beforeEach(() => {
    store.clear(); download.mockReset(); decrypt.mockReset();
    decrypt.mockImplementation(async (b: Blob) => { if (b === bad) throw new DOMException('x', 'OperationError'); return new Blob(['img']); });
});

describe('fetchAndDecryptAttachment', () => {
    it('drops a damaged cached copy and refetches', async () => {
        store.set('a1', bad); download.mockResolvedValue(good);
        await expect(fetchAndDecryptAttachment(c, 't', 'b')).resolves.toBeInstanceOf(Blob);
        expect(download).toHaveBeenCalledTimes(1);
        expect(store.get('a1')).toBe(good);
    });
    it('fresh (Retry) never reads the cached copy', async () => {
        store.set('a1', good); download.mockResolvedValue(good);
        await fetchAndDecryptAttachment(c, 't', 'b', { fresh: true });
        expect(download).toHaveBeenCalledTimes(1);
    });
    it('does not cache a download that fails to decrypt, and names the reason', async () => {
        download.mockResolvedValue(bad);
        await expect(fetchAndDecryptAttachment(c, 't', 'b')).rejects.toMatchObject({ reason: 'ciphertext_mismatch' });
        expect(store.has('a1')).toBe(false);
    });
    it('missing / invalid key and empty download have their own reasons', async () => {
        await expect(fetchAndDecryptAttachment({ ...c, file_key_b64: undefined }, 't', 'b')).rejects.toMatchObject({ reason: 'key_missing' });
        await expect(fetchAndDecryptAttachment({ ...c, file_key_b64: 'bad' }, 't', 'b')).rejects.toBeInstanceOf(AttachmentOpenError);
        download.mockResolvedValue(new Blob([]));
        await expect(fetchAndDecryptAttachment(c, 't', 'b')).rejects.toMatchObject({ reason: 'empty_download' });
    });
});
