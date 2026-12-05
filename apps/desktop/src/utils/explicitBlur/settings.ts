/**
 * Settings for the explicit-image comfort filter (see classifier.ts for the
 * privacy rule: local only, nothing is ever reported).
 *
 * Stored in secureLocalStore under ONE device-global key (the same shape as
 * `cipherline_gif_settings`), classified as INCLUDED in the encrypted backup
 * by services/backupRegistry.ts: it is a preference, not content.
 *
 * Every read validates: a restored backup from another build or a hand-edited
 * record can only ever fall back to the defaults, never to an unknown mode.
 */
import secureLocalStore from '../secureLocalStore';
import type { BlurLevel } from './classifier';

/** off = never; servers = server channels and server images only; everywhere = also DMs, groups, friends. */
export type BlurMode = 'off' | 'servers' | 'everywhere';

export interface ExplicitBlurSettings {
    mode: BlurMode;
    /** Also blur profile pictures, profile banners, server icons and server banners. */
    blurProfileImages: boolean;
    level: BlurLevel;
    /**
     * What happens to an image that looks explicit where this setting applies: 'blur' = blurred, tap Show (the default); 'block' = hidden with
     * a small "Explicit image hidden" placeholder and no way to reveal it. Same thresholds either way. A server's own ask is separate
     * (media.explicit_action); the stricter of the two wins.
     */
    action: BlurAction;
}

export type BlurAction = 'blur' | 'block';

export const EXPLICIT_BLUR_STORAGE_KEY = 'cipherline_explicit_blur_settings';
export const EXPLICIT_BLUR_CHANGED = 'cipherline:explicit-blur-changed';

/**
 * OWNER DECISION D3a (2026-11-28): the baseline is Strict + Everywhere (DMs, groups and servers), blurring with tap-to-show. It acts on the
 * SENDER's label only (explicit-label.ts); nothing on the viewer's device ever classifies.
 *
 * Migration: the only writer of the stored record is `updateExplicitBlurSettings`, i.e. a record exists if and only if the person changed
 * something in Settings. So "never chose" = no record = the new baseline, and anyone who chose keeps exactly what they chose (a record from
 * before the Blur/Block option simply has no `action` and reads as Blur). Loading never writes.
 */
export const DEFAULT_EXPLICIT_BLUR_SETTINGS: ExplicitBlurSettings = {
    mode: 'everywhere',
    blurProfileImages: true,
    level: 'strict',
    action: 'blur',
};

const MODES: readonly BlurMode[] = ['off', 'servers', 'everywhere'];

export function parseExplicitBlurSettings(raw: unknown): ExplicitBlurSettings {
    const d = DEFAULT_EXPLICIT_BLUR_SETTINGS;
    let v: unknown = raw;
    if (typeof raw === 'string') { try { v = JSON.parse(raw); } catch { v = null; } }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { ...d };
    const o = v as Record<string, unknown>;
    return {
        mode: typeof o.mode === 'string' && (MODES as readonly string[]).includes(o.mode) ? o.mode as BlurMode : d.mode,
        blurProfileImages: typeof o.blurProfileImages === 'boolean' ? o.blurProfileImages : d.blurProfileImages,
        level: o.level === 'strict' || o.level === 'standard' ? o.level : d.level,
        action: o.action === 'block' || o.action === 'blur' ? o.action : d.action,
    };
}

export function loadExplicitBlurSettings(): ExplicitBlurSettings {
    let raw: string | null = null;
    try { raw = secureLocalStore.getItem(EXPLICIT_BLUR_STORAGE_KEY); } catch { /* locked store: defaults */ }
    return parseExplicitBlurSettings(raw);
}

export function updateExplicitBlurSettings(patch: Partial<ExplicitBlurSettings>): ExplicitBlurSettings {
    const next = parseExplicitBlurSettings({ ...loadExplicitBlurSettings(), ...patch });
    try { secureLocalStore.setItem(EXPLICIT_BLUR_STORAGE_KEY, JSON.stringify(next)); } catch { /* locked store: in-memory only */ }
    try { window.dispatchEvent(new CustomEvent(EXPLICIT_BLUR_CHANGED)); } catch { /* no DOM in tests */ }
    return next;
}

// ── Policy: should THIS image be checked at all? ─────────────────────────────

