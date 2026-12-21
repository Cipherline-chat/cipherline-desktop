/* eslint-disable -- harness, not shipped */
// Music card redesign concepts (2026-12-12). ?concept=current|stage|strip &theme=dark|light &state=rest|playing
// Covers are drawn here (canvas, abstract art); track names are made up. "current" is the REAL MusicEmbed.
import { createRoot } from 'react-dom/client';
import React from 'react';
import { Hash, Users, Pin, Search, Play, Pause, ExternalLink, Heart, Headphones, Repeat2, MessageCircle, X, ListMusic } from 'lucide-react';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/layout-drift.css';
import '../src/styles/formatting.css';
import '../src/styles/theme-light.css';
import '../src/styles/sender-embeds.css';
import './music-cards-concepts.css';
import '../src/styles/brand-fonts.css';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import { MusicEmbed } from '../src/components/embeds/MusicEmbed';
import { musicRefOf } from '../src/utils/linkEmbeds/musicLinks';
import { YouTubeEmbed } from '../src/components/embeds/YouTubeEmbed';
import { EmbedPlaybackContext, PlaybackScope } from '../src/components/embeds/embedPlayback';
import { ToastProvider } from '../src/contexts/ToastContext';
import { PLATFORM_LOGOS } from '../src/components/integrations/platformLogoData';


const q = new URLSearchParams(location.search);
engine.applyTheme(themes.resolveTheme(q.get('theme') ?? 'dark'));
const CONCEPT = q.get('concept') ?? 'stage';
const PLAYING = q.get('state') === 'playing';

// ── covers ────────────────────────────────────────────────────────────────
function drawCover(seed: number, a: string, b: string, c: string): string {
    const cv = document.createElement('canvas'); cv.width = cv.height = 240;
    const x = cv.getContext('2d')!;
    const g = x.createLinearGradient(0, 0, 240, 240); g.addColorStop(0, a); g.addColorStop(1, b);
    x.fillStyle = g; x.fillRect(0, 0, 240, 240);
    let s = seed;
    const r = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
    for (let i = 0; i < 7; i++) {
        x.globalAlpha = 0.18 + r() * 0.35; x.fillStyle = i % 2 ? c : '#ffffff';
        x.beginPath(); x.arc(r() * 240, r() * 240, 20 + r() * 90, 0, Math.PI * 2); x.fill();
    }
    x.globalAlpha = 1;
    return cv.toDataURL('image/jpeg', 0.72);
}

// ── data the card would carry (sender-side, inside the encrypted message) ─────
const WAVE = [59,64,72,66,73,71,72,74,74,66,72,82,73,82,82,78,84,73,49,48,71,60,68,82,80,79,77,79,74,67,80,68,60,71,69,75,74,80,60,72,81,78,78,75,74,80,67,64,68,56,78,73,66,74,77,74,79,81,66,64,68,68,81,68,76,82,78,78,78,82,70,77,83,82,82,74,81,79,76,78,77,72,75,78,82,78,71,70,69,80,83,79,53,35,25,23];
type Card = {
    url: string; provider: 'soundcloud' | 'spotify' | 'youtube_music'; kind: string; title: string; artist: string;
    album?: string; year?: string; dur: number; pos: number; plays?: string; likes?: string; reposts?: string; comments?: string;
    genre?: string; wave?: number[]; tracks?: [string, string][]; cover?: string; desc?: string;
};
const CARDS: Card[] = [
    { url: 'https://soundcloud.com/forss/flickermood', provider: 'soundcloud', kind: 'Track', title: 'Night Drive (Extended Mix)', artist: 'Lumen Arc',
      year: '2025', dur: 252, pos: 97, plays: '977K', likes: '2.6K', reposts: '414', comments: '403', genre: 'Electronic', wave: WAVE },
    { url: 'https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8', provider: 'spotify', kind: 'Song', title: 'Paper Lanterns', artist: 'The Quiet Hours',
      album: 'Low Tide', year: '2024', dur: 214, pos: 71, desc: 'The Quiet Hours · Low Tide · Song · 2024' },
    { url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ', provider: 'youtube_music', kind: 'Song', title: 'Golden Hour Static', artist: 'Mira Vale',
      album: 'Afterglow', year: '2025', dur: 238, pos: 64, plays: '2.1M' },
    { url: 'https://soundcloud.com/forss/sets/ecclesia', provider: 'soundcloud', kind: 'Playlist · 12 tracks', title: 'Late Set: Winter Sessions', artist: 'Lumen Arc',
      year: '2025', dur: 2890, pos: 97, plays: '41K', likes: '880', genre: 'Deep House', wave: WAVE.slice().reverse(),
      tracks: [['Night Drive (Extended Mix)', '4:12'], ['Lowlight', '5:03'], ['Glass Harbour', '6:21'], ['Afterhours Tram', '3:58']] },
];
const COVERS: [number, string, string, string][] = [[3, '#ff7a18', '#3a0ca3', '#ffd166'], [11, '#0b3d2e', '#1db954', '#e9f5db'], [7, '#ff3b3b', '#2b0a3d', '#ffb4a2'], [19, '#1d2b64', '#f8cdda', '#ff5500']];

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const BRAND: Record<Card['provider'], string> = { soundcloud: '#ff5500', spotify: '#1ed760', youtube_music: '#ff0033' };
const SITE: Record<Card['provider'], string> = { soundcloud: 'SoundCloud', spotify: 'Spotify', youtube_music: 'YouTube Music' };

