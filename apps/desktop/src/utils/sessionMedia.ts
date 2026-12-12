/**
 * Everything plaintext-media the renderer keeps warm for fast chat switching —
 * decrypted attachment / saved-GIF object URLs (+ their inline thumbnails) and
 * remote images fetched through the main process, and decrypted avatars / icons. None of it may outlive the
 * session it belongs to, so EVERY way a session ends (explicit sign-out, the
 * session-revoked close, a refresh token the server rejected) calls this. Held
 * entries are revoked too: a mounted pane just loses its images.
 */
import { clearDecryptedMediaCache } from './decryptedMediaCache';
import { clearRemoteImageCache } from './remoteImageCache';

// Caches in modules that must not be imported from here (they pull in axios etc.)
// register their own clear function instead.
const extraCleaners = new Set<() => void>();
export function registerSessionMediaCleaner(clear: () => void): void { extraCleaners.add(clear); }

export function dropSessionMedia(): void {
    clearDecryptedMediaCache();
    clearRemoteImageCache();
    for (const clear of extraCleaners) { try { clear(); } catch { /* one cache failing must not keep the rest */ } }
}
