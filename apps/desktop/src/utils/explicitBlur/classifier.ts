/**
 * Explicit-image COMFORT FILTER: the pure decision logic.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 *  PRIVACY RULE (binding, enforced by classifier.privacy.test.ts)
 * ═══════════════════════════════════════════════════════════════════════════
 *  This filter runs ONLY on the viewer's own device and NEVER REPORTS anything.
 *    - No result, score, hash, verdict or flag ever leaves the device: no API
 *      call, no WebSocket event, no telemetry, no analytics, no crash report
 *      payload.
 *    - Nothing here is logged, and nothing is persisted. Verdicts live in an
 *      in-memory cache (verdictCache.ts) that dies with the window. The only
 *      thing written to disk is the user's own SETTING (off / servers / all).
 *    - It is NOT a CSAM detector and must never become one. It never deletes,
 *      quarantines, reports, or blocks a message. Its only powers are:
 *        (a) blur an image/video on THIS screen until the viewer taps "Show";
 *        (b) warn the uploader before THEIR OWN avatar/banner/server image is
 *            set, with "Choose another" / "Use anyway".
 *        (c) LABEL the sender's own picture / sticker / GIF before it is sent (the
 *            label travels inside the E2EE content; receivers never classify), and
 *            decline to add / send THE UPLOADER'S OWN file: emojis, stickers,
 *            profile pictures and banners, server icons and banners (sharedAssets.ts,
 *            sharedAssetGate.ts), and, in a server whose rule is Block, a chat
 *            picture. The refusal happens in the uploader's own app and tells
 *            nobody; and HIDE (instead of blur) when the viewer chose Block.
 *      CLAUDE.md's "no client-side scanning" means scanning that reports. A
 *      purely local blur/warn is allowed; the moment any output of this module
 *      is sent anywhere, it is no longer allowed. Do not import an API client,
 *      axios, fetch wrappers, the WebSocket layer or a logger here or in any
 *      file under utils/explicitBlur/, workers/explicitImage.worker.ts or
 *      components/explicit/. classifier.privacy.test.ts scans for exactly that.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Model: NSFWJS MobileNetV2 (MIT), weights shipped INSIDE the app under
 * public/nsfw/ and loaded same-origin by the worker; never from a CDN.
 */

/** The five classes the model emits, in the model's own output order. */
export const NSFW_CLASS_NAMES = ['Drawing', 'Hentai', 'Neutral', 'Porn', 'Sexy'] as const;
export type NsfwClassName = typeof NSFW_CLASS_NAMES[number];
export type ExplicitScores = Record<NsfwClassName, number>;

/** The model's square input edge, px. Images are downscaled to this BEFORE inference. */
export const MODEL_INPUT_SIZE = 224;

/**
 * Standard level: blur when Porn + Hentai >= this. Owner-tunable in one place.
 * 0.7 favours not hiding ordinary photos (beach, gym, art) over catching every
 * borderline image; a wrong blur costs one tap, a missed one costs the viewer
 * their comfort, so this errs slightly toward blur but not far.
 */
export const EXPLICIT_THRESHOLD = 0.7;

/**
 * Strict level: Porn + Hentai + Sexy >= this. "Sexy" is the model's
 * suggestive-but-clothed class, so it needs a higher bar on its own mass than
 * the porn classes do; the sum is compared against the same constant by
 * default so the two levels differ by exactly one class and nothing else.
 */
export const STRICT_THRESHOLD = EXPLICIT_THRESHOLD;

/**
 * D3a (owner, 2026-11-28): the SENDER classifies once, at send / upload, and nothing else ever classifies.
 *  - Shared pictures (avatars, banners, server icons / banners, group pictures, role icons, emojis, stickers): refused at upload when
 *    Porn + Hentai >= 0.6 ("porn only, slightly stricter"; suggestive stays allowed, no Strict).
 *  - Chat pictures, stickers and GIFs are LABELLED by the sender: 'explicit' when Porn + Hentai >= 0.45 ("labelled or very close to labelled"),
 *    'suggestive' when Porn + Hentai + Sexy >= 0.7. Viewers act on the label (Standard = 'explicit'; Strict = also 'suggestive').
 */
