/**
 * The `#k=` invite secret (docs/plans/server-key-build.md, security review S2): treated like a password.
 *
 *  - Parsed strictly: exactly `#k=` plus 43 base64url characters, nothing else in the fragment.
 *  - Held in memory only, for a few minutes, keyed by invite code. Never written to storage, never logged, never put in
 *    an event or an error message, never sent anywhere except into the key-copy opening in the main process.
 *  - A link shown or copied to others carries it only through `withInviteSecret`.
 */
import { keyFastPathsFor } from './keyFastPathsInstance';

export const INVITE_SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const HOLD_MS = 10 * 60_000;
const held = new Map<string, { secret: string; until: number }>();

/** `https://host/invite/<code>#k=<secret>` or `cipherline://invite/<code>#k=<secret>` or just `#k=<secret>` -> the secret, else null. */
export function parseInviteSecret(urlOrFragment: unknown): string | null {
    if (typeof urlOrFragment !== 'string' || urlOrFragment.length > 600) return null;
    const i = urlOrFragment.indexOf('#');
    if (i < 0) return null;
    const frag = urlOrFragment.slice(i + 1);
    if (!frag.startsWith('k=')) return null;
    const secret = frag.slice(2);
    return INVITE_SECRET_RE.test(secret) ? secret : null;
}

export function rememberInviteSecret(code: string, secret: string | null): void {
    if (!secret || !INVITE_SECRET_RE.test(secret) || typeof code !== 'string') return;
    held.set(code, { secret, until: Date.now() + HOLD_MS });
}

/** Remember the secret of a link, if it has one. Returns the link's code-free secret presence only. */
export function rememberInviteSecretFromUrl(code: string | null, url: string): void {
    if (code) rememberInviteSecret(code, parseInviteSecret(url));
}

export function takeInviteSecret(code: string): string | null {
    const h = held.get(code);
    held.delete(code);
    return h && h.until > Date.now() ? h.secret : null;
}

/** The link to hand to someone: with the key when there is one. */
export function withInviteSecret(url: string, secret: string | null): string {
    return secret && INVITE_SECRET_RE.test(secret) ? `${url}#k=${secret}` : url;
}

/**
 * Right after a join with an invite succeeded: open the invite's key copies if the link carried a secret. Bounded; never
 * throws. Whatever it does not install, the normal key sweep asks members for.
 */
export async function openInviteKeysAfterJoin(token: string | null | undefined, serverId: string | null | undefined, code: string): Promise<void> {
    let secret = takeInviteSecret(code);
    // A secret that came on a cipherline:// link is held by the main process until asked for here.
    if (!secret) { try { secret = (await window.electronAPI?.takeDeepLinkInviteSecret?.(code)) ?? null; } catch { secret = null; } }
    if (secret && !INVITE_SECRET_RE.test(secret)) secret = null;
    if (!secret || !token || !serverId) return;
    try {
        await Promise.race([
            keyFastPathsFor(token).afterJoin(serverId, code, secret),
            new Promise((r) => window.setTimeout(r, 5000)),
        ]);
    } catch { /* the sweep covers it */ }
}
