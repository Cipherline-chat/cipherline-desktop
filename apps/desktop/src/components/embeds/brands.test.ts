import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { brandForMusic, brandForUrl, brandName } from './brands';
import { BRAND_PATHS, TENOR_WORDMARK } from './brandPaths';

describe('service logos on link embeds (owner 2026-12-12)', () => {
    it('the service follows the visible link\'s host, and YouTube\'s path', () => {
        const cases: [string, string | null][] = [
            ['https://www.youtube.com/watch?v=jNQXAC9IVRw', 'youtube'],
            ['https://youtu.be/jNQXAC9IVRw', 'youtube'],
            ['https://www.youtube.com/shorts/4_owvrzTk9c', 'youtubeshorts'],
            ['https://music.youtube.com/watch?v=dQw4w9WgXcQ', 'youtubemusic'],
            ['https://www.instagram.com/reel/Dgs0U_9tHMg/', 'instagram'],
            ['https://www.tiktok.com/@a/video/1', 'tiktok'],
            ['https://vm.tiktok.com/ZM123/', 'tiktok'],
            ['https://clips.twitch.tv/abc', 'twitch'],
            ['https://x.com/a/status/1', 'x'],
            ['https://twitter.com/a/status/1', 'x'],
            ['https://old.reddit.com/r/a/comments/1/', 'reddit'],
            ['https://open.spotify.com/track/1', 'spotify'],
            ['https://soundcloud.com/a/b', 'soundcloud'],
            ['https://music.apple.com/us/album/1', 'applemusic'],
            ['https://tenor.com/view/cat-gif-1', 'tenor'],
            ['https://en.wikipedia.org/wiki/Lake_Bled', null],
            // look-alike hosts are not the service
            ['https://youtube.com.evil.example/watch', null],
            ['https://notyoutube.com/watch', null],
            ['https://instagram.com.phish.example/', null],
            ['javascript:alert(1)', null],
            ['not a url', null],
            ['', null],
        ];
        for (const [u, b] of cases) expect(brandForUrl(u), u).toBe(b);
    });
    it('music providers map to their marks; names are the services\' own', () => {
        expect(brandForMusic('spotify')).toBe('spotify');
        expect(brandForMusic('deezer')).toBe('deezer');
        expect(brandForMusic('nope')).toBeNull();
        expect(brandName('youtubemusic')).toBe('YouTube Music');
        expect(brandName('tenor')).toBe('Tenor');
    });
    it('marks are path data shipped in the app: no URL, no external reference, nothing that runs', () => {
        const all = [...Object.values(BRAND_PATHS), ...TENOR_WORDMARK.map((p) => p.d)];
        for (const d of all) expect(d).toMatch(/^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/);
        const src = fs.readFileSync(path.join(__dirname, 'brandMarks.tsx'), 'utf8') + fs.readFileSync(path.join(__dirname, 'brands.ts'), 'utf8') + fs.readFileSync(path.join(__dirname, 'brandPaths.ts'), 'utf8');
        expect(src).not.toMatch(/https?:\/\/[^\s)]*\.(svg|png|ico)|<img|fetch\(|href=/);
    });
});