export const SHARED_ASSET_THRESHOLD = 0.6;
export const LABEL_EXPLICIT_THRESHOLD = 0.45;
export const LABEL_SUGGESTIVE_THRESHOLD = 0.7;

/**
 * SECOND LOOK (2026-12-07). The model is unstable on some harmless pictures: a GIF of a black-and-white cat standing up scored Porn+Hentai
 * anywhere from 0.07 to 0.65 depending only on how it was cropped or which way it faced, so it was labelled. A borderline hit
 * (LABEL_EXPLICIT_THRESHOLD <= Porn+Hentai < SECOND_LOOK_BELOW) is therefore scored once more MIRRORED, and the two are averaged. A mirrored
 * picture shows exactly the same thing, so this cancels model noise without moving any bar. Confident hits (>= SECOND_LOOK_BELOW) and
 * everything under the explicit bar (including 'suggestive' by Sexy alone) are left exactly as the first look scored them.
 */
export const SECOND_LOOK_BELOW = 0.8;

export function needsSecondLook(scores: ExplicitScores): boolean {
    const mass = scores.Porn + scores.Hentai;
    return mass >= LABEL_EXPLICIT_THRESHOLD && mass < SECOND_LOOK_BELOW;
}

/** Class-by-class mean of the two looks. */
export function averageScores(a: ExplicitScores, b: ExplicitScores): ExplicitScores {
    const out = {} as ExplicitScores;
    for (const name of NSFW_CLASS_NAMES) out[name] = (a[name] + b[name]) / 2;
    return out;
}

export type BlurLevel = 'standard' | 'strict';

/** Mass the level counts as "explicit". Pure; takes already-normalised scores. */
export function explicitMass(scores: ExplicitScores, level: BlurLevel): number {
    const core = scores.Porn + scores.Hentai;
    return level === 'strict' ? core + scores.Sexy : core;
}

export function isExplicit(scores: ExplicitScores, level: BlurLevel = 'standard'): boolean {
    const bar = level === 'strict' ? STRICT_THRESHOLD : EXPLICIT_THRESHOLD;
    return explicitMass(scores, level) >= bar;
}

/**
 * Validate a raw model output (5 probabilities in NSFW_CLASS_NAMES order) into
 * scores. Anything malformed yields null — the caller treats "no verdict" as
 * "do not blur" (fail open: this is a comfort aid, not a gate).
 */
export function scoresFromArray(raw: ArrayLike<number> | null | undefined): ExplicitScores | null {
    if (!raw || raw.length !== NSFW_CLASS_NAMES.length) return null;
    const out = {} as ExplicitScores;
    for (let i = 0; i < NSFW_CLASS_NAMES.length; i++) {
        const v = raw[i];
        if (typeof v !== 'number' || !Number.isFinite(v) || v < -1e-3 || v > 1 + 1e-3) return null;
        out[NSFW_CLASS_NAMES[i]] = Math.min(1, Math.max(0, v));
    }
    return out;
}

/** Same, from nsfwjs's `[{className, probability}]` shape. */
export function scoresFromPredictions(preds: ReadonlyArray<{ className: string; probability: number }> | null | undefined): ExplicitScores | null {
    if (!preds || preds.length === 0) return null;
    const out = {} as ExplicitScores;
    for (const name of NSFW_CLASS_NAMES) out[name] = 0;
    let seen = 0;
    for (const p of preds) {
        if (!(NSFW_CLASS_NAMES as readonly string[]).includes(p.className)) continue;
        if (typeof p.probability !== 'number' || !Number.isFinite(p.probability)) return null;
        out[p.className as NsfwClassName] = Math.min(1, Math.max(0, p.probability));
        seen++;
    }
    return seen === NSFW_CLASS_NAMES.length ? out : null;
}
