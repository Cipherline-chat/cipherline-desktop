/* eslint-disable -- visual harness, not shipped */
// In-memory stand-in for hooks/useEncryptedAvatar (home-concepts harness only). No network, no decrypt:
//   img-<name>  a portrait (gradient + silhouette)
//   ico-<name>  a server icon (gradient + glyph)
//   ban-<name>  a server banner (layered hills)
// anything else resolves to null (the component's own fallback).
const PAIRS: Record<string, [string, string]> = {
    mira: ['#ff8a5c', '#ffd166'], jun: ['#5cdbf0', '#6c8cff'], priya: ['#ff6b9d', '#b388ff'], theo: ['#4ade80', '#25e0c8'],
    sam: ['#ffc94d', '#ff8c42'], ava: ['#9b84ec', '#5cdbf0'], leo: ['#7c8db5', '#3c4a72'], noor: ['#f472b6', '#fb923c'],
    kai: ['#f97316', '#facc15'], zoe: ['#22d3ee', '#a78bfa'], eli: ['#34d399', '#3b82f6'], rin: ['#fb7185', '#fde68a'], omar: ['#c084fc', '#38bdf8'], bea: ['#fda4af', '#f472b6'],
    crew: ['#6c8cff', '#25e0c8'], me: ['#b388ff', '#ff6b9d'],
    neon: ['#ff4fd8', '#6c3cff'], design: ['#25e0c8', '#1d6fff'], maker: ['#ff8c42', '#ffd166'], owls: ['#3b2a6b', '#9b84ec'],
    official: ['#25e0c8', '#0b0f1e'], lofi: ['#ffb4a2', '#6d597a'], indie: ['#80ed99', '#22577a'], film: ['#f94144', '#f9c74f'], trail: ['#90be6d', '#277da1'],
    pixel: ['#ff595e', '#8ac926'], study: ['#4cc9f0', '#3a0ca3'],
    board: ['#e9c46a', '#264653'], synth: ['#f72585', '#4361ee'],
};
const GLYPH: Record<string, string> = {
    neon: '<path d="M20 44V20l24 24V20" stroke="#fff" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
    design: '<circle cx="32" cy="32" r="13" fill="none" stroke="#fff" stroke-width="6"/><path d="M22 42l20-20" stroke="#fff" stroke-width="5" stroke-linecap="round"/>',
    maker: '<path d="M18 40l14-18 14 18z" fill="#fff"/><rect x="28" y="40" width="8" height="8" fill="#fff"/>',
    owls: '<circle cx="24" cy="30" r="7" fill="#fff"/><circle cx="40" cy="30" r="7" fill="#fff"/><circle cx="24" cy="30" r="3" fill="#3b2a6b"/><circle cx="40" cy="30" r="3" fill="#3b2a6b"/><path d="M29 40l3 4 3-4z" fill="#ffc94d"/>',
    official: '<path d="M18 38h6M18 31h12M18 24h20M18 45h28" stroke="#25e0c8" stroke-width="5" stroke-linecap="round"/>',
    lofi: '<circle cx="32" cy="32" r="14" fill="#fff" opacity=".9"/><circle cx="32" cy="32" r="4" fill="#6d597a"/>',
    indie: '<rect x="18" y="24" width="28" height="18" rx="8" fill="#fff"/><path d="M25 30v6M22 33h6" stroke="#22577a" stroke-width="3" stroke-linecap="round"/><circle cx="39" cy="33" r="2.5" fill="#22577a"/>',
    film: '<rect x="19" y="21" width="26" height="22" rx="3" fill="#fff"/><path d="M27 27l10 5-10 5z" fill="#f94144"/>',
    trail: '<path d="M14 46l12-18 8 10 6-7 10 15z" fill="#fff"/>',
    board: '<rect x="20" y="20" width="24" height="24" rx="5" fill="#fff"/><circle cx="27" cy="27" r="2.6" fill="#264653"/><circle cx="37" cy="37" r="2.6" fill="#264653"/><circle cx="32" cy="32" r="2.6" fill="#264653"/>',
    pixel: '<rect x="18" y="18" width="10" height="10" fill="#fff"/><rect x="36" y="18" width="10" height="10" fill="#fff" opacity=".7"/><rect x="18" y="36" width="10" height="10" fill="#fff" opacity=".7"/><rect x="36" y="36" width="10" height="10" fill="#fff"/>',
    study: '<path d="M16 26l16-8 16 8-16 8z" fill="#fff"/><path d="M22 30v8c6 4 14 4 20 0v-8" stroke="#fff" stroke-width="3" fill="none"/>',
    synth: '<path d="M16 36h6l4-10 6 18 5-12 3 4h8" stroke="#fff" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
};
const uri = (svg: string) => `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
const grad = (a: string, b: string) => `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>`;
export function useEncryptedAvatar(attachmentId: string | null | undefined, ..._rest: unknown[]): string | null {
    if (!attachmentId) return null;
    const m = /^(img|ico|ban)-(.+)$/.exec(attachmentId);
    if (!m) return null;
    const [, kind, key] = m;
    const [a, b] = PAIRS[key] ?? ['#888', '#ccc'];
    if (kind === 'img') return uri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${grad(a, b)}<rect width="64" height="64" fill="url(#g)"/><circle cx="32" cy="26" r="11" fill="rgba(255,255,255,.88)"/><path d="M10 64c2-14 12-20 22-20s20 6 22 20z" fill="rgba(255,255,255,.88)"/></svg>`);
    if (kind === 'ico') return uri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${grad(a, b)}<rect width="64" height="64" fill="url(#g)"/>${GLYPH[key] ?? ''}</svg>`);
    return uri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 160" preserveAspectRatio="xMidYMid slice">${grad(a, b)}<rect width="480" height="160" fill="url(#g)"/><circle cx="380" cy="46" r="26" fill="rgba(255,255,255,.35)"/><path d="M0 120 C80 80 160 130 240 100 S400 70 480 96 V160 H0z" fill="rgba(0,0,0,.18)"/><path d="M0 138 C100 112 200 150 300 128 S420 116 480 130 V160 H0z" fill="rgba(0,0,0,.28)"/></svg>`);
}
export function evictAvatar(): void {}
export function peekAvatarUrl(): string | null { return null; }
export async function preloadAvatar(): Promise<void> {}
export async function preloadAvatars(): Promise<void> {}
export async function loadAvatarToCache(): Promise<null> { return null; }
export function avatarCacheStats() { return { entries: 0, bytes: 0 }; }
export function __resetAvatarCaches(): void {}
export function warmAvatarsFromDiskCache(): void {}
export function preloadAvatarsBackground(): void {}
export const avatarUrlMime = (url: string | null | undefined): string | null => {
    const m = url ? /^data:([^;,]+)/i.exec(url) : null;
    return m ? m[1].toLowerCase() : null;
};
export const __preloadTuning = {};
export function __preloadInFlightCount(): number { return 0; }
export function clearAvatarMemoryCache(): void {}
export function __warmNetworkClaims(): number { return 0; }
export function useFullAvatar(id: string | null | undefined): string | null { return useEncryptedAvatar(id); }
