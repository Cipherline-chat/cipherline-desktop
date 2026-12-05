/* eslint-disable -- harness stubs, not shipped */
// Stand-in for hooks/useEncryptedAvatar in the explicit-blur harness ONLY: every attachment id resolves
// to the harmless generated stand-in picture (a gradient with abstract shapes), never a real decrypted image.
let standIn: string | null = null;
export const setStandIn = (u: string) => { standIn = u; };

export const useEncryptedAvatar = (id: string | null | undefined) => (id ? standIn : null);
export const evictAvatar = () => {};
export const avatarUrlMime = (): string | null => 'image/png';
export const preloadAvatar = () => {};
export const preloadAvatars = () => {};
export const peekAvatarUrl = (id: string | null | undefined) => (id ? standIn : null);
export const avatarCacheStats = () => ({ entries: 0, bytes: 0 });
export const loadAvatarToCache = async () => standIn;