function Mark({ p, size = 14 }: { p: Card['provider']; size?: number }) {
    const l = PLATFORM_LOGOS[p];
    return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ flex: 'none' }}>{l.under}<path d={l.d} fill={l.color} /></svg>;
}
function Wave({ c, bars }: { c: Card; bars: number }) {
    const src = c.wave!;
    const lo = Math.min(...src), hi = Math.max(...src);
    const vals = Array.from({ length: bars }, (_, i) => src[Math.floor(i * src.length / bars)]);
    const played = PLAYING ? c.pos / c.dur : 0;
    return (
        <div className="cl-mx-wave" role="slider" aria-label="Seek" aria-valuemin={0} aria-valuemax={c.dur} aria-valuenow={PLAYING ? c.pos : 0}>
            {vals.map((v, i) => <i key={i} className={i / bars < played ? 'on' : ''} style={{ height: `${14 + 86 * Math.pow((v - lo) / (hi - lo), 2.4)}%` }} />)}
        </div>
    );
}
function Progress({ c }: { c: Card }) {
    const p = PLAYING ? c.pos / c.dur : 0;
    return <div className="cl-mx-line"><span style={{ width: `${p * 100}%` }} />{PLAYING && <b style={{ left: `${p * 100}%` }} />}</div>;
}
function Stats({ c }: { c: Card }) {
    return (
        <div className="cl-mx-stats">
            <span>{fmt(c.dur)}</span>
            {c.plays && <span><Headphones />{c.plays}</span>}
            {c.likes && <span><Heart />{c.likes}</span>}
            {c.reposts && <span><Repeat2 />{c.reposts}</span>}
            {c.genre && <span className="cl-mx-tag">#{c.genre}</span>}
            {!c.genre && c.year && <span>{c.year}</span>}
        </div>
    );
}
function StateChip({ c }: { c: Card }) {
    return PLAYING ? <span className="cl-mx-state"><span className="cl-mx-eq"><i /><i /><i /></span>Playing</span> : <span className="cl-mx-kind">{c.kind}</span>;
}
function Chip({ c }: { c: Card }) { return <span className="cl-mx-chip" title={SITE[c.provider]}><Mark p={c.provider} /><b>{SITE[c.provider]}</b></span>; }
function Deck({ c }: { c: Card }) {
    if (!PLAYING) return null;
    if (c.provider === 'spotify') return <div className="cl-mx-deck" style={{ height: 80 }}><em>Spotify's own player bar (80 px, stays visible)</em></div>;
    if (c.provider === 'youtube_music') return <div className="cl-mx-deck" style={{ aspectRatio: '16 / 9' }}><img src={c.cover} alt="" /><em>YouTube's own player (video stays visible)</em></div>;
    return null;
}
function Credit({ c }: { c: Card }) {
    if (c.provider !== 'soundcloud') return null;
    return <div className="cl-mx-credit"><Mark p="soundcloud" size={12} /><span>Streams from SoundCloud</span><span className="cl-mx-by">· by {c.artist}</span><a href={c.url}>Listen on SoundCloud <ExternalLink /></a></div>;
}

// ── concept A: Stage ────────────────────────────────────────────────────────
function Stage({ c }: { c: Card }) {
    const sc = c.provider === 'soundcloud';
    return (
        <div className="cl-se cl-mx" style={{ ['--cl-mx-brand' as string]: BRAND[c.provider] }} data-concept="stage">
            <div className="cl-se-amb" aria-hidden="true"><img src={c.cover} alt="" /></div>
            <div className="cl-se-veil" aria-hidden="true" />
            <div className="cl-mx-head">
                <div className="cl-mx-cover"><img src={c.cover} alt="" /></div>
                <div className="cl-mx-meta">
                    <div className="cl-mx-top"><Chip c={c} /><StateChip c={c} /><span style={{ flex: 1 }} />
                        <button className="cl-mx-icon" title="Open"><ExternalLink /></button>
                        {PLAYING && <button className="cl-mx-icon" title="Close player"><X /></button>}</div>
                    <a className="cl-mx-title" href={c.url}>{c.title}</a>
                    <div className="cl-mx-artist"><b>{c.artist}</b>{c.album ? ` · ${c.album}` : ''}</div>
                    <Stats c={c} />
                </div>
            </div>
            {c.provider !== 'youtube_music' || !PLAYING ? (
                <div className="cl-mx-bar">
                    {(sc || !PLAYING) && <button className="cl-mx-play" aria-label={PLAYING ? 'Pause' : 'Play'}>{PLAYING ? <Pause /> : <Play />}</button>}
                    {c.wave ? <Wave c={c} bars={72} /> : <Progress c={c} />}
                    <span className="cl-mx-time">{PLAYING ? <><b>{fmt(c.pos)}</b> / {fmt(c.dur)}</> : fmt(c.dur)}</span>
                </div>
            ) : null}
            {c.tracks && <div className="cl-mx-list">{c.tracks.map(([t, d], i) => <div key={i} className={PLAYING && i === 0 ? 'on' : ''}><span>{PLAYING && i === 0 ? <span className="cl-mx-eq"><i /><i /><i /></span> : i + 1}</span><span>{t}</span><span>{d}</span></div>)}<div className="cl-mx-more"><ListMusic size={13} />8 more tracks · Open the playlist</div></div>}
            <Deck c={c} />
            {PLAYING && <Credit c={c} />}
        </div>
    );
}

// ── concept B: Strip ────────────────────────────────────────────────────────
function Strip({ c }: { c: Card }) {
    const sc = c.provider === 'soundcloud';
    return (
        <div className="cl-se cl-mx cl-mx--strip" style={{ ['--cl-mx-brand' as string]: BRAND[c.provider] }} data-concept="strip">
            <div className="cl-se-amb" aria-hidden="true"><img src={c.cover} alt="" /></div>
            <div className="cl-se-veil" aria-hidden="true" />
            <div className="cl-mx-row">
                <div className="cl-mx-cover"><img src={c.cover} alt="" />
                    {(!PLAYING || sc) && <button className="cl-mx-play" aria-label={PLAYING ? 'Pause' : 'Play'}>{PLAYING ? <Pause /> : <Play />}</button>}
                    <span className="cl-mx-strip-logo"><Mark p={c.provider} size={14} /></span></div>
                <div className="cl-mx-meta" style={{ gap: 2 }}>
                    <a className="cl-mx-title" href={c.url}>{c.title}</a>
                    <div className="cl-mx-artist"><b>{c.artist}</b>{c.album ? ` · ${c.album}` : ''}</div>
                    <div className="cl-mx-sub">
                        {PLAYING ? <StateChip c={c} /> : <span>{c.kind}</span>}
                        {c.plays && <span><Headphones size={11} />{c.plays}</span>}
                        {c.likes && <span><Heart size={11} />{c.likes}</span>}
                        {c.genre && <span>#{c.genre}</span>}
                    </div>
                </div>
                <div className="cl-mx-corner">
                    <button className="cl-mx-icon" title="Open"><ExternalLink /></button>
                    {PLAYING && <button className="cl-mx-icon" title="Close player"><X /></button>}
                </div>
            </div>
            {!(c.provider === 'youtube_music' && PLAYING) && (
                <div className="cl-mx-bar">
                    {c.wave ? <Wave c={c} bars={96} /> : <Progress c={c} />}
                    <span className="cl-mx-time">{PLAYING ? <><b>{fmt(c.pos)}</b> / {fmt(c.dur)}</> : fmt(c.dur)}</span>
                </div>
            )}
            <Deck c={c} />
            {PLAYING && <Credit c={c} />}
        </div>
    );
}

// ── current (the real component) ──────────────────────────────────────────
function Current({ c }: { c: Card }) {
    const b64 = c.cover!.split(',')[1];
    if (c.provider === 'youtube_music') return <YouTubeEmbed url={c.url} />;
    const embed: any = { url: c.url, kind: 'card', site: SITE[c.provider], title: c.title, description: c.desc ?? `${c.artist}`, thumb: { mime: 'image/jpeg', width: 240, height: 240, inline_b64: b64 } };
    return <MusicEmbed url={c.url} ref_={musicRefOf(c.url)!} embed={embed} />;
}

// ── real (the shipped redesign, 2026-12-12): ?concept=real&layout=expanded|compact ──
const LAYOUT = (q.get('layout') ?? 'expanded') as 'expanded' | 'compact';
const toSecs = (t: string) => { const [m, x] = t.split(':').map(Number); return m * 60 + x; };
const num = (v?: string) => v ? Math.round(parseFloat(v) * (v.endsWith('M') ? 1e6 : v.endsWith('K') ? 1e3 : 1)) : undefined;
function Real({ c }: { c: Card }) {
    const b64 = c.cover!.split(',')[1];
    const ref = musicRefOf(c.url)!;
    const music: any = {
        duration_s: c.dur, plays: num(c.plays), likes: num(c.likes), reposts: num(c.reposts), genre: c.genre, released: c.year, album: c.album, wave: c.wave,
        tracks: c.tracks ? 12 : undefined, list: c.tracks?.map(([title, d]) => ({ title, duration_s: toSecs(d) })),
    };
    const embed: any = c.provider === 'youtube_music'
        ? { url: c.url, kind: 'player', site: 'YouTube', title: c.title, author: `${c.artist} - Topic`, player: { provider: 'youtube', id: 'dQw4w9WgXcQ' }, thumb: { mime: 'image/jpeg', width: 240, height: 240, inline_b64: b64 } }
        : { url: c.url, kind: 'card', site: SITE[c.provider], title: c.title, description: c.desc ?? c.artist, thumb: { mime: 'image/jpeg', width: 240, height: 240, inline_b64: b64 }, music };
    return <MusicEmbed url={c.url} ref_={ref} embed={embed} layout={LAYOUT} />;
}

function OwnScope({ children }: { children: React.ReactNode }) { const s = React.useMemo(() => new PlaybackScope(), []); return <EmbedPlaybackContext.Provider value={s}>{children}</EmbedPlaybackContext.Provider>; }

// ── frame ─────────────────────────────────────────────────────────────────
const WHO = [{ who: 'Mira', color: 'var(--cl-lume)' }, { who: 'Sam', color: 'var(--cl-raise)' }, { who: 'Jo', color: 'var(--cl-surface)' }];
function Row({ c, i }: { c: Card; i: number }) {
    const w = WHO[i % WHO.length];
    const Comp = CONCEPT === 'real' ? Real : CONCEPT === 'current' ? Current : CONCEPT === 'strip' ? Strip : Stage;
    return (
        <div className="msg-row" data-row={i} style={{ display: 'flex', gap: 12, padding: '6px 16px', minWidth: 0 }}>
            <span style={{ width: 40, height: 40, borderRadius: '50%', background: w.color, flex: 'none', marginTop: 2 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                    <span style={{ fontWeight: 700, color: 'var(--cl-text)', fontSize: 15 }}>{w.who}</span>
                    <span style={{ fontSize: 11.5, color: 'var(--cl-faint)' }}>Today at 9:{String(10 + i).padStart(2, '0')} PM</span>
                </div>
                <div style={{ fontSize: 15, lineHeight: '22px', color: 'var(--cl-text)', overflowWrap: 'anywhere' }}><span style={{ color: 'var(--cl-lume-text)' }}>{c.url}</span></div>
                <div className="cl-embed-row flex flex-col gap-1 w-full items-start"><Comp c={c} /></div>
            </div>
        </div>
    );
}
function paneWidths(W: number) {
    const max = Math.max(500, Math.round(W * 0.35));
    const clampW = (v: number, min: number) => Math.max(min, Math.min(max, v));
    return { left: clampW(0.18 * W, 200), right: clampW(0.2 * W, 240) };
}
const panel: React.CSSProperties = { background: 'var(--cl-deep)', borderRadius: 16, overflow: 'hidden', display: 'flex', flexDirection: 'column', minHeight: 0 };
function App() {
    const W = window.innerWidth;
    const { left, right } = paneWidths(W);
    const scope = React.useMemo(() => new PlaybackScope(), []);
    const only = q.get('only');
    const list = only ? CARDS.filter((_, i) => only.split(',').includes(String(i))) : CARDS;
    return (
        <div id="dash" style={{ display: 'flex', height: '100vh', width: '100vw', overflow: 'hidden', background: 'var(--cl-abyss)', color: 'var(--cl-text)', fontFamily: 'Nunito, system-ui, sans-serif' }}>
            <nav style={{ width: 72, flex: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, paddingTop: 12 }}>
                {[0, 1, 2, 3].map(i => <span key={i} style={{ width: 44, height: 44, borderRadius: 14, background: i === 1 ? 'var(--cl-lume)' : 'var(--cl-raise)' }} />)}
            </nav>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', padding: '6px 10px 10px 2px' }}>
                <aside style={{ ...panel, width: left, flex: 'none', padding: 12, gap: 6 }}>
                    <div style={{ fontWeight: 800, fontSize: 15, padding: '4px 6px 10px' }}>Night Shift</div>
                    {['general', 'music', 'memes', 'lfg'].map((ch) => (
                        <div key={ch} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '6px 8px', borderRadius: 8, background: ch === 'music' ? 'var(--cl-raise)' : 'transparent', color: ch === 'music' ? 'var(--cl-text)' : 'var(--cl-dim)' }}><Hash size={15} /> {ch}</div>
                    ))}
                </aside>
                <div style={{ width: 10, flex: 'none' }} />
                <main id="chat" className="chat-pane-root" style={{ ...panel, flex: 1, minWidth: 0, background: 'var(--cl-abyss)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid var(--cl-border)' }}>
                        <Hash size={17} style={{ color: 'var(--cl-dim)' }} /><span style={{ fontWeight: 800 }}>music</span><span style={{ flex: 1 }} />
                        <Pin size={16} style={{ color: 'var(--cl-dim)' }} /><Users size={16} style={{ color: 'var(--cl-dim)' }} /><Search size={16} style={{ color: 'var(--cl-dim)' }} />
                    </div>
                    <div id="feed" style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: '8px 0' }}>
                        {PLAYING && CONCEPT === 'real'
                            ? list.map((c) => <OwnScope key={c.url}><Row c={c} i={CARDS.indexOf(c)} /></OwnScope>)
                            : <EmbedPlaybackContext.Provider value={scope}>{list.map((c) => <Row key={c.url} c={c} i={CARDS.indexOf(c)} />)}</EmbedPlaybackContext.Provider>}
                    </div>
                </main>
                <div style={{ width: 10, flex: 'none' }} />
                <aside style={{ ...panel, width: right, flex: 'none', padding: 14, gap: 10 }}>
                    <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.06em', color: 'var(--cl-faint)' }}>ONLINE — 3</div>
                    {WHO.map((m, i) => <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span style={{ width: 28, height: 28, borderRadius: '50%', background: m.color }} />{m.who}</div>)}
                </aside>
            </div>
        </div>
    );
}
if (q.get('break')) { const st = document.createElement('style'); st.textContent = '.cl-mx{width:900px!important} .cl-mu-bar{width:900px!important}'; document.head.appendChild(st); }
CARDS.forEach((c, i) => { c.cover = drawCover(...COVERS[i]); });
createRoot(document.getElementById('root')!).render(<ToastProvider><App /></ToastProvider>);
(window as any).__ready = true;
