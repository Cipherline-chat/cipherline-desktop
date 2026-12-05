/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/settings-descent.css';
import '../src/styles/layout-drift.css';
import '../src/styles/night-dive.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/theme-contrast.css';
import { loadWebFonts } from '../src/utils/webFonts';
import * as engine from '../src/theme/engine';
import React from 'react';
import axios from 'axios';
import { explicitBlurRequiredFor } from '@cipherline/shared';
import { ServerRulesTab } from '../src/components/server/ServerRulesTab';
import { CardBuilder } from '../src/components/server/community/messages/CardBuilder';
import { blankCard } from '../src/components/messageCard/infoCardModel';
import { ExplicitGuard } from '../src/components/explicit/ExplicitMedia';
import { ExplicitViewContext } from '../src/components/explicit/ExplicitContext';
import { makeServerForcesBlur } from '../src/utils/explicitBlur/serverForced';
import { updateExplicitBlurSettings } from '../src/utils/explicitBlur/settings';
import { EXPLICIT_BLUR_SUMMARY } from '../src/utils/rules/rulesCopy';

/**
 * "Server forces blur" + the card builder's picture picker. The REAL components over an app-like backdrop. Only the network, the encrypted store and
 * the NSFW MODEL are stand-ins (mod-closeout-cards-stubs.ts, dialogs-wave3-stubs.ts). In `chat`, the server's ask is read through the SAME
 * makeServerForcesBlur + explicitBlurRequiredFor the Dashboard uses, over a media field shaped exactly like the signed one. In `builder` the picture
 * is chosen with a real file input, shrunk by the real canvas encoder.
 *   ?d=rules   (the Server settings -> Rules & filters screen, the shots script drives it)
 *   ?d=chat    &s=covered|uncovered|unchecked|clear|off   &v=clear|explicit|pending|fail
 *   ?d=builder
 *   &theme=dark|light
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'rules';
const s = q.get('s') ?? 'covered';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1), ME = uid(2);
const CH_RULES = uid(31), CH_OFF = uid(32), CH_MEMES = uid(33);
(window as any).electronAPI = { platform: 'windows' };

// The viewer's OWN setting is Off: the point of the scene is that the server's ask still applies in the channels it covers.
if (d === 'chat') updateExplicitBlurSettings({ mode: s === 'off' ? 'everywhere' : 'off' });

(axios as any).defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const ok = (data: any, headers: any = {}) => ({ data, status: 200, statusText: 'OK', headers, config });
    await wait(60);
    if (/\/ruleset$/.test(url) && m === 'get') return ok({ version: 0, policy_channel_id: null }, { etag: '"v0"' });
    if (/\/ruleset\/signers$/.test(url)) return ok({ signers: [] });
    if (/\/safety$/.test(url) && m === 'get') return ok({ rules: [{ title: 'Be kind' }, { title: 'No spam' }], rules_gate: false });
    if (/\/servers\/[^/]+\/channels$/.test(url)) return ok([
        { channel_id: CH_RULES, name: 'rules', kind: 'text' }, { channel_id: CH_OFF, name: 'off-topic', kind: 'text' }, { channel_id: CH_MEMES, name: 'memes', kind: 'text' }]);
    if (/\/roles$/.test(url)) return ok([{ role_id: uid(41), name: 'Moderator' }]);
    return ok({});
};

const Backdrop: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep)' }}>
        <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 14 }}>
            {[0, 1, 2].map(i => <div key={i} style={{ width: 46, height: 46, borderRadius: i === 0 ? 16 : 23, background: i === 0 ? 'var(--cl-lume)' : 'var(--cl-border)' }} />)}
        </div>
        <div style={{ flex: 1, minWidth: 0, position: 'relative' }}>{children}</div>
    </div>
);
const Panel: React.FC<{ children: React.ReactNode; max?: number }> = ({ children, max = 760 }) => (
    <div style={{ position: 'absolute', inset: 0, overflow: 'auto', display: 'flex', justifyContent: 'center', padding: '20px 16px' }}>
        <div data-testid="panel" style={{ width: '100%', maxWidth: max, minWidth: 0 }}>{children}</div>
    </div>
);
const Bubble: React.FC<{ who: string; children: React.ReactNode }> = ({ who, children }) => (
    <div style={{ padding: '6px 16px', display: 'flex', gap: 10 }}>
        <div style={{ width: 36, height: 36, borderRadius: 18, background: 'var(--cl-border)', flex: 'none' }} />
        <div style={{ minWidth: 0 }}><b style={{ fontSize: 14 }}>{who}</b><div style={{ marginTop: 2 }}>{children}</div></div>
    </div>
);

/** A calm picture (sky, sun, hills) as a blob: URL, the way an attachment arrives after decrypting. */
async function pictureUrl(w: number, h: number, hue: number): Promise<string> {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d')!;
    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, `hsl(${hue} 70% 62%)`); sky.addColorStop(1, `hsl(${(hue + 40) % 360} 80% 82%)`);
    g.fillStyle = sky; g.fillRect(0, 0, w, h);
    g.fillStyle = `hsl(${(hue + 160) % 360} 90% 90%)`; g.beginPath(); g.arc(w * 0.74, h * 0.28, Math.min(w, h) * 0.12, 0, 7); g.fill();
    for (let k = 0; k < 3; k++) {
        g.fillStyle = `hsl(${(hue + 200 + k * 18) % 360} 45% ${38 - k * 8}%)`;
        g.beginPath(); g.moveTo(0, h);
        for (let x = 0; x <= w; x += w / 16) g.lineTo(x, h * (0.62 + k * 0.1) - Math.sin(x / w * 6 + k * 2) * h * 0.08);
        g.lineTo(w, h); g.fill();
    }
    const blob: Blob = await new Promise(r => c.toBlob(b => r(b!), 'image/png'));
    return URL.createObjectURL(blob);
}

