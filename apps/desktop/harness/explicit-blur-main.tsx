/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/layout-drift.css';
import '../src/styles/night-dive.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/theme-contrast.css';
import '../src/styles/dialog-server.css';
import '../src/styles/settings-descent.css';
import { loadWebFonts } from '../src/utils/webFonts';
import * as engine from '../src/theme/engine';
import React from 'react';
import FileViewer from '../src/components/FileViewer';
import { EncryptedAvatar } from '../src/components/EncryptedAvatar';
import { Banner } from '../src/components/Banner';
import { ServerIcon } from '../src/components/server/ServerIcon';
import { ExplicitGuard } from '../src/components/explicit/ExplicitMedia';
import { ExplicitViewContext } from '../src/components/explicit/ExplicitContext';
import ExplicitBlurSettings from '../src/components/explicit/ExplicitBlurSettings';
import { useExplicitUploadCheck } from '../src/components/explicit/ExplicitUploadWarning';
import { verdictCache, reveal } from '../src/utils/explicitBlur/verdictCache';
import { explicitClassifier } from '../src/utils/explicitBlur/client';
import { updateExplicitBlurSettings } from '../src/utils/explicitBlur/settings';
import { setStandIn } from './explicit-blur-stubs';
import type { ExplicitScores } from '../src/utils/explicitBlur/classifier';

