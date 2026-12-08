/* eslint-disable -- harness, not shipped */
// Music link embeds (2026-12-08) in the REAL Electron main + preload + CSP (harness/music-embeds-electron.mjs).
//
//   ?role=sender    builds each music link's preview the way the composer does (prepareLinkEmbed → main's
//                   unfurler visits the LIVE page), pictures inline (re-encoded smaller when too big to inline:
//                   the upload path is not what this harness checks), the reader's validator on top, and
//                   leaves the messages in window.__built.
//   ?role=receiver  a separate profile draws the rows the way ChatPane does (SenderEmbed with the message's
//                   embeds, MessageEmbed for a link without one); window.__inject(messages) sets them.
//                   &theme=dark|light, &layout=compact|expanded, &embeds=off = Settings → Privacy → "Show embeds" off.
import { createRoot } from 'react-dom/client';
import React from 'react';
import { Hash, Users, Pin, Search } from 'lucide-react';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/layout-drift.css';
import '../src/styles/formatting.css';
import '../src/styles/theme-light.css';
import { loadWebFonts } from '../src/utils/webFonts';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import { MessageEmbed } from '../src/components/embeds/MessageEmbed';
import { SenderEmbed } from '../src/components/embeds/SenderEmbed';
import { senderEmbedsFor } from '../src/components/embeds/senderEmbeds';
import { EmbedPlaybackContext, PlaybackScope } from '../src/components/embeds/embedPlayback';
import { finalizeEmbeds, prepareLinkEmbed } from '../src/utils/linkEmbeds/prepare';
import { reencodeThumb } from '../src/utils/linkEmbeds/thumb';
import { embedUrlsOf } from '../src/utils/formatting/plainText';
import { ToastProvider } from '../src/contexts/ToastContext';
import { setEmbedCompact } from '../src/utils/embedPrefs';
import { secureLocalStore } from '../src/utils/secureLocalStore';

loadWebFonts();
const q = new URLSearchParams(location.search);
engine.applyTheme(themes.resolveTheme(q.get('theme') ?? 'dark'));
const ROLE = q.get('role') ?? 'receiver';
try { await secureLocalStore.hydrate(); } catch (e) { console.warn('[harness] hydrate failed', e); }
if (ROLE === 'receiver') {
    setEmbedCompact(q.get('layout') === 'compact');
    let cur: Record<string, unknown> = {};
    try { cur = JSON.parse(secureLocalStore.getItem('cipherline_privacy_settings') ?? '{}'); } catch { /* fresh */ }
    secureLocalStore.setItem('cipherline_privacy_settings', JSON.stringify({ ...cur, showEmbeds: q.get('embeds') !== 'off' }));
}

export const TEXTS = [
    'this song is stuck in my head https://open.spotify.com/track/4PTG3Z6ehGkBFwjybzWkR8',
    'whole album https://open.spotify.com/album/6N9PS4QXF1D0OWPk0Sxtb4',
    'old soundcloud classic https://soundcloud.com/forss/flickermood',
    'apple people https://music.apple.com/us/album/never-gonna-give-you-up/1559523357?i=1559523359',
    'minecraft ost https://c418.bandcamp.com/track/sweden',
    'deezer link https://www.deezer.com/track/3135556',
    'tidal https://tidal.com/browse/track/1781887',
    'yt music too https://music.youtube.com/watch?v=dQw4w9WgXcQ',
];

// ── sender ──────────────────────────────────────────────────────────────────
async function build(): Promise<any[]> {
    const out: any[] = [];
    for (const text of TEXTS) {
        const url = embedUrlsOf(text)[0];
        const t0 = performance.now();
        const p = await prepareLinkEmbed(url);
        if (!p) { out.push({ type: 'text', text, ms: Math.round(performance.now() - t0) }); continue; }
        // Real sends upload a cover over 12 KB as an encrypted attachment; here it is shrunk until it inlines.
        const small = async (t: any) => {
            for (const edge of [320, 240, 180, 128]) {
                if (!t || t.blob.size <= 12 * 1024) return t;
                t = (await reencodeThumb(new Uint8Array(await t.blob.arrayBuffer()), edge)) ?? undefined;
            }
            return t;
        };
        const embeds = await finalizeEmbeds(text, [{ ...p, thumb: await small(p.thumb), icon: await small(p.icon) }], null, 1500);
        out.push({ type: 'text', text, ...(embeds.length ? { embeds } : {}), ms: Math.round(performance.now() - t0) });
    }
    return out;
}
function Sender() {
    React.useEffect(() => { build().then((b) => { (window as any).__built = b; }); }, []);
    return <div style={{ color: 'var(--cl-text)', padding: 20 }}>building previews…</div>;
}

