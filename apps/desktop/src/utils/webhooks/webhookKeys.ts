/**
 * Sealed webhook keys and the URLs this device made (bot protocol v1 section 12, packages/bot-protocol/src/webhook.ts).
 *
 * A Sealed webhook's Ed25519 key pair is made HERE; the server gets only the public half. The private seed travels
 * only in the URL fragment (`#sk=<base64url seed>`), which HTTP clients never send. Same format as
 * `createSealedWebhookKey` in @cipherline/bot-protocol (pinned by webhookKeys.test.ts against its vectors).
 *
 * The server stores a webhook's token as a hash, so a URL can be shown only when it is made (create, "New URL"). This
 * device keeps the URLs it made in the encrypted local store, so "Copy URL" keeps working here; other devices use
 * "New URL". The store is device-local (backupRegistry.ts excludes it): each URL is a credential.
 */
import { ed25519 } from '@noble/curves/ed25519';
import secureLocalStore from '../secureLocalStore';

export interface SealedKey { seedB64Url: string; signingPubB64: string; fragment: string }

const b64 = (u: Uint8Array): string => {
    let s = '';
    for (const b of u) s += String.fromCharCode(b);
    return btoa(s);
};
const b64url = (u: Uint8Array): string => b64(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A fresh key pair, or the one for `seed` (tests). The seed array is wiped after use. */
export function makeSealedKey(seed?: Uint8Array): SealedKey {
    const s = seed ?? crypto.getRandomValues(new Uint8Array(32));
    if (s.length !== 32) throw new Error('seed must be 32 bytes');
    const out = { seedB64Url: b64url(s), signingPubB64: b64(ed25519.getPublicKey(s)), fragment: '' };
    out.fragment = `#sk=${out.seedB64Url}`;
    if (!seed) s.fill(0);
    return out;
}

/** The seed part of a Sealed URL this device made, or null. */
export function fragmentOf(url: string | null | undefined): string | null {
    const m = /#sk=([A-Za-z0-9_-]{43})$/.exec(url ?? '');
    return m ? `#sk=${m[1]}` : null;
}

const storeKey = (userId: string) => `cipherline_webhook_urls_${userId}`;

function readAll(userId: string): Record<string, string> {
    try {
        const raw = secureLocalStore.getItem(storeKey(userId));
        const v = raw ? JSON.parse(raw) : {};
        return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, string> : {};
    } catch {
        return {};
    }
}

export function savedUrl(userId: string | null | undefined, webhookId: string): string | null {
    if (!userId) return null;
    const v = readAll(userId)[webhookId];
    return typeof v === 'string' && v.startsWith('http') ? v : null;
}

export function saveUrl(userId: string | null | undefined, webhookId: string, url: string | null): void {
    if (!userId) return;
    const all = readAll(userId);
    if (url) all[webhookId] = url;
    else delete all[webhookId];
    try {
        secureLocalStore.setItem(`cipherline_webhook_urls_${userId}`, JSON.stringify(all));
    } catch { /* best effort: the URL was shown on screen */ }
}
