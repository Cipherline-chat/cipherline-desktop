/* eslint-disable -- visual harness, not shipped */
// Stands in for hooks/useEncryptedAvatar: an attachment id resolves to a picture the page registered in window.__art.
declare global { interface Window { __art?: Record<string, string> } }
export function useEncryptedAvatar(id: string | null | undefined): string | null { return (id && window.__art?.[id]) || null; }
export const avatarUrlMime = (url: string | null | undefined): string | null => /^data:([^;,]+)/.exec(url ?? '')?.[1] ?? null;
export function evictAvatar(): void {}
export function peekAvatarUrl(id: string | null | undefined): string | null { return (id && window.__art?.[id]) || null; }
export function useFullAvatar(): null { return null; }
export async function preloadAvatar(): Promise<void> {}
export async function preloadAvatars(): Promise<void> {}
export async function loadAvatarToCache(): Promise<null> { return null; }
export function clearAvatarMemoryCache(): void {}
export function avatarCacheStats() { return { entries: 0, bytes: 0 }; }
export function __resetAvatarCaches(): void {}
export async function warmAvatarsFromDiskCache(): Promise<void> {}
export async function restoreCachedAvatars(): Promise<void> {}
export function preloadAvatarsBackground(): void {}
export function serverImageRefs(): never[] { return []; }
export async function warmServerImagesFromDisk(): Promise<number> { return 0; }
export async function preloadServerImagesBackground(): Promise<void> {}
