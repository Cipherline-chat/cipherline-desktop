/**
 * Phase-4 provider adapters for the sender-side unfurler (docs/plans/embeds.md
 * §7 phase 4): Twitch, X / Twitter, TikTok, Reddit. Each one fills a draft
 * LinkEmbed from that provider's public, key-less endpoints (checked live,
 * see twitch.ts / x.ts / tiktok.ts / reddit.ts) and fetches its pictures —
 * on the SENDER's device, through the same guarded fetch as every unfurl
 * (pinned-fetch.ts: https only, private ranges refused, no cookies / referrer,
 * bounded), with a per-provider host allowlist on every hop.
 *
 * Fail soft: a provider that refuses or changed shape gives the best card it
 * can (Twitch / TikTok still get a player built from the link alone), never an
 * error the composer would show.
 */
import { fetchTextPinned, openPinned, EMBED_FETCH_UA, EMBED_PREVIEW_UA, type FetchDeps } from '../media-embed/pinned-fetch';
import { parsePageMeta, type PageMeta } from './parse-page';
import { redditRefOf, redditCanonicalUrl, tikTokRefOf, twitchPlayerId, twitchRefOf, xStatusRefOf } from './provider-links';
import { isGenericTwitchShell, twitchFacts, twitchImageHostAllowed, twitchPageHostAllowed, twitchPageUrl } from './twitch';
import { parseTweetResult, parseXOEmbed, syndicationUrl, xOEmbedUrl, type TweetFacts } from './x';
import { parseTikTokOEmbed, parseTikTokPage, tikTokImageHostAllowed, tikTokOEmbedUrl, tikTokPageHostAllowed, tikTokPageVerdict, tikTokTitle, type TikTokFacts } from './tiktok';
import { ChallengeError, withRetry } from './retry';
import {
    parseRedditOEmbed, parseRedditPostJson, redditApiHostAllowed, redditImageHostAllowed, redditJsonUrl, redditOEmbedUrl, redditOldJsonUrl, type RedditFacts,
} from './reddit';

type Ua = typeof EMBED_FETCH_UA | typeof EMBED_PREVIEW_UA;

export interface FetchedImage { bytes: Uint8Array; mime: string }

/** What an adapter hands back: the draft (no pictures) + the pictures' bytes. */
export interface SocialResult {
    embed: Record<string, unknown> & { url: string; kind: 'player' | 'post' };
    image?: FetchedImage;
    icon?: FetchedImage;
    images?: FetchedImage[];
    /**
     * For the shared page fallback (unfurl.ts withPageFallback): whether a read
     * of the link's page is the real page (Twitch's generic app shell is not:
     * its picture is the Twitch logo, not the clip).
     */
    pageUsable?: (page: PageMeta) => boolean;
}

export interface SocialDeps {
    fetchDeps?: FetchDeps;
    /** The guarded image fetch (unfurl.ts fetchImagePinned) with a host policy. */
    fetchImage: (url: string, hostAllowed: (h: string) => boolean, userAgent?: Ua) => Promise<FetchedImage>;
    /** Pause before a retry (Twitch's shell, a transient failure); injectable for tests. */
    sleep?: (ms: number) => Promise<void>;
    /**
     * A request failed TRANSIENTLY on its retry too (retry.ts: a timeout, a
     * reset, a 5xx / 429, a challenge page): the result may be a degraded card
     * that is worth building again later (unfurl.ts marks it `transient`).
     */
    onTransient?: () => void;
    timeoutMs: number;
    /** A provider PAGE that must arrive whole (TikTok's ~400 KB video page); default timeoutMs. */
    pageTimeoutMs?: number;
    htmlMaxBytes: number;
    jsonMaxBytes: number;
}

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const retry = <T>(fn: () => Promise<T>, d: SocialDeps) => withRetry(fn, { sleep: d.sleep, onTransient: d.onTransient });

/** A provider's JSON (tried once more on a transient failure, retry.ts). */
async function json(url: string, hostAllowed: (h: string) => boolean, d: SocialDeps, userAgent?: Ua): Promise<string> {
    return retry(() => jsonOnce(url, hostAllowed, d, userAgent), d);
}

async function jsonOnce(url: string, hostAllowed: (h: string) => boolean, d: SocialDeps, userAgent?: Ua): Promise<string> {
    const { text } = await fetchTextPinned(url, {
        accept: 'application/json',
        allowedTypes: ['application/json', 'text/json', 'text/javascript'],
        maxBytes: d.jsonMaxBytes,
        timeoutMs: d.timeoutMs,
        maxRedirects: 3,
        truncate: false,
        hostAllowed,
        userAgent,
    }, d.fetchDeps);
    return text;
}

