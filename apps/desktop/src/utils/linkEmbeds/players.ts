/**
 * Third-party players a READER may mount for a sender's embed (phase 4):
 * Twitch and TikTok; and Instagram, built from the visible link alone. docs/plans/embeds.md §4: "the player (iframe) URL is
 * built by the READER from {provider, id}, never taken from the message".
 *
 *   - `playerIdForLink` derives the id from the VISIBLE link, so a message
 *     cannot make a card for one video and play another: an embed whose
 *     `player.id` differs is refused (a short share link, whose id the reader
 *     cannot know without a request, is the one case where the sender's id is
 *     taken, and it is still checked for shape and only ever framed on the
 *     provider's own player origin).
 *   - `playerFrameSrc` builds the frame URL on an exact, allowlisted origin
 *     (PLAYER_FRAME_ORIGINS). The CSP's frame-src in electron/main.ts lists
 *     exactly these origins and nothing wider; players.test.ts checks both.
 *
 * Twitch's embed requires `parent=<the embedding page's host>`; Twitch then
 * answers with `frame-ancestors http(s)://<parent>:*`. The packaged app is
 * served from http://127.0.0.1:<port>/ (main.ts, a loopback server for dist/)
 * and the dev app from the Vite host; both are `window.location.hostname`.
 * Checked live 2026-11-23: parent=127.0.0.1 → `frame-ancestors
 * http://127.0.0.1:* https://127.0.0.1:*`, and the clip played in the real
 * Electron app (worklog entry).
 */
import { isLinkEmbedPlayerId, type LinkEmbedPlayer } from '@cipherline/shared';
import { instagramRefOf, tikTokRefOf, twitchPlayerId, twitchRefOf, type InstagramRef } from './providerLinks';

export type FramePlayerProvider = 'twitch' | 'tiktok' | 'instagram';

/** The only origins a phase-4 player frame may have. Mirrors the CSP frame-src. */
export const PLAYER_FRAME_ORIGINS: Record<FramePlayerProvider, readonly string[]> = {
    twitch: ['https://clips.twitch.tv', 'https://player.twitch.tv'],
    tiktok: ['https://www.tiktok.com'],
    instagram: ['https://www.instagram.com'],
};

/**
 * The providers a SENDER's `player` may name (the shared contract's list). Instagram is not one: its
 * player is only ever built by the reader from the visible link (instagramPlayerFor), so an older reader
 * keeps the sender's plain picture card and no message can carry an Instagram player id.
 */
export const isFramePlayerProvider = (p: unknown): p is 'twitch' | 'tiktok' => p === 'twitch' || p === 'tiktok';

/** Instagram's player id, `<p|reel>:<shortcode>`, as instagramPlayerFor builds it. */
const INSTAGRAM_PLAYER_ID_RE = /^(?:p|reel):[A-Za-z0-9_-]{5,48}$/;

/**
 * An Instagram post / reel link → the player the READER builds from that link alone (2026-12-05: Instagram's
 * page gives a sender only a picture and a title, and the post's own embed page plays the reel in place).
 */
export function instagramPlayerFor(url: string): { provider: 'instagram'; id: string } | null {
    const ref: InstagramRef | null = instagramRefOf(url);
    return ref ? { provider: 'instagram', id: `${ref.kind}:${ref.code}` } : null;
}

/**
 * The player id the visible link names: a string, `null` when the link is a
 * short share link whose target the reader cannot know, or `undefined` when
 * the link is not that provider's at all.
 */
export function playerIdForLink(provider: FramePlayerProvider, url: string): string | null | undefined {
    if (provider === 'twitch') {
        const ref = twitchRefOf(url);
        return ref ? twitchPlayerId(ref) : undefined;
    }
    if (provider === 'instagram') {
        const p = instagramPlayerFor(url);
        return p ? p.id : undefined;
    }
    const ref = tikTokRefOf(url);
    return ref ? ref.id : undefined;
}

/** The embed's player when the reader trusts it for this link; else null (draw no player). */
export function trustedPlayer(url: string, player: LinkEmbedPlayer | undefined): (LinkEmbedPlayer & { provider: FramePlayerProvider }) | null {
    if (!player || !isFramePlayerProvider(player.provider) || !isLinkEmbedPlayerId(player.provider, player.id)) return null;
    const fromLink = playerIdForLink(player.provider, url);
    if (fromLink === undefined) return null;
    if (fromLink !== null && fromLink !== player.id) return null;
    return player as LinkEmbedPlayer & { provider: FramePlayerProvider };
}

const HOST_RE = /^[a-z0-9.-]{1,253}$/;