// The signed document's media field, scoped to #rules only: covers #rules, not #off-topic.
const MEDIA = { explicit_blur: 'required', scope: { channels: 'include', channel_ids: [CH_RULES] } };
const forces = makeServerForcesBlur(id => (id === SID ? { explicitBlurRequired: c => explicitBlurRequiredFor(MEDIA, c) } : null));

const ChatScene: React.FC = () => {
    const [url, setUrl] = React.useState<string | null>(null);
    React.useEffect(() => { pictureUrl(520, 300, 205).then(setUrl); }, []);
    if (!url) return null;
    const channelId = s === 'uncovered' ? CH_OFF : CH_RULES;
    const chName = s === 'uncovered' ? 'off-topic' : 'rules';
    const view = { scope: 'server' as const, selfUserId: ME, serverId: SID, channelId, serverForcesBlur: forces };
    return (
        <ExplicitViewContext.Provider value={view}>
            <Backdrop>
                <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' }}>
                    <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--cl-border)', fontWeight: 700, display: 'flex', gap: 12, alignItems: 'center' }}>
                        <span># {chName}</span>
                        {s !== 'uncovered' && <span style={{ fontSize: 12, fontWeight: 400, opacity: 0.8 }} data-testid="summary">{EXPLICIT_BLUR_SUMMARY}</span>}
                    </div>
                    <div data-testid="chat-col" style={{ padding: '12px 0', minWidth: 0 }}>
                        <Bubble who="Mia">Here is the picture from the trip.</Bubble>
                        <Bubble who="Mia">
                            <ExplicitGuard url={url} cacheKey={`harness-${s}`} surface="media" mediaKind="image" noun="image" style={{ borderRadius: 12 }}>
                                <img src={url} alt="" width={420} style={{ display: 'block', maxWidth: '100%', borderRadius: 12 }} />
                            </ExplicitGuard>
                        </Bubble>
                        <Bubble who="Ada">Lovely!</Bubble>
                    </div>
                </div>
            </Backdrop>
        </ExplicitViewContext.Provider>
    );
};

const Scene: React.FC = () => {
    if (d === 'chat') return <ChatScene />;
    if (d === 'builder') {
        const view = { scope: 'server' as const, selfUserId: ME };
        return (
            <ExplicitViewContext.Provider value={view}>
                <Backdrop><Panel max={1000}>
                    <CardBuilder server={{ server_id: SID, name: 'Game night' }} token="t" userId={ME} channels={[{ channel_id: CH_RULES, name: 'rules', kind: 'text' }]} initial={null}
                        startDraft={{ ...blankCard(), title: 'Game night is on', body: 'Saturday at 8pm. Bring snacks and a friend.' }} onSave={() => true} onClose={() => undefined} />
                </Panel></Backdrop>
            </ExplicitViewContext.Provider>
        );
    }
    return <Backdrop><Panel max={900}><ServerRulesTab server={{ server_id: SID, name: 'Game night' }} token="t" userId={ME} /></Panel></Backdrop>;
};

createRoot(document.getElementById('root')!).render(<Scene />);