/**
 * A provider's page (tried once more on a transient failure, retry.ts).
 * `challenge`: says when a 200 page is a bot / captcha challenge instead of
 * the page (retried once like a 503; the second one is returned as it is).
 * `partialOnTimeout`: a page still arriving at the deadline is handed back as
 * far as it got (the data may already be in it) instead of failing outright.
 */
async function html(url: string, hostAllowed: (h: string) => boolean, d: SocialDeps, opts: { timeoutMs?: number; challenge?: (text: string) => boolean; partialOnTimeout?: boolean } = {}): Promise<{ text: string; finalUrl: string }> {
    let last: { text: string; finalUrl: string } | undefined;
    try {
        return await retry(async () => {
            const got = await htmlOnce(url, hostAllowed, d, opts.timeoutMs ?? d.timeoutMs, opts.partialOnTimeout);
            if (opts.challenge?.(got.text)) { last = got; throw new ChallengeError(); }
            return got;
        }, d);
    } catch (e) {
        if (e instanceof ChallengeError && last) return last;
        throw e;
    }
}

/** Never matches: with `htmlHead`, read to the cap / the end, but hand back what has arrived when the deadline hits. */
const NEVER_STOP = /(?!)/;

async function htmlOnce(url: string, hostAllowed: (h: string) => boolean, d: SocialDeps, timeoutMs: number, partialOnTimeout = false): Promise<{ text: string; finalUrl: string }> {
    const { text, finalUrl } = await fetchTextPinned(url, {
        accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
        allowedTypes: ['text/html', 'application/xhtml+xml'],
        maxBytes: d.htmlMaxBytes,
        timeoutMs,
        maxRedirects: 5,
        truncate: true,
        hostAllowed,
        ...(partialOnTimeout ? { htmlHead: true, stopAt: NEVER_STOP } : {}),
    }, d.fetchDeps);
    return { text, finalUrl };
}

const maybe = async <T>(p: Promise<T>): Promise<T | undefined> => { try { return await p; } catch { return undefined; } };
const pic = (url: string | undefined, ok: (h: string) => boolean, d: SocialDeps) => (url ? maybe(d.fetchImage(url, ok)) : Promise.resolve(undefined));
const defined = <T>(xs: (T | undefined)[]): T[] => xs.filter((x): x is T => x !== undefined);

// ── Twitch ─────────────────────────────────────────────────────────────────

async function twitch(url: string, d: SocialDeps): Promise<SocialResult | null> {
    const ref = twitchRefOf(url);
    if (!ref) return null;
    const embed: SocialResult['embed'] = { url, kind: 'player', site: 'Twitch', player: { provider: 'twitch', id: twitchPlayerId(ref) } };
    const pageUsable = (p: PageMeta) => !isGenericTwitchShell(p);
    let page: ReturnType<typeof parsePageMeta> | undefined;
    let text = '';
    for (let attempt = 0; attempt < 2; attempt++) {
        const got = await maybe(html(twitchPageUrl(ref), twitchPageHostAllowed, d));
        if (got) {
            const p = parsePageMeta(got.text, got.finalUrl);
            if (!isGenericTwitchShell(p)) { page = p; text = got.text; break; }
        }
        if (attempt === 0) await (d.sleep ?? sleepReal)(700);
    }
    const facts = page ? twitchFacts(page, ref, text) : twitchFacts({ largeImage: false }, ref, '');
    const fallbackTitle = ref.kind === 'channel' ? `${facts.author ?? ref.login} on Twitch` : ref.kind === 'video' ? 'Twitch video' : 'Twitch clip';
    Object.assign(embed, {
        title: facts.title ?? fallbackTitle,
        ...(facts.author ? { author: facts.author } : {}),
        ...(facts.tag ? { tag: facts.tag } : {}),
        ...(ref.kind === 'channel' && page?.description ? { description: page.description } : {}),
    });
    if (!page?.image) return { embed, pageUsable };
    // A channel's picture is its profile picture (square): the author's icon, not a video frame.
    const img = await pic(page.image.url, twitchImageHostAllowed, d);
    return ref.kind === 'channel' ? { embed, pageUsable, ...(img ? { icon: img } : {}) } : { embed, pageUsable, ...(img ? { image: img } : {}) };
}

// ── X / Twitter ────────────────────────────────────────────────────────────

const SYNDICATION_HOST = (h: string) => h === 'cdn.syndication.twimg.com';
const XOEMBED_HOST = (h: string) => h === 'publish.x.com' || h === 'publish.twitter.com';
const PBS_HOST = (h: string) => h === 'pbs.twimg.com';

