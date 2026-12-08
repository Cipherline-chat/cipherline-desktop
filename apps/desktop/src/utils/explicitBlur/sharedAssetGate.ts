/**
 * The upload gate for emojis and stickers (server and personal). See sharedAssets.ts for the rule and classifier.ts for the privacy rule.
 *
 *   if (await sharedAssetLooksExplicit(file)) -> refuse, naming the file (explicitAssetRefusal)
 *
 * Unlike the viewer-side blur this does NOT depend on the uploader's own blur setting: the assets are shown to everyone. It always uses the
 * Standard bar. It fails OPEN (a model that cannot load, or a check slower than the deadline, lets the file through): the client holds no
 * load-bearing check by design, and a machine where the classifier cannot run must still be able to add an emoji. The display side still blurs
 * it for viewers, and the server-side plan (docs/plans/explicit-filter-shared-assets.md) is the independent enforcement.
 */
import { explicitClassifier, type ClassifierClient } from './client';
import { isCheckableImage } from './uploadGate';
import { reportClassifierUnavailable } from './settings';
import type { ExplicitLabel } from '@cipherline/shared';
import { EXPLICIT_IDENTITY_IMAGE_REFUSAL, explicitAssetRefusal, isSharedAssetExplicit, labelFor, type AssetNoun } from './sharedAssets';
import { tDynamic } from '../../i18n';

/** Never hold an upload hostage to a slow first model load; each file gets this long to be scored. */
export const SHARED_ASSET_CHECK_TIMEOUT_MS = 20_000;

export class ExplicitAssetError extends Error {
    readonly code = 'explicit_asset';
    readonly fileName: string;
    constructor(fileName: string, noun: AssetNoun = 'emoji or sticker') {
        super(explicitAssetRefusal([fileName], noun));
        this.name = 'ExplicitAssetError';
        this.fileName = fileName;
    }
}

export type FrameClassifier = Pick<ClassifierClient, 'classifyFrames'>;

/** True only when the picture scored explicit. Unknown / slow / failed all read as false (fail open). */
export async function sharedAssetLooksExplicit(
    blob: Blob,
    classify: FrameClassifier = explicitClassifier,
    timeoutMs: number = SHARED_ASSET_CHECK_TIMEOUT_MS,
    /** Told (once per device, see settings.ts) when no verdict could be produced: a gate that fails open silently would hide a broken model. */
    onUnavailable: () => void = reportClassifierUnavailable,
): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const scores = await Promise.race([
            classify.classifyFrames(blob).catch(() => null),
            new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); }),
        ]);
        if (!scores) { try { onUnavailable(); } catch { /* a notice must never break an upload */ } }
        return isSharedAssetExplicit(scores);
    } catch { return false; } finally { if (timer) clearTimeout(timer); }
}

/** Throws ExplicitAssetError (naming the file) when `file` is explicit. For upload paths that already surface a thrown Error. */
export async function assertSharedAssetAllowed(
    file: Blob & { name?: string },
    noun: AssetNoun = 'emoji or sticker',
    classify?: FrameClassifier,
): Promise<void> {
    if (await sharedAssetLooksExplicit(file, classify)) throw new ExplicitAssetError(file.name || 'This picture', noun);
}

/** Thrown by assertIdentityImageAllowed; its message is the calm refusal shown to the person. */
export class ExplicitImageError extends Error {
    readonly code = 'explicit_image';
    constructor() { super(tDynamic(EXPLICIT_IDENTITY_IMAGE_REFUSAL)); this.name = 'ExplicitImageError'; }
}

/**
 * Profile picture / profile banner / server icon / server banner / group or role picture: an explicit picture is refused, always, whatever the
 * uploader's own blur setting is and with no "Use anyway" (everyone who opens the profile or the server sees it). Standard bar, frames sampled
 * for animations, and FAIL OPEN when the check cannot run (see the header of this file).
 */
export async function assertIdentityImageAllowed(blob: Blob, classify?: FrameClassifier): Promise<void> {
    if (await sharedAssetLooksExplicit(blob, classify)) throw new ExplicitImageError();
}

export const isExplicitImageError = (e: unknown): e is ExplicitImageError | ExplicitAssetError =>
    e instanceof ExplicitImageError || e instanceof ExplicitAssetError;


/**
 * The sender's side of every chat picture, sticker and GIF (D3a): classify ONCE, here, and return the label that goes inside the encrypted
 * content (null = clean or could not check: fails open, with the one-time "isn't working on this device" notice). Receivers never classify.
 * Memoised per Blob / File object, so the server-Block refusal check and the label share one classification.
 */
const labelMemo = new WeakMap<object, Promise<ExplicitLabel | null>>();
export function explicitLabelForSend(
    blob: Blob,
    classify: FrameClassifier = explicitClassifier,
    timeoutMs: number = SHARED_ASSET_CHECK_TIMEOUT_MS,
    onUnavailable: () => void = reportClassifierUnavailable,
): Promise<ExplicitLabel | null> {
    const known = labelMemo.get(blob);
    if (known) return known;
    const p = (async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const scores = await Promise.race([
                classify.classifyFrames(blob).catch(() => null),
                new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); }),
            ]);
            if (!scores) { try { onUnavailable(); } catch { /* a notice must never break a send */ } }
            return labelFor(scores);
        } catch { return null; } finally { if (timer) clearTimeout(timer); }
    })();
    labelMemo.set(blob, p);
    return p;
}

/**
 * `{ explicit: 'explicit' | 'suggestive' }` for an image the sender is about to send, or `{}` (clean, not an image, or could not check).
 * Spread into the content object: `{ ...content, ...(await explicitLabelField(file)) }`. Videos and other files are not classified.
 */
export async function explicitLabelField(blob: Blob & { type: string }, classify?: FrameClassifier): Promise<{ explicit?: ExplicitLabel }> {
    if (!isCheckableImage(blob)) return {};
    const label = await explicitLabelForSend(blob, classify);
    return label ? { explicit: label } : {};
}

/**
 * The same, for something that is not a File in hand: a sticker (its bytes live in a library / on a server) or a KLIPY GIF (a reference whose
 * media the sender's client already loads). Classified once per `key` per session; `load` returns the picture or null (then: no label).
 */
const keyMemo = new Map<string, Promise<ExplicitLabel | null>>();
export function explicitLabelForKey(
    key: string,
    load: () => Promise<Blob | null>,
    classify?: FrameClassifier,
): Promise<ExplicitLabel | null> {
    const known = keyMemo.get(key);
    if (known) return known;
    const p = (async () => {
        try {
            const blob = await load();
            return blob ? await explicitLabelForSend(blob, classify) : null;
        } catch { return null; }
    })();
    keyMemo.set(key, p);
    if (keyMemo.size > 500) keyMemo.delete(keyMemo.keys().next().value as string);
    return p;
}

/**
 * Start loading the model ahead of a likely send (the sticker picker just opened), so the first label of the session does not pay the cold
 * load on the send itself (measured: ~0.4-0.6 s on WASM, ~2.5-4 s on the CPU fallback; harness/sticker-send-bench.mjs). Sender side only,
 * like everything in this file. Best effort: never throws, and the worker still stops itself after its idle spell.
 */
export function warmSendClassifier(classify: Pick<ClassifierClient, 'warm'> = explicitClassifier): void {
    try { void classify.warm().catch(() => undefined); } catch { /* best effort */ }
}
