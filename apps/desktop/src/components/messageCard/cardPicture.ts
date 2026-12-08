/**
 * The card builder's picture (InfoCard.image, packages/shared/info-card.ts), pure and unit-tested in cardPicture.test.ts.
 *
 * Choosing a picture shrinks and RE-ENCODES it on this device (the same helper link-embed thumbnails use: utils/linkEmbeds/thumb.ts
 * `reencodeThumb`: decode, draw on a fresh canvas, encode a new WebP, which drops EXIF/GPS and anything that is not pixels) to fit the
 * 150 KB / 4096 px limit the readers enforce. The result is kept IN THE DRAFT as `picture` (bytes, base64) and previewed straight away.
 * It is uploaded only when the card is used (posted, pinned or scheduled), because an attachment belongs to ONE channel and the builder does
 * not know the channel until then. The upload is the ordinary encrypted attachment path (utils/linkEmbeds/uploadThumb.ts): AES-256-GCM on
 * this device, the key and nonce go into the card's E2EE content as `image`, the server holds ciphertext of an unnamed blob.
 */
import { LINK_EMBED_THUMB_MAX_BYTES, LINK_EMBED_THUMB_MAX_SIDE, LINK_EMBED_THUMB_MIMES, sanitizeEmbedImage, type EmbedImage, type LinkEmbedThumbMime } from '@cipherline/shared';
import type { EncodedThumb } from '../../utils/linkEmbeds/thumb';
import type { ThumbUploader } from '../../utils/linkEmbeds/prepare';
import type { CardDraft } from './infoCardModel';
import { t } from '../../i18n';

/** A picture waiting for its channel: already within the readers' limits. */
export interface DraftPicture { mime: LinkEmbedThumbMime; width: number; height: number; /** Standard base64 of the encoded bytes. */ b64: string; bytes: number }

/** Largest file we even try to decode (a huge photo would stall the renderer; nobody needs a card picture from 40 MB). */
export const CARD_PICTURE_MAX_INPUT_BYTES = 25 * 1024 * 1024;
/** The types a person may choose. Decoding sniffs the real bytes, so a renamed file is judged by what it is. */
export const CARD_PICTURE_ACCEPT = 'image/png,image/jpeg,image/webp';
/** Longest edge after shrinking: a card is drawn at most ~460 px wide, so this is 2x for HiDPI. */
export const CARD_PICTURE_MAX_EDGE = 920;

export type PictureFailure = 'type' | 'too_big' | 'unreadable' | 'upload';

/** One plain sentence per failure, ready for an `aria-live` region. */
export const PICTURE_COPY: Record<PictureFailure, string> = {
    get type() { return t('That isn’t a PNG, JPEG or WebP picture. Choose one of those.'); },
    get too_big() { return t('Couldn’t make that picture small enough (the limit is {round} KB). Try a smaller or simpler picture.', { round: Math.round(LINK_EMBED_THUMB_MAX_BYTES / 1024) }); },
    get unreadable() { return t('Couldn’t read that file. Try another picture.'); },
    get upload() { return t('Couldn’t upload the picture, so nothing was posted. Check your connection and try again.'); },
};

export type PictureResult = { ok: true; picture: DraftPicture } | { ok: false; reason: Exclude<PictureFailure, 'upload'> };

export interface PicturePrepDeps {
    /**
     * `reencodeThumb` (decode + fresh WebP within the cap); injected so the logic runs without a canvas. `'undecodable'`: the bytes have the right
     * magic number but are not a picture the browser can open (a damaged file). `null`: it opened but would not fit the cap after every shrink.
     */
    reencode: (bytes: Uint8Array, maxEdge: number) => Promise<EncodedThumb | null | 'undecodable'>;
    /** `sniffImageMime` over the first bytes. */
    sniff: (head: Uint8Array) => string | null;
    toBase64: (b: Uint8Array) => string;
}

const ALLOWED_SNIFF = new Set(['image/png', 'image/jpeg', 'image/webp']);

/** A chosen file -> a draft picture, or the reason it cannot be one. Never throws. */
export async function prepareCardPicture(file: Blob, deps: PicturePrepDeps): Promise<PictureResult> {
    if (file.size > CARD_PICTURE_MAX_INPUT_BYTES) return { ok: false, reason: 'too_big' };
    let bytes: Uint8Array;
    try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { return { ok: false, reason: 'unreadable' }; }
    if (bytes.length === 0) return { ok: false, reason: 'unreadable' };
    const kind = deps.sniff(bytes.subarray(0, 16));
    if (!kind || !ALLOWED_SNIFF.has(kind)) return { ok: false, reason: 'type' };
    let enc: EncodedThumb | null | 'undecodable';
    try { enc = await deps.reencode(bytes, CARD_PICTURE_MAX_EDGE); } catch { enc = null; }
    if (enc === 'undecodable') return { ok: false, reason: 'unreadable' };
    // It opened but will not fit the cap after every step of shrinking (or the shrinker itself failed): pick a smaller or simpler picture.
    if (!enc) return { ok: false, reason: 'too_big' };
    let out: Uint8Array;
    try { out = new Uint8Array(await enc.blob.arrayBuffer()); } catch { return { ok: false, reason: 'unreadable' }; }
    const picture: DraftPicture = { mime: enc.mime, width: enc.width, height: enc.height, b64: deps.toBase64(out), bytes: out.length };
    if (!pictureFits(picture)) return { ok: false, reason: 'too_big' };
    return { ok: true, picture };
}

