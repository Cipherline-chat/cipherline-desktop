/**
 * Fetch + decrypt one attachment, self-healing a bad local copy.
 *
 * Owner report 2026-12-20: on a freshly signed-in device one image showed a red
 * "Couldn't decrypt" card whose Retry never worked, while every other device
 * showed it fine (and it later loaded by itself). The attachment's file key
 * rides inside the message, so a channel key was never involved; the failure is
 * the CIPHERTEXT. Retry re-read the same locally cached encrypted copy (a
 * history transfer from another device writes those copies, and a download is
 * cached BEFORE it is proven to decrypt), so a short / damaged copy failed
 * identically on every Retry until something evicted it.
 *
 * Now: a failure on a cached copy drops that copy and fetches a fresh one once,
 * and a fetched copy is only cached after it decrypts. Failures carry a clear
 * reason code instead of the browser's "operation-specific reason".
 */
import { getEncryptedAttachment, putEncryptedAttachment, deleteEncryptedAttachment } from './attachmentCache';
import { downloadEncryptedAttachment, type DownloadOptions } from './attachmentDownload';
import { decryptBlob, importKeyFromBase64 } from './crypto';

export type AttachmentOpenReason = 'key_missing' | 'key_invalid' | 'cache_damaged' | 'ciphertext_mismatch' | 'empty_download';

export class AttachmentOpenError extends Error {
    reason: AttachmentOpenReason;
    constructor(reason: AttachmentOpenReason, message: string) {
        super(message);
        this.name = 'AttachmentOpenError';
        this.reason = reason;
    }
}

export function describeOpenError(err: AttachmentOpenError): string {
    switch (err.reason) {
        case 'key_missing': return 'This message has no file key (sent incomplete). Ask the sender to resend it';
        case 'key_invalid': return 'The file key in this message is unreadable. Ask the sender to resend it';
        case 'cache_damaged': return 'The saved copy on this device was damaged. Retry downloads a fresh one';
        case 'ciphertext_mismatch': return 'The downloaded file does not match its key. Retry downloads it again';
        case 'empty_download': return 'The download came back empty. Retry downloads it again';
    }
}

export interface AttachmentContentLike {
    attachment_id: string; file_key_b64?: string; file_nonce_b64: string | null; mime: string;
}

async function decryptWith(content: AttachmentContentLike, enc: Blob): Promise<Blob> {
    if (!content.file_key_b64) throw new AttachmentOpenError('key_missing', 'no file key');
    let key: CryptoKey;
    try { key = await importKeyFromBase64(content.file_key_b64); }
    catch { throw new AttachmentOpenError('key_invalid', 'bad key'); }
    return decryptBlob(enc, key, content.file_nonce_b64, content.mime);
}

/** `fresh` skips the local copy (Retry). Throws AttachmentDownloadError / AttachmentOpenError. */
export async function fetchAndDecryptAttachment(
    content: AttachmentContentLike, token: string, apiBase: string,
    opts: { fresh?: boolean; download?: DownloadOptions; onFetching?: () => void } = {},
): Promise<Blob> {
    const id = content.attachment_id;
    // A key problem is the message's, not the file's: say so before any download.
    if (!content.file_key_b64) throw new AttachmentOpenError('key_missing', 'no file key');
    try { await importKeyFromBase64(content.file_key_b64); }
    catch { throw new AttachmentOpenError('key_invalid', 'bad key'); }
    if (!opts.fresh) {
        const cached = await getEncryptedAttachment(id);
        if (cached && cached.size > 0) {
            try { return await decryptWith(content, cached); }
            catch (e) {
                if (e instanceof AttachmentOpenError) throw e; // key problems are not the copy's fault
                // Damaged or stale local copy: drop it and fall through to a fresh download.
                await deleteEncryptedAttachment(id);
            }
        } else if (cached) await deleteEncryptedAttachment(id);
    } else {
        await deleteEncryptedAttachment(id);
    }
    opts.onFetching?.();
    const enc = await downloadEncryptedAttachment(id, token, apiBase, opts.download);
    if (enc.size === 0) throw new AttachmentOpenError('empty_download', 'empty');
    let out: Blob;
    try { out = await decryptWith(content, enc); }
    catch (e) {
        if (e instanceof AttachmentOpenError) throw e;
        throw new AttachmentOpenError('ciphertext_mismatch', e instanceof Error ? e.message : 'decrypt failed');
    }
    putEncryptedAttachment(id, enc).catch(e => console.warn('[cache] write failed', e)); // only after it proved good
    return out;
}
