/**
 * Using a server's custom emoji OUTSIDE that server (a DM, a group, another
 * server): it travels as a PERSONAL-style emoji, its bytes inside the
 * end-to-end encrypted message, exactly like My Emojis and like a server
 * sticker sent elsewhere (stickers/bytes.ts serverStickerAsPersonal).
 *
 * Why not just send the `<:name:UUID>` token: the blob is readable only by
 * members of its server (docs/custom-emoji-design.md, Non-goals), so anyone
 * else would see a broken emoji. Widening that ACL was rejected: it would
 * tell the API where each emoji is used. This way the API sees nothing new,
 * the token carries no server id, and recipients verify the bytes against
 * the content-hash id (personalEmoji/token.ts) like any personal emoji.
 *
 * The image is the one the server already processed (square, <=128 px) and
 * checked for explicit content at upload.
 */
import { personalEmojis } from '../personalEmoji/service';
import {
    PERSONAL_EMOJI_MAX_BYTES, isAnimatedImage, isPersonalEmojiName, personalEmojiIdFromBytes, sniffImageMime,
    suggestEmojiName,
} from '../personalEmoji/token';
import { loadEmojiUrl, type EmojiImageRef } from '../serverEmojiLoader';

export type CarryResult =
    | { ok: true; id: string; name: string }
    | { ok: false; reason: 'unavailable' | 'too_large' };

/** Pure: is this picked custom emoji id one of the open server's own? */
export function isOwnServerEmoji(id: string, ownIds: ReadonlySet<string>): boolean {
    return ownIds.has(id);
}

/** Pure check of the decoded bytes; the mime and animation come from the bytes, never the row. */
export function checkCarryBytes(bytes: Uint8Array | null): { ok: true; mime: NonNullable<ReturnType<typeof sniffImageMime>> } | { ok: false; reason: 'unavailable' | 'too_large' } {
    if (!bytes || bytes.length === 0) return { ok: false, reason: 'unavailable' };
    if (bytes.length > PERSONAL_EMOJI_MAX_BYTES) return { ok: false, reason: 'too_large' };
    const mime = sniffImageMime(bytes);
    return mime ? { ok: true, mime } : { ok: false, reason: 'unavailable' };
}

/**
 * The server emoji's image, filed in the on-device personal store under its
 * content-hash id. The caller then uses `<:name:p_...>` like a My Emoji.
 */
export async function serverEmojiAsPersonal(
    ref: EmojiImageRef,
    rawName: string,
    token: string,
    deps: { load?: typeof loadEmojiUrl; fetchBytes?: (url: string) => Promise<Uint8Array | null> } = {},
): Promise<CarryResult> {
    const load = deps.load ?? loadEmojiUrl;
    const fetchBytes = deps.fetchBytes ?? (async (url: string) => {
        try { return new Uint8Array(await (await fetch(url)).arrayBuffer()); } catch { return null; }
    });
    const url = await load(ref, token, 'visible');
    const bytes = url ? await fetchBytes(url) : null;
    const checked = checkCarryBytes(bytes);
    if (!checked.ok || !bytes) return { ok: false, reason: checked.ok ? 'unavailable' : checked.reason };
    const name = isPersonalEmojiName(rawName) ? rawName : suggestEmojiName(rawName);
    const id = await personalEmojiIdFromBytes(bytes);
    const store = personalEmojis().store;
    await store.put(id, bytes, { mime: checked.mime, animated: isAnimatedImage(bytes, checked.mime), name });
    if (!store.has(id)) return { ok: false, reason: 'unavailable' };
    return { ok: true, id, name };
}