/** Within what every reader enforces (type, 4096 px, 150 KB). */
export function pictureFits(p: Pick<DraftPicture, 'mime' | 'width' | 'height' | 'bytes'>): boolean {
    return (LINK_EMBED_THUMB_MIMES as readonly string[]).includes(p.mime)
        && Number.isInteger(p.width) && p.width >= 1 && p.width <= LINK_EMBED_THUMB_MAX_SIDE
        && Number.isInteger(p.height) && p.height >= 1 && p.height <= LINK_EMBED_THUMB_MAX_SIDE
        && Number.isInteger(p.bytes) && p.bytes >= 1 && p.bytes <= LINK_EMBED_THUMB_MAX_BYTES;
}

/** A stored draft's `picture`, made safe: the shape, the limits, and bytes that really are the declared image. Null when anything is off. */
export function cleanPicture(x: unknown, sniff: (head: Uint8Array) => string | null, fromBase64: (s: string) => Uint8Array): DraftPicture | null {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
    const o = x as Record<string, unknown>;
    if (typeof o.b64 !== 'string' || o.b64.length > Math.ceil(LINK_EMBED_THUMB_MAX_BYTES / 3) * 4 + 8 || !/^[A-Za-z0-9+/]+={0,2}$/.test(o.b64)) return null;
    let bytes: Uint8Array;
    try { bytes = fromBase64(o.b64); } catch { return null; }
    const p: DraftPicture = { mime: o.mime as LinkEmbedThumbMime, width: o.width as number, height: o.height as number, b64: o.b64, bytes: bytes.length };
    if (!pictureFits(p)) return null;
    return sniff(bytes.subarray(0, 16)) === p.mime ? p : null;
}

/** `data:` URL for the preview: local, never fetched, and the on-device explicit-image guard accepts it. */
export const pictureDataUrl = (p: DraftPicture): string => `data:${p.mime};base64,${p.b64}`;

/** Cache key for the guard so a re-render of the same picture reuses its verdict and any reveal. */
export const pictureCacheKey = (p: DraftPicture): string => `card-local:${p.bytes}:${p.b64.slice(0, 40)}:${p.b64.slice(-24)}`;

export const pictureLabel = (p: DraftPicture): string => t('{width} × {height} · {max} KB', { width: p.width, height: p.height, max: Math.max(1, Math.round(p.bytes / 1024)) });

export class CardPictureUploadError extends Error { readonly code = 'upload' as const; }

const b64ToBlob = (b64: string, mime: string): Blob => {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return new Blob([out as BlobPart], { type: mime });
};

/**
 * The draft ready to post into ONE channel: a local `picture` is uploaded (encrypted) and replaced by the `image` reference that goes into the
 * card's E2EE content. A draft with no local picture comes back unchanged (it may still carry an `image` the card already had). Throws
 * `CardPictureUploadError` when the upload fails, and the card is then not posted at all (never a card that silently lost its picture).
 */
export async function withUploadedPicture(draft: CardDraft, upload: ThumbUploader): Promise<CardDraft> {
    const p = draft.picture;
    if (!p) return draft;
    let ref: Awaited<ReturnType<ThumbUploader>>;
    try { ref = await upload(b64ToBlob(p.b64, p.mime)); } catch { throw new CardPictureUploadError('upload failed'); }
    const image: EmbedImage = {
        mime: p.mime, width: p.width, height: p.height,
        attachment_id: ref.attachment_id, file_key_b64: ref.file_key_b64, file_nonce_b64: ref.file_nonce_b64, byte_size: ref.byte_size ?? p.bytes,
    };
    // The same validator every reader runs: a reference that would be refused is a failed upload, not a broken card.
    if (!sanitizeEmbedImage(image)) throw new CardPictureUploadError('invalid reference');
    const { picture: _gone, ...rest } = draft;
    void _gone;
    return { ...rest, image };
}

/** The attachment ids a card's picture holds (for pinning, so the picture outlives the relay with the message). */
export const pictureAttachmentIds = (d: Pick<CardDraft, 'image'>): string[] => (d.image?.attachment_id ? [d.image.attachment_id] : []);
