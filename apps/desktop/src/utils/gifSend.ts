/**
 * Sending a GIF from the device library without making the sender wait.
 *
 * The row goes into the feed the moment the GIF is picked, drawn from the bytes
 * already in memory under a LOCAL placeholder attachment id. The encrypt +
 * upload runs behind it (inside the delivery job, so send order is kept) and
 * the row is then patched to the real attachment. The placeholder never goes on
 * the wire and is never asked of the server.
 */
import { generateAesGcmKey, encryptBlob, exportKeyToBase64 } from './crypto';
import { hashFileForCommitment } from './franking';
import { buildAttachmentInitiateBody } from './attachmentInitiate';
import type { ClientContent } from '@cipherline/shared';

const LOCAL_PREFIX = 'local-';
/** A ceiling on the upload: it holds this chat's send lane, so it must end. */
const UPLOAD_TIMEOUT_MS = 60_000;
const INITIATE_TIMEOUT_MS = 20_000;

export const isLocalAttachmentId = (id: unknown): boolean => typeof id === 'string' && id.startsWith(LOCAL_PREFIX);

const mimeOf = (file: File) => file.type || 'application/octet-stream';

/** What the feed shows while the upload runs. */
export function pendingGifContent(clientMsgId: string, file: File): ClientContent {
    return {
        client_msg_id: clientMsgId,
        type: 'attachment',
        attachment_id: `${LOCAL_PREFIX}${clientMsgId}`,
        filename: file.name,
        byte_size: file.size,
        mime: mimeOf(file),
        file_key_b64: '',
        file_nonce_b64: '',
        enc_alg: 'aes256gcm',
        chunk_size: 0,
    } as ClientContent;
}

export interface GifUploadDeps {
    apiBase: string;
    token: string;
    post: (url: string, body: unknown, config: { headers: Record<string, string>; timeout: number }) => Promise<{ data: { attachment_id: string; upload_url: string } }>;
    put?: typeof fetch;
}

/** Encrypt the GIF and upload the ciphertext; resolves the content to send. */
export async function uploadGif(
    pending: ClientContent,
    file: File,
    target: { channelId: string } | { conversationId: string },
    deps: GifUploadDeps,
): Promise<ClientContent> {
    const key = await generateAesGcmKey();
    const { encryptedBlob, ivB64 } = await encryptBlob(file, key);
    const keyB64 = await exportKeyToBase64(key);
    const init = await deps.post(`${deps.apiBase}/attachments/initiate`, buildAttachmentInitiateBody({
        ...target,
        sizeBytes: encryptedBlob.size,
        mimeType: mimeOf(file),
    }), { headers: { Authorization: `Bearer ${deps.token}` }, timeout: INITIATE_TIMEOUT_MS });
    const res = await (deps.put ?? fetch)(init.data.upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': mimeOf(file) },
        body: encryptedBlob,
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Upload failed: HTTP ${res.status}`);
    // Message franking: the plaintext file's SHA-256 rides inside the encrypted content.
    const sha = await hashFileForCommitment(file);
    return {
        ...pending,
        attachment_id: init.data.attachment_id,
        file_key_b64: keyB64,
        file_nonce_b64: ivB64,
        ...(sha ? { content_sha256_b64: sha } : {}),
    } as ClientContent;
}

/**
 * How to run a GIF's upload again, for Retry. Memory only (it holds the GIF's
 * bytes): after a restart there is nothing to retry from and the user picks the
 * GIF again. Module-level so it survives a ChatPane remount.
 */
export const pendingGifUploads = new Map<string, () => Promise<ClientContent | null>>();