/** Twitch's `parent`: the page's own host (127.0.0.1 packaged, the Vite host in dev). */
export function embeddingHost(): string | null {
    const h = typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : '';
    return HOST_RE.test(h) ? h : null;
}

/** The frame URL for a trusted player, built here from `{ provider, id }`; null when it cannot be. */
export function playerFrameSrc(player: { provider: FramePlayerProvider; id: string }, parentHost: string | null): string | null {
    const idOk = player.provider === 'instagram' ? INSTAGRAM_PLAYER_ID_RE.test(player.id) : isLinkEmbedPlayerId(player.provider, player.id);
    if (!idOk) return null;
    let src: string;
    if (player.provider === 'twitch') {
        if (!parentHost || !HOST_RE.test(parentHost)) return null;
        const [kind, value] = [player.id.slice(0, player.id.indexOf(':')), player.id.slice(player.id.indexOf(':') + 1)];
        const q = new URLSearchParams({ parent: parentHost, autoplay: 'true' });
        if (kind === 'clip') src = `https://clips.twitch.tv/embed?clip=${encodeURIComponent(value)}&${q}`;
        else if (kind === 'video') src = `https://player.twitch.tv/?video=v${value}&${q}`;
        else src = `https://player.twitch.tv/?channel=${encodeURIComponent(value)}&${q}`;
    } else if (player.provider === 'instagram') {
        // The post's own embed page (checked live 2026-12-05: framed from 127.0.0.1 with this sandbox, a reel
        // plays in place; Instagram drops its X-Frame-Options for a request that says it is an iframe).
        const [kind, code] = [player.id.slice(0, player.id.indexOf(':')), player.id.slice(player.id.indexOf(':') + 1)];
        src = `https://www.instagram.com/${kind}/${code}/embed/`;
    } else {
        const q = new URLSearchParams({ autoplay: '1', music_info: '1', description: '1', rel: '0' });
        src = `https://www.tiktok.com/player/v1/${player.id}?${q}`;
    }
    // Defence in depth: whatever was built must sit on that provider's own origin.
    try {
        return PLAYER_FRAME_ORIGINS[player.provider].includes(new URL(src).origin) ? src : null;
    } catch {
        return null;
    }
}

/**
 * Instagram's embed page (`/<p|reel>/<code>/embed/`), measured live 2026-12-11 at frame widths 240-800:
 *   - a 54 px header (avatar, name, "View profile") at the top, whatever the width;
 *   - then the media box, exactly as wide as the frame. For a VIDEO (every reel) it is always 4:5
 *     (width × 1.25) and the video sits in it `object-fit: contain`, so a 9:16 reel has black bars at
 *     both sides; for a PHOTO it has the photo's own shape;
 *   - then "View more on Instagram", the like / comment / share row, the like count and the comment box.
 * Shown whole, that is a white Instagram card inside our card (owner 2026-12-11: "looks badddd").
 * So the frame is drawn LARGER than the box and offset so only the media shows: for a reel, exactly
 * the video, no header, no bars, no footer (instagramCrop). Clicks on the visible part still reach
 * Instagram's own player (play / pause in place).
 */
export const INSTAGRAM_HEADER_PX = 54;
/** How far the media runs past each edge of the visible box (CSS px). */
export const INSTAGRAM_BLEED = 1;
/** A video's media box on Instagram's embed page: height = width × this (4:5). */
export const INSTAGRAM_VIDEO_BOX = 1.25;
/** Instagram's photo shapes: 4:5 portrait to 1.91:1 landscape. */
const INSTAGRAM_PHOTO_MIN = 0.8;
const INSTAGRAM_PHOTO_MAX = 1.91;

/**
 * The shape an Instagram embed is drawn in: a reel is its video's shape (the sender's thumbnail is the
 * reel's cover, at the video's own size; 9:16 when unknown); a post is its photo's shape inside
 * Instagram's own range (4:5 when unknown).
 */
export function instagramAspect(kind: 'p' | 'reel', known: number | null | undefined): number {
    const a = typeof known === 'number' && Number.isFinite(known) && known > 0 ? known : null;
    // A reel is a vertical video. Its preview picture is not always the video's shape: Instagram also serves square
    // and wide social-card crops (owner 2026-12-12: a reel drawn in a landscape box), so only a portrait shape is
    // believed and anything wider than 4:5 is drawn 9:16.
    if (kind === 'reel') return verticalAspect(a);
    return Math.min(INSTAGRAM_PHOTO_MAX, Math.max(INSTAGRAM_PHOTO_MIN, a ?? INSTAGRAM_PHOTO_MIN));
}

