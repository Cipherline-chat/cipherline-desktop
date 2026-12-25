// Harness, not shipped: ids starting "pic-" are a drawn face, anything else has no picture.
// PNG, not SVG: the app's image-URL check refuses an SVG data URL.
const drawn = new Map<string, string>();
const url = (id: string) => {
    let out = drawn.get(id);
    if (out) return out;
    let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
    const c = document.createElement('canvas'); c.width = c.height = 96;
    const g = c.getContext('2d')!;
    g.fillStyle = `hsl(${h},55%,45%)`; g.fillRect(0, 0, 96, 96);
    g.fillStyle = `hsl(${h},60%,82%)`; g.beginPath(); g.arc(48, 38, 18, 0, 7); g.fill(); g.beginPath(); g.ellipse(48, 92, 34, 28, 0, 0, 7); g.fill();
    drawn.set(id, out = c.toDataURL('image/png'));
    return out;
};
const pic = (id?: string | null) => (id && id.startsWith('pic-') ? url(id) : null);
export const useEncryptedAvatar = (id: string | null | undefined, _token?: unknown) => pic(id);
export const peekAvatarUrl = pic;
export const evictAvatar = (_id: string) => {};
export const avatarUrlMime = (_u: string | null | undefined) => null;
export const loadAvatarToCache = async () => {};
export const clearAvatarMemoryCache = () => {};
export const avatarCacheStats = () => ({ entries: 0, bytes: 0 });
export const preloadAvatar = async () => {};
export const warmAvatarsFromDiskCache = async () => 0;
export const restoreCachedAvatars = async () => {};
export const serverImageRefs = () => ({ banners: [], icons: [] });
export const warmServerImagesFromDisk = async () => 0;
export const preloadServerImagesBackground = async () => {};
