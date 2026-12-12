import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Server banners must load as BANNERS, not as icons.
 *
 * `ServerIcon` draws both a server's icon and its banner. The image cache
 * (`useEncryptedAvatar`) treats a load with no `kind` as an avatar, and the
 * Cipherline Next RAM work shrinks avatars to ~128 px x DPR in memory. A banner
 * loaded that way came out ~200 px wide and was stretched across the channel
 * list: the "server banners look really low resolution" report (2026-12-11).
 * So every <ServerIcon> fed a banner attachment must pass `banner`, and
 * `banner` must reach the cache as kind 'banner'.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('server banners load full size', () => {
    it('ServerIcon passes kind "banner" to the image cache when told it is a banner', () => {
        const icon = read('server/ServerIcon.tsx');
        expect(icon).toMatch(/const BANNER_KIND = \{ kind: 'banner' \} as const;/);
        expect(icon).toMatch(/useEncryptedAvatar\(attachmentId, token, inlineKey, banner \? BANNER_KIND : undefined\)/);
    });

    for (const file of ['server/ServerChannelList.tsx', 'server/ServerSettingsModal.tsx']) {
        it(`${file}: every ServerIcon given a banner attachment says banner`, () => {
            const src = read(file);
            const tags = src.match(/<ServerIcon\b[\s\S]*?\/>/g) ?? [];
            const bannerTags = tags.filter(t => /attachmentId=\{(server\.banner_attachment|bannerAttachment)\}/.test(t));
            expect(bannerTags.length).toBeGreaterThan(0);
            for (const t of bannerTags) expect(t).toMatch(/^\s*banner\s*$/m);
        });
    }

    it('an icon (no banner prop) is not tagged as a banner', () => {
        const list = read('server/ServerChannelList.tsx');
        const tags = list.match(/<ServerIcon\b[\s\S]*?\/>/g) ?? [];
        for (const t of tags.filter(t => /icon_attachment/.test(t))) expect(t).not.toMatch(/^\s*banner\s*$/m);
    });
});