/** Instagram's tallest photo is 4:5; anything taller is a video (a `/p/` link to a reel). */
export const INSTAGRAM_TALLEST_PHOTO = INSTAGRAM_PHOTO_MIN;

/**
 * The shape a vertical-video player is drawn in (an Instagram reel, a TikTok): the known shape when it is portrait
 * (at most 4:5), else 9:16. A preview picture that is square or wide is a crop of the video, not its shape.
 */
export function verticalAspect(known: number | null | undefined): number {
    const a = typeof known === 'number' && Number.isFinite(known) && known > 0 ? known : null;
    return a !== null && a <= INSTAGRAM_PHOTO_MIN + 1e-9 ? a : 9 / 16;
}

/**
 * Which of Instagram's two embed-page layouts a link shows: a `/reel/` link is a video; a `/p/` link is a video too
 * when its picture is taller than any Instagram photo can be (a reel shared from the feed as `/p/<code>`). The frame
 * URL still follows the link itself; only the crop and the box's shape follow this.
 */
export function instagramLayout(kind: 'p' | 'reel', known: number | null | undefined): 'p' | 'reel' {
    if (kind === 'reel') return 'reel';
    return typeof known === 'number' && Number.isFinite(known) && known > 0 && known < INSTAGRAM_TALLEST_PHOTO - 0.02 ? 'reel' : 'p';
}

export interface InstagramCrop {
    /** The embed page's frame size. */
    frameW: number;
    frameH: number;
    /** Where the frame sits inside the visible box (≤ 0: shifted up / left). */
    left: number;
    top: number;
    /** The visible box's height for the given width. */
    boxH: number;
}

/**
 * How to frame Instagram's embed page so a box `width` wide shows only the media of shape `aspect`.
 *   reel, aspect ≤ 4:5   the video fills the 4:5 box's height and is centred: the frame is widened so the
 *                        video alone is `width` wide, and shifted left by half the bars.
 *   reel, aspect > 4:5   the video fills the box's width and is centred vertically: shift up past the
 *                        header and the top bar.
 *   post (photo)         the box is the photo itself: shift up past the header.
 * The frame is tall enough that the whole page fits without an inner scroll bar.
 */
export function instagramCrop(kind: 'p' | 'reel', boxW: number, aspect: number): InstagramCrop {
    const r = (n: number) => Math.round(n * 100) / 100;
    const a = instagramAspect(kind, aspect);
    // The media is laid out INSTAGRAM_BLEED px past every edge of the box, so a rounding seam at a fractional device
    // scale can never show a line of Instagram's white page (seen at 1.5×, 2026-12-11).
    const width = Math.max(boxW + 2 * INSTAGRAM_BLEED, (boxW / a + 2 * INSTAGRAM_BLEED) * a);
    const boxH = width / a;
    const padX = (width - boxW) / 2, padY = (boxH - boxW / a) / 2;
    let frameW = width;
    let left = 0;
    let top = -INSTAGRAM_HEADER_PX;
    if (kind === 'reel') {
        if (a <= 1 / INSTAGRAM_VIDEO_BOX) {
            frameW = width / (INSTAGRAM_VIDEO_BOX * a);
            left = -(frameW - width) / 2;
        } else {
            top -= (frameW * INSTAGRAM_VIDEO_BOX - boxH) / 2;
        }
    }
    // Header + the tallest media box (4:5) + "View more", likes and the comment box (~160 px) + slack.
    const frameH = INSTAGRAM_HEADER_PX + frameW * INSTAGRAM_VIDEO_BOX + 240;
    return { frameW: r(frameW), frameH: r(frameH), left: r(left - padX), top: r(top - padY), boxH: r(boxW / a) };
}

/** The player's natural shape: TikTok is a vertical 9:16 video; Instagram depends on the post (instagramAspect). */
export function playerAspect(provider: Exclude<FramePlayerProvider, 'instagram'>): number {
    return provider === 'tiktok' ? 9 / 16 : 16 / 9;
}

/**
 * An Instagram page's og:title is `<name> on Instagram: "<caption>"` (or just `<name> on Instagram`): split
 * it into the caption (the title) and the name (the byline). Anything else is left as it is.
 */
export function splitInstagramTitle(t: string | undefined): { title?: string; author?: string } {
    if (!t) return {};
    const m = /^([\s\S]{1,200}?) on Instagram(?:: [\u0022\u201c]([\s\S]*?)[\u0022\u201d]?)?$/.exec(t.trim());
    if (!m) return { title: t };
    const caption = m[2]?.trim();
    return { author: m[1].trim(), ...(caption ? { title: caption } : {}) };
}
