// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Server banners and icons are warmed like avatars (owner 2026-12-14: first page + server switches felt slow, mostly the banner).
// The key sits on the server row, so a cold one must not ask /attachments/:id/key; banners must keep full size.

const get = vi.fn(async (url: string) => {
    if (/\/download$/.test(String(url))) return { data: { download_url: 'https://blob.test/x', mime_type: 'image/jpeg' } };
    return { data: new Blob(['x']) };
});
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => (get as (...x: unknown[]) => unknown)(...a) } }));
vi.mock('../utils/avatarKeyStore', () => ({ loadAvatarKey: async () => null, saveAvatarKey: async () => true, deleteAvatarKey: async () => {} }));
const disk = new Map<string, Blob>();
vi.mock('../utils/attachmentCache', () => {
    const m: any = ({
    getAvatarBlob: async (id: string) => disk.get(id) ?? null,
    putAvatarBlob: async () => {}, deleteAvatarBlob: async () => {},
});
    // Batched display reads (2026-12-19) on top of this double's own getAvatarBlob: an entry from before display
    // copies, so the loader shrinks it like it always did.
    m.readAvatarsForDisplay = async (ids: string[]) => { const out = new Map(); for (const id of ids) { const b = await m.getAvatarBlob(id); if (b) out.set(id, { blob: b, display: false }); } return out; };
    m.putAvatarDisplay = async () => {};
    m.listCachedAvatarIds = async () => [];
    return m;
});
vi.mock('../utils/crypto', () => ({ importKeyFromBase64: async () => ({}), decryptBlob: async () => new Blob(['img'], { type: 'image/jpeg' }) }));
vi.mock('../contexts/HydrationContext', () => ({ useHydrationGeneration: () => 0 }));
const downscale = vi.fn(async (b: Blob) => b);
vi.mock('../utils/downscaleImage', () => ({ downscaleStill: (b: Blob) => downscale(b), targetEdgeForDpr: () => 128 }));

const mod = await import('./useEncryptedAvatar');

const srv = (n: number) => ({
    icon_attachment: `ic-${n}`, icon_key_b64: 'k', icon_nonce_b64: 'n',
    banner_attachment: `bn-${n}`, banner_key_b64: 'k', banner_nonce_b64: 'n',
});

beforeEach(() => {
    mod.__resetAvatarCaches();
    disk.clear(); get.mockClear(); downscale.mockClear();
    (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => `blob:${Math.random()}`;
    (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};
});

describe('serverImageRefs', () => {
    it('lists banners and icons separately and skips rows without a complete key', () => {
        const r = mod.serverImageRefs([srv(1), { ...srv(2), banner_key_b64: null }, { icon_attachment: null, banner_attachment: null }]);
        expect(r.banners.map(x => x.attachmentId)).toEqual(['bn-1']);
        expect(r.icons.map(x => x.attachmentId)).toEqual(['ic-1', 'ic-2']);
    });
});

describe('warmServerImagesFromDisk', () => {
    it('puts what the disk cache holds in memory with no request, banners at full size', async () => {
        disk.set('bn-1', new Blob(['b'], { type: 'image/jpeg' }));
        disk.set('ic-1', new Blob(['i'], { type: 'image/jpeg' }));
        const n = await mod.warmServerImagesFromDisk([srv(1), srv(2)]);
        expect(n).toBe(2);
        expect(mod.peekAvatarUrl('bn-1')).not.toBeNull();
        expect(mod.peekAvatarUrl('ic-1')).not.toBeNull();
        expect(mod.peekAvatarUrl('bn-2')).toBeNull();
        expect(get).not.toHaveBeenCalled();
        // the icon is shrunk as before; the banner is not
        expect(downscale).toHaveBeenCalledTimes(1);
    });
});

describe('preloadServerImagesBackground', () => {
    it('fetches a miss with the row key (never /key) and skips what is already in memory', async () => {
        disk.set('bn-1', new Blob(['b'], { type: 'image/jpeg' }));
        await mod.warmServerImagesFromDisk([srv(1)]);
        await mod.preloadServerImagesBackground([srv(1), srv(2)], 'tok');
        const urls = get.mock.calls.map(c => String(c[0]));
        expect(urls.some(u => /\/key$/.test(u))).toBe(false);
        expect(urls.some(u => u.includes('bn-1'))).toBe(false);
        expect(mod.peekAvatarUrl('bn-2')).not.toBeNull();
        expect(mod.peekAvatarUrl('ic-2')).not.toBeNull();
    });
});