async function x(url: string, d: SocialDeps): Promise<SocialResult | null> {
    const ref = xStatusRefOf(url);
    if (!ref) return null;
    let t: TweetFacts | null = null;
    const body = await maybe(json(syndicationUrl(ref.id), SYNDICATION_HOST, d));
    if (body) t = parseTweetResult(body);
    if (!t) {
        // The oEmbed fallback: words only (no media, no avatar). A deleted tweet has neither.
        const o = await maybe(json(xOEmbedUrl(ref.id, ref.handle), XOEMBED_HOST, d));
        const facts = o ? parseXOEmbed(o) : null;
        if (!facts || !facts.text) return null;
        return { embed: { url, kind: 'post', site: 'X', author: facts.name, author_handle: `@${facts.handle}`, description: facts.text } };
    }
    const embed: SocialResult['embed'] = {
        url, kind: 'post', site: 'X', author: t.name, author_handle: `@${t.handle}`,
        ...(t.text ? { description: t.text } : {}),
        ...(t.createdAt ? { published_at: t.createdAt } : {}),
        ...(t.sensitive ? { nsfw: true } : {}),
        ...(t.video ? {
            media: {
                url: t.video.url, mime: 'video/mp4',
                ...(t.video.width && t.video.height ? { width: t.video.width, height: t.video.height } : {}),
                ...(t.video.durationS ? { duration_s: t.video.durationS } : {}),
                ...(t.video.loop ? { loop: true } : {}),
            },
        } : {}),
    };
    if (!t.text && !t.video && !t.photos.length) return null;
    const [icon, poster, ...photos] = await Promise.all([
        pic(t.avatarUrl, PBS_HOST, d),
        pic(t.video?.poster, PBS_HOST, d),
        ...t.photos.slice(0, 4).map((p) => pic(p.url, PBS_HOST, d)),
    ]);
    const images = defined(photos);
    return { embed, ...(icon ? { icon } : {}), ...(poster ? { image: poster } : {}), ...(images.length ? { images } : {}) };
}

// ── TikTok ─────────────────────────────────────────────────────────────────

const TIKTOK_OEMBED_HOST = (h: string) => h === 'www.tiktok.com';

/**
 * Where a short share link leads, WITHOUT reading its page: the redirect chain's last URL, whatever the page there answers. A consent / bot wall
 * (a 403, or a page with no data) loses nothing: the video's id is already in the URL the chain ended on.
 * The chain stops at the first redirect that names the video (2026-11-28): the landing page itself is never requested here (measured live: its
 * first byte takes 0.6-1.5 s, and the page is read again right after anyway). Tried once more on a transient failure.
 */
async function resolveTikTokShort(url: string, d: SocialDeps): Promise<string | null> {
    try {
        return await retry(async () => {
            const { res, req, finalUrl } = await openPinned(url, {
                headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1' }, maxRedirects: 5, headersTimeoutMs: d.timeoutMs, hostAllowed: tikTokPageHostAllowed,
                stopBefore: (next) => !!tikTokRefOf(next)?.id,
            }, d.fetchDeps);
            res.resume();
            req.destroy();
            return finalUrl;
        }, d);
    } catch { return null; }
}

async function tiktok(url: string, d: SocialDeps): Promise<SocialResult | null> {
    const ref = tikTokRefOf(url);
    if (!ref) return null;
    // A short link names no video until it is followed: take the id from where it lands, so a walled page cannot lose it.
    const landedUrl = ref.short ? await resolveTikTokShort(url, d) : null;
    const landed = landedUrl ? tikTokRefOf(landedUrl) : null;
    const knownId = ref.id ?? landed?.id ?? undefined;
    // TikTok's oEmbed refuses a short link (400) but answers for the video's own address; so does its page.
    const docUrl = ref.short && knownId ? `https://www.tiktok.com/@${landed?.handle ?? ''}/video/${knownId}` : url;
    let facts: TikTokFacts = {};
    const o = await maybe(json(tikTokOEmbedUrl(docUrl), TIKTOK_OEMBED_HOST, d));
    if (o) facts = parseTikTokOEmbed(o) ?? {};
    let id = knownId ?? facts.id;
    if (!facts.caption || !facts.author || !facts.coverUrl || !id) {
        // The data script ends ~395 KB into the ~408 KB page: its own, longer deadline, and what arrived by then is used (measured live
        // 2026-11-28 on a 100 KB/s line: the whole script was in at 4 s, but the 4 s whole-request deadline threw the page away). A 200
        // page with no complete data script (TikTok's verify / challenge page, or one cut short) is asked once more (retry.ts); a page
        // whose data says the video is gone is an answer.
        const page = await maybe(html(docUrl, tikTokPageHostAllowed, d, { timeoutMs: d.pageTimeoutMs, partialOnTimeout: true, challenge: (t) => tikTokPageVerdict(t) === 'challenge' }));
        if (page) {
            const fromPage = parseTikTokPage(page.text) ?? {};
            facts = { ...fromPage, ...Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined)) };
            // The visible link's own id wins; a short link's comes from where it redirected.
            if (!id) id = tikTokRefOf(page.finalUrl)?.id ?? fromPage.id;
        }
    }
    // A short link whose video could not be found cannot get a player: no embed.
    if (!id) return null;
    const handle = facts.handle ?? ref.handle ?? landed?.handle ?? undefined;
    const embed: SocialResult['embed'] = {
        url, kind: 'player', site: 'TikTok', player: { provider: 'tiktok', id },
        title: tikTokTitle(facts.caption) ?? 'TikTok video',
        ...(facts.author ?? handle ? { author: facts.author ?? handle } : {}),
        ...(handle ? { author_handle: `@${handle}` } : {}),
        ...(facts.createdAt ? { published_at: facts.createdAt } : {}),
    };
    const [image, icon] = await Promise.all([pic(facts.coverUrl, tikTokImageHostAllowed, d), pic(facts.avatarUrl, tikTokImageHostAllowed, d)]);
    return { embed, ...(image ? { image } : {}), ...(icon ? { icon } : {}) };
}

