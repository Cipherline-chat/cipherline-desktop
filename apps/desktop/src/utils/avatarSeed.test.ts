// @vitest-environment jsdom
/**
 * Owner 2026-12-19: launch pictures must be there, not come in. On a slow PC the encrypted disk restore finished
 * ~1 s AFTER the live Home replaced the painted copy, so every Home avatar and server icon dropped to its letters for
 * that second. The live Home's first build now takes the copy's own pictures (utils/avatarSeed.ts).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { seedAvatarsFromCopy, peekAvatarSeed, clearAvatarSeed, AVATAR_ID_ATTR } from './avatarSeed';

const PIC = (n: number) => `data:image/webp;base64,${'A'.repeat(n)}`;
function copyWith(imgs: Array<[string | null, string | null]>): HTMLElement {
    const root = document.createElement('div');
    for (const [id, src] of imgs) {
        const img = document.createElement('img');
        if (id) img.setAttribute(AVATAR_ID_ATTR, id);
        if (src) img.setAttribute('src', src);
        root.appendChild(img);
    }
    return root;
}

describe('avatar seed from the painted Home copy', () => {
    beforeEach(() => clearAvatarSeed());

    it('takes each pictured id once, the largest copy when one person is drawn twice', () => {
        const n = seedAvatarsFromCopy(copyWith([['a', PIC(10)], ['a', PIC(40)], ['b', PIC(5)], ['a', PIC(20)]]));
        expect(n).toBe(2);
        expect(peekAvatarSeed('a')).toBe(PIC(40));
        expect(peekAvatarSeed('b')).toBe(PIC(5));
    });

    it('ignores pictures without an id, without a src, or with anything but an inline image', () => {
        seedAvatarsFromCopy(copyWith([[null, PIC(10)], ['c', null], ['d', 'blob:http://x/1'], ['e', 'https://evil.example/a.png']]));
        expect(peekAvatarSeed('c')).toBeNull();
        expect(peekAvatarSeed('d')).toBeNull();
        expect(peekAvatarSeed('e')).toBeNull();
    });

    it('is cleared with the session', () => {
        seedAvatarsFromCopy(copyWith([['a', PIC(10)]]));
        clearAvatarSeed();
        expect(peekAvatarSeed('a')).toBeNull();
    });
});

describe('useEncryptedAvatar reads the seed', () => {
    beforeEach(() => { vi.resetModules(); });

    it('a seeded id is shown at once, marked as its own still, and gone after a session clear', async () => {
        const seedMod = await import('./avatarSeed');
        const av = await import('../hooks/useEncryptedAvatar');
        const anim = await import('./animatedImage');
        seedMod.seedAvatarsFromCopy(copyWith([['s1', PIC(30)]]));
        expect(av.peekAvatarUrl('s1')).toBe(PIC(30));
        // A canvas-made WebP is one frame: the still gate must not hold it back.
        expect(anim.peekStill(PIC(30))).toBe(PIC(30));
        av.clearAvatarMemoryCache();
        expect(av.peekAvatarUrl('s1')).toBeNull();
    }, 30_000); // imports the whole avatar hook graph: slow under a parallel run
});
