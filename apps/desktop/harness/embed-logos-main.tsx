/* eslint-disable -- harness, not shipped */
// Every link-embed kind that draws a service chip, through the REAL dispatcher (SenderEmbed), in a chat-shaped
// column: ?col=<px>&layout=compact|expanded&theme=dark|light&only=<key,key>. Thumbnails are drawn here (no request).
//   IG_PORT=5491 npx vite --config harness/ig-embeds.vite.config.ts   then open /harness/embed-logos.html
import { createRoot } from 'react-dom/client';
import React from 'react';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/formatting.css';
import '../src/styles/theme-light.css';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import { SenderEmbed } from '../src/components/embeds/SenderEmbed';
import { setEmbedCompact } from '../src/utils/embedPrefs';
import type { LinkEmbed } from '@cipherline/shared';

const q = new URLSearchParams(location.search);
engine.applyTheme(themes.resolveTheme(q.get('theme') ?? 'dark'));
setEmbedCompact(q.get('layout') === 'compact');
const COL = Number(q.get('col') ?? 480);
const ONLY = q.get('only')?.split(',') ?? null;

function picture(w: number, h: number, hue: number): string {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d')!;
    const gr = g.createLinearGradient(0, 0, w, h);
    gr.addColorStop(0, `hsl(${hue} 60% 55%)`); gr.addColorStop(1, `hsl(${hue + 60} 50% 25%)`);
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,.85)'; g.font = `bold ${Math.round(Math.min(w, h) / 8)}px sans-serif`; g.fillText(`${w}×${h}`, w * 0.08, h * 0.5);
    return c.toDataURL('image/jpeg', 0.8).split(',')[1];
}
const pic = (w: number, h: number, hue: number) => ({ mime: 'image/jpeg' as const, width: w, height: h, inline_b64: picture(w, h, hue) });

