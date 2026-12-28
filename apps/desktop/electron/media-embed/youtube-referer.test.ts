import { describe, expect, it } from 'vitest';
import { youTubePlayerReferer, YOUTUBE_REFERER } from './youtube-referer';

const APP = 'http://127.0.0.1:42917/';
const PLAYER = 'https://www.youtube-nocookie.com/embed/wy7_PFy-ztQ?autoplay=1';

describe('youTubePlayerReferer', () => {
    it('replaces the loopback IP on a player request', () => {
        expect(youTubePlayerReferer(PLAYER, APP)).toBe(YOUTUBE_REFERER);
        expect(youTubePlayerReferer('https://www.youtube.com/embed/abc', APP)).toBe(YOUTUBE_REFERER);
    });
    it('leaves everything else alone', () => {
        for (const url of ['https://www.youtube.com/watch?v=x', 'https://evil.example/embed/x', 'https://www.youtube-nocookie.com.evil.example/embed/x', 'http://www.youtube.com/embed/x', 'not a url']) {
            expect(youTubePlayerReferer(url, APP)).toBeNull();
        }
        // dev server, a YouTube page's own requests, none at all
        for (const referer of ['http://localhost:5174/', 'https://www.youtube-nocookie.com/', 'http://127.0.0.1.evil.example/', undefined]) {
            expect(youTubePlayerReferer(PLAYER, referer)).toBeNull();
        }
    });
});
