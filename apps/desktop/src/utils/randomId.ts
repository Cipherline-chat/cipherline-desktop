/**
 * A random id suffix from the CSPRNG. The fallback for `crypto.randomUUID()` (missing in some old WebView builds)
 * used to be Math.random(), which CodeQL flags (js/insecure-randomness) wherever the id reaches a security context
 * (secureLocalStore keys, call-key ids). getRandomValues exists wherever WebCrypto does.
 */
export function randomHex(bytes = 8): string {
    const b = new Uint8Array(bytes);
    crypto.getRandomValues(b);
    return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}
