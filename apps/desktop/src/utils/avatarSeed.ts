/**
 * Pictures for the first build after a restart, taken from last session's painted Home copy (utils/homeSnapshot.ts).
 *
 * The copy already carries every picture Home drew, folded into small data: images at their drawn size, and each
 * avatar / server icon <img> carries the attachment id it shows (`data-av-id`). Seeding those here lets the live
 * Home's first build draw the same pictures solid, with no disk read: on a slow PC the encrypted disk restore lands
 * a second or more after the live Home replaces the copy, and the pictures used to drop to letters for that second
 * (avatars-instant, 2026-12-19).
 *
 * A seed is only a stand-in: useEncryptedAvatar still restores the real display copy (from disk or network) and swaps
 * it in. The memory cache always wins over a seed. Nothing here is fetched or decoded; the strings are in memory
 * anyway (they are the copy's own src values) and are dropped with the session's other media.
 */
const seed = new Map<string, string>();

/** The attribute avatar and server-icon pictures carry: the attachment id they show. */
export const AVATAR_ID_ATTR = 'data-av-id';

/** Seed from the painted copy. Keeps the largest picture per id (the same person can be drawn at two sizes). */
export function seedAvatarsFromCopy(root: ParentNode): number {
    let n = 0;
    for (const img of Array.from(root.querySelectorAll(`img[${AVATAR_ID_ATTR}]`))) {
        const id = img.getAttribute(AVATAR_ID_ATTR);
        const src = img.getAttribute('src');
        if (!id || !src || !src.startsWith('data:image/')) continue;
        const had = seed.get(id);
        if (!had) n++;
        if (!had || src.length > had.length) seed.set(id, src);
    }
    return n;
}

export function peekAvatarSeed(id: string | null | undefined): string | null {
    return id ? (seed.get(id) ?? null) : null;
}

export function clearAvatarSeed(): void {
    seed.clear();
}
