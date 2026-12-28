/** An app's own icon.png is its tile. The bytes are only used when they match the signed release. */
import { describe, expect, it, vi } from 'vitest';
import { APP_ICON_TTL_MS, appIcon, noteRelease, refreshAppIcon, setAppIconFeed, type AppIconAnswer } from '../appIcons';

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const sha = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource))].map(x => x.toString(16).padStart(2, '0')).join('');
const release = async (app_id: string, over: Record<string, unknown> = {}) => ({
    app_id, bundle_hash: 'a'.repeat(64), manifest: { icon: 'img/icon.png' },
    files: [{ path: 'img/icon.png', bytes: png.length, sha256: await sha(png) }], ...over,
});

describe('app icons', () => {
    it("uses the bundle's icon", async () => {
        const get = vi.fn(async () => png);
        await noteRelease(await release('x.one'), get);
        expect(appIcon('x.one')).toMatch(/^data:image\/png;base64,/);
        expect(get).toHaveBeenCalledWith('a'.repeat(64), 'img/icon.png');
    });
    it('keeps the letter when the bytes are not the signed ones', async () => {
        await noteRelease(await release('x.two'), async () => new Uint8Array([9, 9]));
        expect(appIcon('x.two')).toBeNull();
    });
    it.each([
        ['an app kept on its maker’s server', 'x.three', { host_url: 'https://x.example' }],
        ["one of Cipherline's own apps", 'cl.watchparty', {}],
        ['a huge picture', 'x.four', { files: [{ path: 'img/icon.png', bytes: 5_000_000, sha256: 'b'.repeat(64) }] }],
        ['a type that is not a flat picture', 'x.five', { manifest: { icon: 'icon.svg' }, files: [{ path: 'icon.svg', bytes: 3, sha256: 'b'.repeat(64) }] }],
    ])('does not fetch for %s', async (_w, id, over) => {
        const get = vi.fn(async () => png);
        await noteRelease(await release(id, over), get);
        expect(get).not.toHaveBeenCalled();
        expect(appIcon(id)).toBeNull();
    });
});

describe("the developer portal's picture", () => {
    const ref = (n: string) => ({ attachment_id: `${n.repeat(8)}-1111-4111-8111-111111111111`, key_b64: '', nonce_b64: '', sha256: n.repeat(64), mime_type: 'image/png', download_url: 'https://media.test/x' });
    const feedOf = (picture: unknown, release_id: string | null = null) => ({
        icon: vi.fn(async () => ({ picture, release_id }) as AppIconAnswer),
        release: vi.fn(async () => undefined),
        open: vi.fn(async (p: { sha256: string }) => `blob:${p.sha256.slice(0, 1)}`),
    });

    it('wins over the bundle icon, and a newer one appears without reinstalling', async () => {
        await noteRelease(await release('p.one'), async () => png);
        const feed = feedOf(ref('a'));
        setAppIconFeed(feed);
        await refreshAppIcon('p.one', 1_000);
        expect(appIcon('p.one')).toBe('blob:a');
        feed.icon.mockResolvedValue({ picture: ref('b') as never, release_id: null });
        await refreshAppIcon('p.one', 2_000);                       // still fresh: not asked again
        expect(appIcon('p.one')).toBe('blob:a');
        await refreshAppIcon('p.one', 1_000 + APP_ICON_TTL_MS);
        expect(appIcon('p.one')).toBe('blob:b');
        feed.icon.mockResolvedValue({ picture: null, release_id: null });   // removed in the portal
        await refreshAppIcon('p.one', 1_000 + 2 * APP_ICON_TTL_MS);
        expect(appIcon('p.one')).toMatch(/^data:image\/png/);
    });
    it('with no portal picture, reads the release once so the bundle icon shows where no release was loaded', async () => {
        const feed = feedOf(null, 'r1');
        setAppIconFeed(feed);
        await refreshAppIcon('p.two', 1_000);
        await refreshAppIcon('p.two', 1_000 + APP_ICON_TTL_MS);
        expect(feed.release).toHaveBeenCalledTimes(1);
        expect(feed.release).toHaveBeenCalledWith('r1');
    });
    it("does not ask about Cipherline's own apps, and keeps the letter when the API has no such route", async () => {
        const feed = feedOf(null);
        setAppIconFeed(feed);
        await refreshAppIcon('cl.watchparty', 1_000);
        expect(feed.icon).not.toHaveBeenCalled();
        feed.icon.mockRejectedValue(new Error('404'));
        await refreshAppIcon('p.three', 1_000);
        expect(appIcon('p.three')).toBeNull();
    });
});
