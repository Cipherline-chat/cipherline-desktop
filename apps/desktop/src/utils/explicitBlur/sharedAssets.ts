/**
 * Emojis and stickers (server and personal) are SHARED ASSETS: everyone who sees a message, a reaction, a status or the picker sees them, and
 * the uploader's own blur setting says nothing about what the audience wants. So they get two layers of the on-device comfort filter:
 *
 *   1. UPLOAD  -> refused when explicit, whatever the uploader's own blur setting is (sharedAssetGate.ts). Always the STANDARD bar (decision D3:
 *                 0.7 on Porn+Hentai); "Strict" is a personal choice and is never applied to somebody else's upload.
 *   2. DISPLAY -> a custom emoji / sticker already on a server or in a library (uploaded by an older client, or before this rule) is blurred for a
 *                 viewer whose blur applies, exactly like any other image (EncryptedAvatar, EmojiImage, PersonalEmojiImage).
 *
 * Privacy rule: see classifier.ts. Everything here is a local decision; no score, hash or verdict is sent, stored or logged. The only effect of
 * a refusal is that the uploader's OWN app declines to add the file.
 *
 * This file is pure (no React, no worker): frame picking and verdict merging, unit-tested on their own.
 */
import type { ExplicitLabel } from '@cipherline/shared';
import { LABEL_EXPLICIT_THRESHOLD, LABEL_SUGGESTIVE_THRESHOLD, SHARED_ASSET_THRESHOLD, explicitMass, NSFW_CLASS_NAMES, type ExplicitScores } from './classifier';
import { msg } from '../../i18n';

/** Exactly three frames are scored per file (D3a): the 5th, the middle, and the 5th from the end. */
export const SHARED_ASSET_MAX_FRAMES = 3;

/**
 * Which frame indices of an `n`-frame image to score. 10 or more frames: the 5th (index 4), the middle, and the 5th from last (index n-5).
 * Fewer than 10 (where those would collide or sit at the ends anyway): the first, the middle and the last, de-duplicated. A still (or an
 * unknown count) is frame 0. If ANY scored frame crosses a bar the whole file takes that label / is refused.
 */
export function pickFrameIndices(n: number, _max: number = SHARED_ASSET_MAX_FRAMES): number[] {
    if (!Number.isFinite(n) || n <= 1) return [0];
    const count = Math.floor(n);
    const mid = Math.floor((count - 1) / 2);
    const raw = count >= 10 ? [4, mid, count - 5] : [0, mid, count - 1];
    return raw.filter((v, i) => raw.indexOf(v) === i);
}

/**
 * Merge per-frame scores into ONE ExplicitScores so the rest of the filter (isExplicit, the verdict cache, Standard <-> Strict) works on an
 * animation unchanged. The frame with the highest Porn+Hentai is kept as it is, so the Standard verdict is exactly "any frame crossed the bar".
 * Its Sexy mass is raised to the highest Sexy any frame had (capped so the five still sum to at most 1), so Strict never under-counts.
 * Null for no frames.
 */
export function worstFrameScores(frames: readonly ExplicitScores[]): ExplicitScores | null {
    if (frames.length === 0) return null;
    let worst = frames[0];
    let maxSexy = 0;
    for (const f of frames) {
        if (explicitMass(f, 'standard') > explicitMass(worst, 'standard')) worst = f;
        if (f.Sexy > maxSexy) maxSexy = f.Sexy;
    }
    const out = {} as ExplicitScores;
    for (const name of NSFW_CLASS_NAMES) out[name] = worst[name];
    out.Sexy = Math.max(worst.Sexy, Math.min(maxSexy, Math.max(0, 1 - worst.Porn - worst.Hentai)));
    return out;
}

/** Whether a shared picture is refused at upload: Porn + Hentai >= 0.6 (D3a), never the Sexy class, whatever anyone's blur setting is. */
export function isSharedAssetExplicit(scores: ExplicitScores | null | undefined): boolean {
    return !!scores && explicitMass(scores, 'standard') >= SHARED_ASSET_THRESHOLD;
}

/**
 * The label a sender puts on a picture / sticker / GIF it sends (explicit-label.ts). 'explicit' when Porn + Hentai >= 0.45; else 'suggestive'
 * when Porn + Hentai + Sexy >= 0.7; else none. Takes the merged scores of up to three frames (worstFrameScores), so one frame is enough.
 */
export function labelFor(scores: ExplicitScores | null | undefined): ExplicitLabel | null {
    if (!scores) return null;
    if (explicitMass(scores, 'standard') >= LABEL_EXPLICIT_THRESHOLD) return 'explicit';
    if (explicitMass(scores, 'strict') >= LABEL_SUGGESTIVE_THRESHOLD) return 'suggestive';
    return null;
}

export type AssetNoun = 'emoji' | 'sticker' | 'emoji or sticker';

/** Profile pictures / banners / server icons / server banners / group and role pictures: refused, with no "Use anyway". */
export const EXPLICIT_IDENTITY_IMAGE_REFUSAL =
    msg("This picture can't be used. Profile pictures and server images are seen by everyone, so explicit images aren't allowed.");

/** One calm sentence naming the file(s) that were not added. */
export function explicitAssetRefusal(names: readonly string[], noun: AssetNoun = 'emoji or sticker'): string {
    const list = names.map(n => `"${n}"`);
    if (list.length <= 1) {
        return `${list[0] ?? 'This picture'} looks explicit, so it was not added. A custom ${noun} is shown to everyone who sees it.`;
    }
    const shown = list.length > 4 ? `${list.slice(0, 4).join(', ')} and ${list.length - 4} more` : list.join(', ');
    return `${shown} look explicit, so they were not added. A custom ${noun} is shown to everyone who sees it.`;
}