// ── receiver ────────────────────────────────────────────────────────────────
const WHO = [{ who: 'Mira', color: 'var(--cl-lume)' }, { who: 'Sam', color: 'var(--cl-raise)' }, { who: 'Jo', color: 'var(--cl-surface)' }];
function Text({ text }: { text: string }) {
    const parts = text.split(/(https?:\/\/\S+)/g);
    return <>{parts.map((p, i) => /^https?:\/\//.test(p) ? <span key={i} style={{ color: 'var(--cl-lume-text)' }}>{p}</span> : <React.Fragment key={i}>{p}</React.Fragment>)}</>;
}
function Row({ content, i, scope }: { content: any; i: number; scope: PlaybackScope }) {
    const text: string = content.text ?? '';
    const urls = embedUrlsOf(text);
    const sent = senderEmbedsFor(text, content.embeds, urls);
    const w = WHO[i % WHO.length];
    return (
        <div className="msg-row" data-row={i} style={{ display: 'flex', gap: 12, padding: '6px 16px', minWidth: 0 }}>
            <span style={{ width: 40, height: 40, borderRadius: '50%', background: w.color, flex: 'none', marginTop: 2 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                    <span style={{ fontWeight: 700, color: 'var(--cl-text)', fontSize: 15 }}>{w.who}</span>
                    <span style={{ fontSize: 11.5, color: 'var(--cl-faint)' }}>Today at 9:{String(10 + i).padStart(2, '0')} PM</span>
                </div>
                <div style={{ fontSize: 15, lineHeight: '22px', color: 'var(--cl-text)', overflowWrap: 'anywhere' }}><Text text={text} /></div>
                <EmbedPlaybackContext.Provider value={scope}>
                    <div className="cl-embed-row flex flex-col gap-1 w-full items-start">
                        {urls.slice(0, 5).map((u, k) => {
                            const e = sent.find((x) => x.url === u);
                            return e ? <SenderEmbed key={k} embed={e} /> : <MessageEmbed key={k} url={u} />;
                        })}
                    </div>
                </EmbedPlaybackContext.Provider>
            </div>
        </div>
    );
}
function Receiver() {
    const [msgs, setMsgs] = React.useState<any[] | null>(null);
    const scope = React.useMemo(() => new PlaybackScope(), []);
    (window as any).__inject = (m: any[]) => { (window as any).__msgs = m; setMsgs(m); };
    return (
        <Frame>
            <div id="feed" style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: '8px 0' }}>
                {msgs?.map((c, i) => <Row key={i} content={c} i={i} scope={scope} />)}
            </div>
            <div style={{ padding: '0 16px 16px' }}>
                <div style={{ height: 44, borderRadius: 22, background: 'var(--cl-surface)', color: 'var(--cl-faint)', display: 'flex', alignItems: 'center', padding: '0 16px', fontSize: 14 }}>Message #music</div>
            </div>
        </Frame>
    );
}

// ── Dashboard-shaped frame (pane widths follow Dashboard's rules) ───────────
function paneWidths(W: number) {
    const max = Math.max(500, Math.round(W * 0.35));
    const clampW = (v: number, min: number) => Math.max(min, Math.min(max, v));
    return { left: clampW(0.18 * W, 200), right: clampW(0.2 * W, 240) };
}
const card: React.CSSProperties = { background: 'var(--cl-deep)', borderRadius: 16, overflow: 'hidden', display: 'flex', flexDirection: 'column', minHeight: 0 };
function Frame({ children }: { children: React.ReactNode }) {
    const [W, setW] = React.useState(window.innerWidth);
    React.useEffect(() => { const f = () => setW(window.innerWidth); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f); }, []);
    const { left, right } = paneWidths(W);
    const showRight = W >= 1280;
    return (
        <div id="dash" style={{ display: 'flex', height: '100vh', width: '100vw', overflow: 'hidden', background: 'var(--cl-abyss)', color: 'var(--cl-text)', fontFamily: 'Nunito, system-ui, sans-serif' }}>
            <nav style={{ width: 72, flex: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, paddingTop: 12 }}>
                {[0, 1, 2, 3].map(i => <span key={i} style={{ width: 44, height: 44, borderRadius: 14, background: i === 1 ? 'var(--cl-lume)' : 'var(--cl-raise)' }} />)}
            </nav>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', padding: '6px 10px 10px 2px' }}>
                <aside style={{ ...card, width: left, flex: 'none', padding: 12, gap: 6 }}>
                    <div style={{ fontWeight: 800, fontSize: 15, padding: '4px 6px 10px' }}>Night Shift</div>
                    {['general', 'music', 'memes', 'lfg'].map((c) => (
                        <div key={c} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '6px 8px', borderRadius: 8, background: c === 'music' ? 'var(--cl-raise)' : 'transparent', color: c === 'music' ? 'var(--cl-text)' : 'var(--cl-dim)' }}>
                            <Hash size={15} /> {c}
                        </div>
                    ))}
                </aside>
                <div style={{ width: 10, flex: 'none' }} />
                <main id="chat" className="chat-pane-root" style={{ ...card, flex: 1, minWidth: 0, background: 'var(--cl-abyss)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid var(--cl-border)' }}>
                        <Hash size={17} style={{ color: 'var(--cl-dim)' }} />
                        <span style={{ fontWeight: 800 }}>music</span>
                        <span style={{ flex: 1 }} />
                        <Pin size={16} style={{ color: 'var(--cl-dim)' }} /><Users size={16} style={{ color: 'var(--cl-dim)' }} /><Search size={16} style={{ color: 'var(--cl-dim)' }} />
                    </div>
                    {children}
                </main>
                {showRight && <div style={{ width: 10, flex: 'none' }} />}
                {showRight && (
                    <aside style={{ ...card, width: right, flex: 'none', padding: 14, gap: 10 }}>
                        <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.06em', color: 'var(--cl-faint)' }}>ONLINE — 3</div>
                        {WHO.map((m, i) => (
                            <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                <span style={{ width: 28, height: 28, borderRadius: '50%', background: m.color }} />{m.who}
                            </div>
                        ))}
                    </aside>
                )}
            </div>
        </div>
    );
}

createRoot(document.getElementById('root')!).render(<ToastProvider>{ROLE === 'sender' ? <Sender /> : <Receiver />}</ToastProvider>);
(window as unknown as { __ready: boolean }).__ready = true;
