/**
 * YouTube's embed player answers "This video is unavailable" to a page whose
 * address is a bare IP (found 2026-12-26). The installed app is served from
 * http://127.0.0.1:<port>, so every YouTube / YouTube Music player failed.
 * The player's page request is sent as coming from http://localhost/ instead,
 * which YouTube accepts and which still says nothing about who is asking.
 * The app's own origin does not change (saved data is keyed to it).
 * The Next host does the same (desktop-host/src/youtube_referer.rs).
 */
export const YOUTUBE_REFERER = 'http://localhost/';

const PLAYER_HOSTS = new Set(['www.youtube-nocookie.com', 'www.youtube.com']);

/** The Referer to send instead, or null to leave the request alone. */
export function youTubePlayerReferer(url: string, referer: string | undefined): string | null {
    if (!referer?.startsWith('http://127.0.0.1:')) return null;
    try {
        const u = new URL(url);
        return u.protocol === 'https:' && PLAYER_HOSTS.has(u.hostname) && u.pathname.startsWith('/embed/') ? YOUTUBE_REFERER : null;
    } catch {
        return null;
    }
}