export const ROWS: { key: string; embed: LinkEmbed }[] = [
    { key: 'youtube', embed: { url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', kind: 'player', player: { provider: 'youtube', id: 'jNQXAC9IVRw' }, site: 'YouTube', title: 'Me at the zoo', author: 'jawed', thumb: pic(480, 270, 10) } as LinkEmbed },
    { key: 'shorts', embed: { url: 'https://www.youtube.com/shorts/4_owvrzTk9c', kind: 'player', player: { provider: 'youtube', id: '4_owvrzTk9c' }, site: 'YouTube', title: 'NASA Hired Stunt Pilots to Catch a Capsule #shorts', author: 'Spaceflightpedia', thumb: pic(480, 360, 30) } as LinkEmbed },
    { key: 'ytmusic', embed: { url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ', kind: 'player', player: { provider: 'youtube', id: 'dQw4w9WgXcQ' }, site: 'YouTube Music', title: 'Never Gonna Give You Up', author: 'Rick Astley', thumb: pic(480, 270, 0) } as LinkEmbed },
    { key: 'tiktok', embed: { url: 'https://www.tiktok.com/@scout2015/video/6718335390845095173', kind: 'player', site: 'TikTok', title: 'Scramble up ur name', author: 'Scout, Suki & Stella', author_handle: '@scout2015', thumb: pic(320, 568, 300), player: { provider: 'tiktok', id: '6718335390845095173' } } as LinkEmbed },
    { key: 'ig-reel', embed: { url: 'https://www.instagram.com/reel/Dgs0U_9tHMg/', kind: 'card', site: 'Instagram', title: 'Cipherline on Instagram: "tomorrow our servers get 8x bigger"', thumb: pic(361, 640, 170) } as LinkEmbed },
    { key: 'ig-p-reel', embed: { url: 'https://www.instagram.com/p/Dgs0U_9tHMg/', kind: 'card', site: 'Instagram', title: 'Cipherline on Instagram: "a reel shared as a /p/ link"', thumb: pic(361, 640, 190) } as LinkEmbed },
    { key: 'ig-reel-square', embed: { url: 'https://www.instagram.com/reel/DLHx_WNoXoY/', kind: 'card', site: 'Instagram', title: 'Mia & Jerrie on Instagram: "a reel whose preview picture is square"', thumb: pic(640, 640, 200) } as LinkEmbed },
    { key: 'ig-reel-wide', embed: { url: 'https://www.instagram.com/reel/DLHx_WNoXoY/', kind: 'card', site: 'Instagram', title: 'Mia & Jerrie on Instagram: "a reel whose preview picture is a wide social card"', thumb: pic(1200, 630, 220) } as LinkEmbed },
    { key: 'ig-photo', embed: { url: 'https://www.instagram.com/p/DcwApJ2SUNd/', kind: 'card', site: 'Instagram', title: 'NASA on Instagram: "Noctilucent clouds"', thumb: pic(640, 426, 260) } as LinkEmbed },
    { key: 'twitch', embed: { url: 'https://clips.twitch.tv/DifficultBumblingHornetPeteZaroll-kszkMZEotS107MhR', kind: 'player', site: 'Twitch', title: 'smol shroud', author: 'shroud', tag: 'World of Warcraft', thumb: pic(640, 360, 270), player: { provider: 'twitch', id: 'clip:DifficultBumblingHornetPeteZaroll-kszkMZEotS107MhR' } } as LinkEmbed },
    { key: 'x', embed: { url: 'https://x.com/someone/status/1859912345678901234', kind: 'post', site: 'X', author: 'Someone', author_handle: '@someone', description: 'top of the Empire State today', images: [pic(640, 480, 210)] } as LinkEmbed },
    { key: 'reddit', embed: { url: 'https://www.reddit.com/r/EarthPorn/comments/1abcd2e/three_views/', kind: 'post', site: 'Reddit', title: 'Three views of the same valley', author: 'r/EarthPorn', author_handle: 'u/some_hiker', score: 8421, comments: 212, images: [pic(640, 480, 120)] } as LinkEmbed },
    { key: 'spotify', embed: { url: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT', kind: 'card', site: 'Spotify', title: 'Never Gonna Give You Up', description: 'Rick Astley · Song · 1987', thumb: pic(300, 300, 140) } as LinkEmbed },
    { key: 'soundcloud', embed: { url: 'https://soundcloud.com/forss/flickermood', kind: 'card', site: 'SoundCloud', title: 'Flickermood', description: 'Forss', thumb: pic(500, 500, 25) } as LinkEmbed },
    { key: 'tenor-page', embed: { url: 'https://tenor.com/view/cat-typing-gif-12002364', kind: 'card', site: 'Tenor', title: 'Cat Typing GIF', thumb: pic(498, 280, 50) } as LinkEmbed },
    { key: 'web', embed: { url: 'https://en.wikipedia.org/wiki/Lake_Bled', kind: 'card', site: 'Wikipedia', title: 'Lake Bled', description: 'Lake Bled is a lake in the Julian Alps.', color: '#3366cc', thumb: pic(640, 360, 200) } as LinkEmbed },
];

const App = () => (
    <div style={{ display: 'flex', height: '100vh', background: 'rgb(var(--cl-bg, 14 17 28))' }}>
        <div style={{ width: COL, overflowY: 'auto', overflowX: 'hidden', padding: '16px 16px 16px 72px', boxSizing: 'border-box', borderRight: '1px solid #333' }} data-col>
            {ROWS.filter((r) => !ONLY || ONLY.includes(r.key)).map((r) => (
                <div key={r.key} data-row={r.key} style={{ marginBottom: 20, color: 'var(--cl-text, #ddd)', font: '12px sans-serif' }}>
                    <div style={{ opacity: .6 }}>{r.key}</div>
                    <SenderEmbed embed={r.embed} />
                </div>
            ))}
        </div>
    </div>
);
createRoot(document.getElementById('root')!).render(<App />);
