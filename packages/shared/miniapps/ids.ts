/**
 * Miniapps ids and id patterns (contract §1, §11.6).
 * Pure functions, no Node or DOM globals: used by the API, both desktop hosts, the SDK and app code.
 */

/** App id, e.g. `cl.watchparty` (contract §1). The `cl.` prefix is ours. */
export const APP_ID_RE = /^[a-z][a-z0-9]{1,15}(\.[a-z0-9][a-z0-9-]{1,31}){1,2}$/;
/** Action id, e.g. `sounds.add` (contract §2). */
export const ACTION_ID_RE = /^[a-z][a-z0-9_.]{1,31}$/;
/** A declared setting id (manifest `settings[].id`, the keys of `settings.set`). */
export const SETTING_ID_RE = /^[a-z][a-z0-9_]{0,31}$/;
/** Event type (the app's own vocabulary). */
export const EVENT_TYPE_RE = /^[a-z][a-z0-9_.]{0,63}$/;
/** Idempotency key chosen by the author device for each appended event. */
export const CLIENT_EVENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** Opaque ids for sessions, installs, releases, files (uuid or short opaque). */
export const OPAQUE_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
/** `AppUserId`: lowercase RFC 4648 base32 (a-z, 2-7), first 26 characters of the HMAC (contract §11.6). */
export const APP_USER_ID_RE = /^[a-z2-7]{26}$/;
/** A box in an app's inbox (contract §16.3). The server sees it, so apps use random ids, not titles. */
export const INBOX_BOX_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Lower-case UUID: topic ids, submission ids, inbox file ids (contract §16). */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** YouTube video id (contract §9.2). Nothing else is accepted. */
export const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
/** Hex SHA-256. */
export const HEX_SHA256_RE = /^[0-9a-f]{64}$/;
/** Strict semver core (no prerelease or build metadata in v1). */
export const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Branded id for the per-app, per-server user id an app sees. */
export type AppUserId = string & { readonly __brand?: 'AppUserId' };

export const isAppId = (v: unknown): v is string => typeof v === 'string' && APP_ID_RE.test(v);
export const isActionId = (v: unknown): v is string => typeof v === 'string' && ACTION_ID_RE.test(v);
export const isAppUserId = (v: unknown): v is AppUserId => typeof v === 'string' && APP_USER_ID_RE.test(v);
export const isYouTubeId = (v: unknown): v is string => typeof v === 'string' && YOUTUBE_ID_RE.test(v);
export const isFirstPartyAppId = (id: string): boolean => id.startsWith('cl.');

/** The four v1 first-party app ids. */
export const FIRST_PARTY_APP_IDS = ['cl.watchparty', 'cl.calendar', 'cl.boardnight', 'cl.soundboard', 'cl.kiosk'] as const;

/** The host name a bundle is served under: the first 32 hex characters of the bundle hash (contract §4.1). */
export function bundleHost(bundleHash: string): string {
    return bundleHash.slice(0, 32);
}

/** Compare strict semver cores: negative, 0 or positive. Returns NaN when either side is not valid. */
export function compareSemver(a: string, b: string): number {
    if (!SEMVER_RE.test(a) || !SEMVER_RE.test(b)) return NaN;
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
}