// ── Reddit ─────────────────────────────────────────────────────────────────

async function reddit(url: string, d: SocialDeps): Promise<SocialResult | null> {
    const ref = redditRefOf(url);
    if (!ref) return null;
    const canonical = redditCanonicalUrl(ref) ?? url;
    const [o, j] = await Promise.all([
        maybe(json(redditOEmbedUrl(canonical), redditApiHostAllowed, d)),
        ref.id ? maybe(json(redditJsonUrl(ref.id), redditApiHostAllowed, d)) : Promise.resolve(undefined),
    ]);
    const base = o ? parseRedditOEmbed(o) : null;
    let full: RedditFacts | null = j ? parseRedditPostJson(j) : null;
    if (!full && ref.id) {
        // www.reddit.com refuses the post .json to many networks (403 "blocked by
        // network security"); old.reddit.com answers it to the link-preview UA
        // (checked live 2026-11-23 from the dev box, where www's .json is blocked).
        const j2 = await maybe(json(redditOldJsonUrl(ref.id), redditApiHostAllowed, d, EMBED_PREVIEW_UA));
        full = j2 ? parseRedditPostJson(j2) : null;
    }
    const f: Partial<RedditFacts> = { ...(base ?? {}), ...(full ?? {}) };
    if (!f.title && !f.author) return null;
    const sub = f.sub ?? ref.sub ?? undefined;
    const video = full?.video;
    const embed: SocialResult['embed'] = {
        url, kind: 'post', site: 'Reddit',
        ...(f.title ? { title: f.title } : {}),
        ...(sub ? { author: `r/${sub}` } : {}),
        ...(f.author ? { author_handle: `u/${f.author}` } : {}),
        ...(f.selftext ? { description: f.selftext } : {}),
        ...(f.createdAt ? { published_at: f.createdAt } : {}),
        ...(f.score !== undefined ? { score: f.score } : {}),
        ...(f.comments !== undefined ? { comments: f.comments } : {}),
        ...(f.nsfw ? { nsfw: true } : {}),
        ...(f.spoiler ? { spoiler: true } : {}),
        ...(video ? {
            media: {
                url: video.url, mime: 'video/mp4',
                ...(video.width && video.height ? { width: video.width, height: video.height } : {}),
                ...(video.durationS ? { duration_s: video.durationS } : {}),
                // fallback_url is Reddit's video-only rendition, whatever has_audio says.
                no_audio: true,
            },
        } : {}),
    };
    const pics = await Promise.all((full?.images ?? []).slice(0, 4).map((i) => pic(i.url, redditImageHostAllowed, d)));
    const got = defined(pics);
    // A video's preview picture is its poster, not a gallery picture.
    if (video) return { embed, ...(got[0] ? { image: got[0] } : {}) };
    return { embed, ...(got.length ? { images: got } : {}) };
}

/**
 * The provider adapter for `url`, if it is one of them: a result, `null` (a
 * provider link with nothing usable: the caller sends no embed), or
 * `undefined` (not a phase-4 provider link).
 */
export async function unfurlSocial(url: string, d: SocialDeps): Promise<SocialResult | null | undefined> {
    if (twitchRefOf(url)) return twitch(url, d);
    if (xStatusRefOf(url)) return x(url, d);
    if (tikTokRefOf(url)) return tiktok(url, d);
    if (redditRefOf(url)) return reddit(url, d);
    return undefined;
}