/** Where the viewer is looking: a server (channel / member list / rail) or elsewhere (DM, group, friends). */
export type BlurScope = 'server' | 'dm';
/** What kind of image: chat media, or somebody's identity image (avatar/banner/server icon/banner). */
export type BlurSurface = 'media' | 'profile' | 'server-image';

export interface BlurPolicyInput {
    settings: ExplicitBlurSettings;
    scope: BlurScope;
    surface: BlurSurface;
    /** The image is the viewer's own avatar / banner: never blurred to its owner. */
    isOwn?: boolean;
    /**
     * The server's signed rule set asks members' apps to blur explicit images in the channel on screen (`media.explicit_blur: 'required'`; the
     * Dashboard provider in components/explicit/ExplicitContext.ts `serverForcesBlur` computes it from the verified rules runtime). It forces
     * CHECKING even when the viewer's own mode is off, fails CLOSED when the check cannot run, and never removes the viewer's tap-to-reveal.
     * Nothing is reported back.
     */
    serverForcesBlur?: boolean;
}

/**
 * Whether to run the classifier (and hold the image blurred until it answers).
 * Server images (icon/banner) are server-scoped by nature; the "profile images"
 * toggle governs them together with avatars and profile banners.
 */
export function shouldCheckImage(p: BlurPolicyInput): boolean {
    if (p.isOwn) return false;
    if (isForcedBlur(p)) return true;
    const { mode, blurProfileImages } = p.settings;
    if (mode === 'off') return false;
    if (p.surface !== 'media' && !blurProfileImages) return false;
    const effectiveScope: BlurScope = p.surface === 'server-image' ? 'server' : p.scope;
    return mode === 'everywhere' || effectiveScope === 'server';
}

// ── D3 policy: forced blur, the upload pre-check, and what a failed check means ─────────────

/** True when a server's rule set asks this viewer's client to blur here: chat media inside that server only. */
export function isForcedBlur(p: Pick<BlurPolicyInput, 'serverForcesBlur' | 'surface' | 'scope' | 'isOwn'>): boolean {
    return !!p.serverForcesBlur && p.surface === 'media' && p.scope === 'server' && !p.isOwn;
}

/**
 * What an image that could NOT be checked (model failed to load or to classify) does:
 *  - personal setting: shown normally (fail OPEN) + a one-time notice; this respects the "no click to preview" rule;
 *  - server-forced blur: stays blurred (fail CLOSED) with "Couldn't check this image - Show": the server asked for it.
 */
export function failurePolicy(forced: boolean): 'fail-open' | 'fail-closed' {
    return forced ? 'fail-closed' : 'fail-open';
}

/**
 * Decision D3: the upload pre-check runs ONLY when blur applies at the destination, i.e. the sender's own
 * blur is on (mode not Off, profile images included) or the destination server forces blur. No checking for
 * nobody's benefit; it is the same on-device model, so an unnecessary check is also unnecessary work.
 */
export function shouldCheckUpload(p: { settings: ExplicitBlurSettings; serverForcesBlur?: boolean }): boolean {
    if (p.serverForcesBlur) return true;
    return p.settings.mode !== 'off' && p.settings.blurProfileImages;
}

/** The one-time "blur isn't working on this device" notice (personal fail-open). Device-local, never backed up. */
export const UNAVAILABLE_NOTICE_KEY = 'cipherline_explicit_blur_unavailable_notice';
export const UNAVAILABLE_NOTICE_TEXT = "Explicit-image blur isn't working on this device";

let noticeShownThisSession = false;
const noticeListeners = new Set<() => void>();

/**
 * Called when a PERSONAL-setting image could not be checked. Fires the notice at most once ever per device
 * (flag in secureLocalStore) and once per session when the store is locked. Carries no image, score or id.
 */
export function reportClassifierUnavailable(): void {
    if (noticeShownThisSession) return;
    noticeShownThisSession = true;
    try { if (secureLocalStore.getItem(UNAVAILABLE_NOTICE_KEY)) return; } catch { /* locked store: session-once only */ }
    try { secureLocalStore.setItem(UNAVAILABLE_NOTICE_KEY, '1'); } catch { /* locked store */ }
    noticeListeners.forEach(l => l());
}
export function subscribeUnavailableNotice(l: () => void): () => void { noticeListeners.add(l); return () => { noticeListeners.delete(l); }; }
export function resetUnavailableNoticeForTests(): void { noticeShownThisSession = false; }