/**
 * Explicit-image comfort filter QA. ?s=<scene>&theme=dark|light&reveal=1
 * Scenes: chat, members, server, upload, settings.
 * The classifier is NOT run: the verdict is seeded as explicit for the keys named "bad*" on a harmless generated stand-in
 * picture (soft gradient + abstract shapes), so every pixel here is a layout/visual check of the blur, not of the model.
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const scene = q.get('s') ?? 'chat';
const theme = q.get('theme') ?? 'dark';
const revealed = q.get('reveal') === '1';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };

const EXPLICIT: ExplicitScores = { Drawing: 0, Hentai: 0.02, Neutral: 0.06, Porn: 0.9, Sexy: 0.02 };
const CLEAR: ExplicitScores = { Drawing: 0.05, Hentai: 0, Neutral: 0.93, Porn: 0.01, Sexy: 0.01 };

async function standInBlob(): Promise<Blob> {
    const c = document.createElement('canvas'); c.width = 640; c.height = 420;
    const g = c.getContext('2d')!;
    const lg = g.createLinearGradient(0, 0, 640, 420);
    lg.addColorStop(0, '#3a86c8'); lg.addColorStop(0.55, '#8f5fd0'); lg.addColorStop(1, '#e8826a');
    g.fillStyle = lg; g.fillRect(0, 0, 640, 420);
    g.fillStyle = 'rgba(255,255,255,.28)'; g.beginPath(); g.arc(470, 130, 90, 0, 7); g.fill();
    g.fillStyle = 'rgba(20,30,60,.45)'; g.beginPath(); g.moveTo(0, 420); g.lineTo(180, 210); g.lineTo(330, 420); g.fill();
    g.fillStyle = 'rgba(20,30,60,.6)'; g.beginPath(); g.moveTo(220, 420); g.lineTo(430, 170); g.lineTo(640, 420); g.fill();
    g.fillStyle = '#fff'; g.font = '600 38px sans-serif'; g.fillText('stand-in picture', 150, 80);
    return new Promise(r => c.toBlob(b => r(b!), 'image/png'));
}

const Frame: React.FC<{ children: React.ReactNode; width?: number }> = ({ children, width }) => (
    <div id="stage" style={{ minHeight: '100vh', boxSizing: 'border-box', padding: 24, background: 'var(--cl-abyss)', color: 'var(--cl-text)', fontFamily: 'var(--cl-font-body, sans-serif)' }}>
        <div style={{ maxWidth: width ?? 760, margin: '0 auto' }}>{children}</div>
    </div>
);

const Msg: React.FC<{ who: string; time: string; children: React.ReactNode; avatarId?: string; userId?: string }> = ({ who, time, children, avatarId, userId }) => (
    <div style={{ display: 'flex', gap: 12, padding: '10px 0' }}>
        <EncryptedAvatar attachmentId={avatarId ?? null} userId={userId ?? who} token="t" className="w-10 h-10 shrink-0" fallbackSize={20} />
        <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}><b>{who}</b><span style={{ fontSize: 12, color: 'var(--cl-faint)' }}>{time}</span></div>
            <div style={{ marginTop: 4 }}>{children}</div>
        </div>
    </div>
);

function Chat({ url }: { url: string }) {
    return (
        <Frame width={900}>
            <h3 style={{ margin: '0 0 8px' }}># photos</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 200px', gap: 24, alignItems: 'start' }}>
                <div>
                    <Msg who="Mara" time="Today at 4:12 PM" avatarId="ok1" userId="mara">
                        <div>a few from the weekend</div>
                        <div style={{ marginTop: 6 }}><FileViewer objectUrl={url} filename="IMG_2041.png" mime="image/png" /></div>
                    </Msg>
                    <Msg who="Jonah" time="Today at 4:14 PM" avatarId="bad1" userId="jonah">
                        <div style={{ marginTop: 2 }}><FileViewer objectUrl={url + '#clear'} filename="trail.png" mime="image/png" /></div>
                    </Msg>
                </div>
                <div style={{ paddingTop: 10 }}>
                    <div style={{ fontSize: 12, color: 'var(--cl-faint)', marginBottom: 6 }}>Priya sent a sticker</div>
                    <ExplicitGuard sniff surface="media" mediaKind="image" noun="sticker" cacheKey="st:bad" style={{ borderRadius: 12 }}>
                        <img src={url} alt="" width={160} height={160} style={{ objectFit: 'cover', borderRadius: 12, display: 'block' }} />
                    </ExplicitGuard>
                </div>
            </div>
        </Frame>
    );
}

function Members({ url }: { url: string }) {
    const rows: Array<[string, string, string]> = [['Mara', 'ok1', 'mara'], ['Jonah', 'bad1', 'jonah'], ['Priya', 'bad2', 'priya'], ['You', 'bad1', 'me']];
    return (
        <Frame width={900}>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 280px) minmax(280px, 340px)', gap: 24, alignItems: 'start' }}>
                <div style={{ background: 'var(--cl-deep)', border: '1px solid var(--cl-border)', borderRadius: 16, padding: 12 }}>
                    <div style={{ fontSize: 12, color: 'var(--cl-faint)', margin: '2px 6px 8px' }}>MEMBERS - 4</div>
                    {rows.map(([name, av, uid]) => (
                        <div key={name} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px' }}>
                            <EncryptedAvatar attachmentId={av} userId={uid} token="t" className="w-8 h-8 shrink-0" fallbackSize={16} />
                            <span>{name}{uid === 'me' ? ' (you: never blurred)' : ''}</span>
                        </div>
                    ))}
                </div>
                <div style={{ background: 'var(--cl-deep)', border: '1px solid var(--cl-border)', borderRadius: 20, overflow: 'hidden' }}>
                    <Banner attachmentId="bad" fallbackUserId="jonah" token="t" height={110} bypassFriendGate />
                    <div style={{ padding: '0 16px 16px', marginTop: -36 }}>
                        <div style={{ width: 80, height: 80, borderRadius: 999, overflow: 'hidden', border: '4px solid var(--cl-deep)', background: 'var(--cl-raise)' }}>
                            <EncryptedAvatar attachmentId="bad1" userId="jonah" token="t" className="w-full h-full" fallbackSize={32} disableClickProfile bypassFriendGate animate explicitRevealable />
                        </div>
                        <div style={{ marginTop: 8, fontWeight: 600, fontSize: 18 }}>Jonah</div>
                        <div style={{ color: 'var(--cl-muted)', fontSize: 13 }}>jonah on Cipherline</div>
                    </div>
                </div>
            </div>
        </Frame>
    );
}

function Server({ url }: { url: string }) {
    return (
        <Frame width={900}>
            <div style={{ display: 'grid', gridTemplateColumns: '72px minmax(280px, 340px)', gap: 24, alignItems: 'start' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center', background: 'var(--cl-deep)', border: '1px solid var(--cl-border)', borderRadius: 16, padding: '12px 0' }}>
                    {[['s1', 'ok1', 'Game Night'], ['s2', 'bad1', 'After Dark'], ['s3', 'bad2', 'Late Show']].map(([id, att, name]) => (
                        <ServerIcon key={id} serverId={id} name={name} attachmentId={att} keyB64="k" nonceB64="n" token="t" className="w-11 h-11 rounded-2xl" />
                    ))}
                </div>
                <div style={{ background: 'var(--cl-deep)', border: '1px solid var(--cl-border)', borderRadius: 16, overflow: 'hidden' }}>
                    <div className="relative shrink-0 w-full overflow-hidden h-36">
                        <ServerIcon serverId="s2" name="After Dark" attachmentId="bad1" keyB64="k" nonceB64="n" token="t" className="w-full h-full object-cover" animate explicitRevealable />
                        <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-cl-deep via-cl-deep/70 to-transparent pointer-events-none" />
                        <h2 style={{ position: 'absolute', left: 12, bottom: 8, margin: 0, fontSize: 18 }}>After Dark</h2>
                    </div>
                    <div style={{ padding: 12, color: 'var(--cl-muted)', fontSize: 13 }}>Click the blurred banner to show it. The small rail icons stay blurred with no text.</div>
                </div>
            </div>
        </Frame>
    );
}

function Upload({ url }: { url: string }) {
    const { checkBeforeUpload, uploadWarning } = useExplicitUploadCheck();
    React.useEffect(() => {
        (explicitClassifier as any).classifyBlob = async () => EXPLICIT;
        void (async () => { const b = await (await fetch(url)).blob(); void checkBeforeUpload(b); })();
    }, []);
    return <Frame><div style={{ color: 'var(--cl-muted)' }}>Settings, Profile: choosing a new picture.</div>{uploadWarning}</Frame>;
}

function Settings() {
    return <Frame width={720}><ExplicitBlurSettings /></Frame>;
}

(async () => {
    const blob = await standInBlob();
    const url = URL.createObjectURL(blob);
    setStandIn(url);
    for (const k of ['bad', 'bad1', 'bad2']) {
        void verdictCache.resolve('av:' + k, async () => EXPLICIT);
        void verdictCache.resolve('bn:' + k, async () => EXPLICIT);
        void verdictCache.resolve('si:' + k, async () => EXPLICIT);
    }
    void verdictCache.resolve('av:ok1', async () => CLEAR);
    void verdictCache.resolve('si:ok1', async () => CLEAR);
    void verdictCache.resolve(url, async () => EXPLICIT);              // the first chat attachment
    void verdictCache.resolve(url + '#clear', async () => CLEAR);      // the second (checked: fine)
    void verdictCache.resolve('st:bad', async () => EXPLICIT);
    if (scene === 'settings') updateExplicitBlurSettings({ mode: (q.get('mode') as any) ?? 'servers' });
    if (revealed) { reveal(url); reveal('bn:bad'); reveal('av:bad1'); reveal('si:bad1'); reveal('st:bad'); }
    await new Promise(r => setTimeout(r, 60));
    const view = { scope: 'server' as const, selfUserId: 'me' };
    const body = scene === 'members' ? <Members url={url} /> : scene === 'server' ? <Server url={url} /> : scene === 'upload' ? <Upload url={url} /> : scene === 'settings' ? <Settings /> : <Chat url={url} />;
    createRoot(document.getElementById('root')!).render(<ExplicitViewContext.Provider value={view}>{body}</ExplicitViewContext.Provider>);
    (window as any).__ready = true;
})();
