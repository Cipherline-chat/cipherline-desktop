/* eslint-disable -- harness, not shipped */
// Instagram post / reel embeds (FramePlayerEmbed) in a chat-shaped column: ?col=<chat column px>&layout=compact|expanded&theme=dark|light.
// Thumbnails are drawn here (no linked-site request before play); the reel / post codes are live public ones.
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
import { FramePlayerEmbed } from '../src/components/embeds/FramePlayerEmbed';
import { instagramPlayerFor } from '../src/utils/linkEmbeds/players';
import { setEmbedCompact } from '../src/utils/embedPrefs';
import type { LinkEmbed } from '@cipherline/shared';

const q = new URLSearchParams(location.search);
engine.applyTheme(themes.resolveTheme(q.get('theme') ?? 'dark'));
setEmbedCompact(q.get('layout') === 'compact');
const COL = Number(q.get('col') ?? 480);

function picture(w: number, h: number, hue: number): string {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d')!;
    const gr = g.createLinearGradient(0, 0, w, h);
    gr.addColorStop(0, `hsl(${hue} 60% 55%)`); gr.addColorStop(1, `hsl(${hue + 60} 50% 25%)`);
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,.85)'; g.font = `bold ${Math.round(w / 10)}px sans-serif`; g.fillText(`${w}×${h}`, w * 0.08, h * 0.15);
    return c.toDataURL('image/jpeg', 0.8).split(',')[1];
}
const thumb = (w: number, h: number, hue: number) => ({ mime: 'image/jpeg' as const, width: w, height: h, inline_b64: picture(w, h, hue) });

const ROWS: { label: string; embed: LinkEmbed }[] = [
    { label: 'owner report 12-11 (Cipherline reel)', embed: { url: 'https://www.instagram.com/reel/Dgs0U_9tHMg/?utm_source=ig_web_copy_link', kind: 'card', site: 'Instagram', title: 'Cipherline on Instagram: "tomorrow our servers get 8x bigger"', thumb: thumb(361, 640, 170) } as LinkEmbed },
    { label: 'reel, 9:16 cover', embed: { url: 'https://www.instagram.com/reel/DLHx_WNoXoY/?igsh=MWQ1ZGUxMzBkMA==', kind: 'card', site: 'Instagram', title: 'Mia & Jerrie | Purrfect challenges on Instagram: "New challenge 📦 Mia is so gentle as always 🥹"', thumb: thumb(361, 640, 200) } as LinkEmbed },
    { label: 'reel shared as /p/ (12-12)', embed: { url: 'https://www.instagram.com/p/Dgs0U_9tHMg/', kind: 'card', site: 'Instagram', title: 'Cipherline on Instagram: "a reel shared as a /p/ link"', thumb: thumb(361, 640, 190) } as LinkEmbed },
    { label: 'reel with a wide preview picture (12-12)', embed: { url: 'https://www.instagram.com/reel/DLHx_WNoXoY/', kind: 'card', site: 'Instagram', title: 'Mia & Jerrie on Instagram: "wide preview"', thumb: thumb(1200, 630, 220) } as LinkEmbed },
    { label: 'reel, no preview (older sender)', embed: { url: 'https://www.instagram.com/reel/DLHx_WNoXoY/', kind: 'card' } as LinkEmbed },
    { label: 'photo post, 3:2', embed: { url: 'https://www.instagram.com/p/DcwApJ2SUNd/', kind: 'card', site: 'Instagram', title: 'NASA on Instagram: "Noctilucent clouds over western Kazakhstan"', thumb: thumb(640, 426, 260) } as LinkEmbed },
];

const App = () => (
    <div style={{ display: 'flex', height: '100vh', background: 'rgb(var(--cl-bg, 14 17 28))' }}>
        <div style={{ width: COL, overflowY: 'auto', overflowX: 'hidden', padding: '16px 16px 16px 72px', boxSizing: 'border-box', borderRight: '1px solid #333' }} data-col>
            {ROWS.map((r) => (
                <div key={r.label} data-row={r.label} style={{ marginBottom: 24, color: 'var(--cl-text, #ddd)', font: '14px sans-serif' }}>
                    <div>{r.label}: {r.embed.url}</div>
                    <FramePlayerEmbed embed={r.embed} player={instagramPlayerFor(r.embed.url)!} />
                </div>
            ))}
        </div>
    </div>
);
createRoot(document.getElementById('root')!).render(<App />);
