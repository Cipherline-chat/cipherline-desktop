/* eslint-disable -- harness, not shipped */
/**
 * The small game window (contract §23): a stand-in for Dashboard's views (server A with the game, a DM with a message
 * box and a call bar, server B, Home, Settings over everything) round the REAL MiniappChannelView, the REAL frame layer
 * and small window, over a test game (mini-game-frame.html) that counts its own page loads. Dashboard's one line is run
 * as it is: the server in front is told to the store. All API traffic is an in-page stub.
 *
 *   ?theme=dark|light|midnight|hc-dark|hc-light   ?rtl=1   ?trust=reviewed (another developer's app)
 *   ?owner=0 (somebody else runs the rooms)   ?members=3
 * Two apps with rooms: Table Flip, and Watch Party with the host's own player (the script stands in for YouTube).
 */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import '../src/styles/layout-drift.css';
import { ToastProvider } from '../src/contexts/ToastContext';
import secureLocalStore from '../src/utils/secureLocalStore';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { setMiniappsHostForTests, type MiniappsPlatformHost } from '../src/miniapps/host';
import { miniappsStore, useMiniapps } from '../src/miniapps/store';
import { MiniappFrameLayer } from '../src/miniapps/FrameLayer';
import { MiniappChannelView } from '../src/miniapps/ui/MiniappChannelView';
import { registerMiniappNavigator } from '../src/miniapps/cards/openMiniapp';
import { setMiniappsIdentity } from '../src/miniapps/runtime/records';
import { dispatchMiniappWs } from '../src/miniapps/runtime/wsBus';
import { registerMediaSlot } from '../src/miniapps/runtime/extensions';
import { createMediaSlot, MediaSlot, MEDIA_METHODS } from '../src/miniapps/media';
import { AppChannelRow } from '../src/miniapps/ui/AppChannelRow';

const q = new URLSearchParams(location.search);
applyTheme((THEMES as any)[q.get('theme') ?? 'dark']);
if (q.get('rtl') === '1') document.documentElement.dir = 'rtl';
document.body.style.background = 'var(--cl-abyss)';

const ME = 'me', APP = 'a0000000-0000-4000-8000-00000000000b', TABLE = 'b0000000-0000-4000-8000-000000000001';
const APP2 = 'a0000000-0000-4000-8000-00000000000c', PARTY = 'b0000000-0000-4000-8000-000000000002';
const make = (id: string, name: string, install: string, room: string, label: string, caps: string[]) => ({ install, room, channel: `c-${id}`, name, manifest: {
    manifest_version: 1, id, name, version: '1.0.0', description: '', icon: 'icon.png', age_rating: '0+', kind: 'on_device', bridge: 1,
    entry: 'index.html', platforms: ['desktop'], sessions: { shared: true }, layouts: ['center'], shape: 'text', capabilities: ['members.names', 'ui.fullscreen', ...caps],
    actions: [{ id: 'rooms.create', label, default: 'everyone' }],
} });
const APPS = [make('cl.boardnight', 'Table Flip', APP, TABLE, 'Open a table', []), make('cl.watchparty', 'Watch Party', APP2, PARTY, 'Start a party', ['media.youtube'])];
const owner = q.get('owner') !== '0';
const server = { over: false, fail: false, members: Number(q.get('members') ?? 1), calls: [] as string[] };
(window as any).__server = server;
const room = (a: typeof APPS[number]) => ({ session_id: a.room, install_id: a.install, created_by: owner ? ME : 'elena', join: 'open', max_members: 4, members: server.members, here: server.members, faces: [ME], me: owner ? 'owner' : 'member', can_manage: owner, code: null, card: null, created_at: '2026-12-24T00:00:00Z', active_at: '2026-12-24T00:00:00Z' });
axios.defaults.adapter = async (config) => {
    const p = new URL(String(config.url ?? ''), 'http://x').pathname;
    let data: any = {}, status = 200;
    const inst = APPS.find(a => p.includes(`/installs/${a.install}`));
    const ofRoom = APPS.find(a => p.includes(`/rooms/${a.room}`));
    if (/\/miniapps\/releases\//.test(p)) { const a = APPS.find(x => p.includes(x.manifest.id)) ?? APPS[0]; data = { release_id: `rel-${a.manifest.id}`, app_id: a.manifest.id, version: '1.0.0', bundle_hash: 'f'.repeat(32), manifest: a.manifest }; }
    else if (inst && p.endsWith('/me')) data = { install_id: inst.install, app_id: inst.manifest.id, release_id: `rel-${inst.manifest.id}`, pending_release_id: null, channel_id: inst.channel, capabilities: inst.manifest.capabilities, settings: {}, actions: ['rooms.create'], can_manage: true, app_user_id: 'meappuseridaaaaaaaaaaaaaa', rooms: true, storage: { stored_bytes: 0, cap_bytes: null }, ...(q.get('trust') ? { trust: { tier: q.get('trust'), developer_name: 'Someone', developer_key: null } } : {}) };
    else if (inst && p.endsWith('/sessions')) data = { sessions: [{ session_id: inst.install, install_id: inst.install, mode: 'shared', created_by: ME, spectators: true, head_seq: 0, players: [] }] };
    else if (ofRoom && /\/(leave|end)$/.test(p)) {
        await new Promise(r => setTimeout(r, 400));
        if (server.fail) status = 500; else server.calls.push(`${p.split('/').pop()} ${ofRoom.name}`);
    }
    else if (ofRoom && p.endsWith('/members')) data = { user_ids: [ME], next: null };
    else if (ofRoom) { if (server.over) { status = 410; data = { code: 'MINIAPP_ROOM_ENDED' }; } else data = room(ofRoom); }
    else if (/\/members$/.test(p)) data = { members: [{ user_id: ME, app_user_id: 'meappuseridaaaaaaaaaaaaaa' }] };
    else if (p.endsWith('/events')) data = { events: [], head_seq: 0 };
    else if (p.endsWith('/snapshot')) data = { head_seq: 0, snapshot: null };
    else if (p.endsWith('/member-grants')) data = { members: [] };
    const res = { data, status, statusText: String(status), headers: {}, config } as any;
    if (status >= 400) throw Object.assign(new Error(String(status)), { isAxiosError: true, response: res, config });
    return res;
};
registerMediaSlot({ create: createMediaSlot as never, Slot: MediaSlot as never, methods: MEDIA_METHODS } as never);

let frames = 0;
setMiniappsHostForTests({
    prepare: async () => ({ frame_id: `f${++frames}`, frame_src: `${location.origin}/harness/mini-game-frame.html` }),
    closeFrame: async () => undefined, setFrameVisible: async () => undefined, revoke: async () => undefined,
    seal: async () => ({ nonce_b64: '', ciphertext_b64: '', signature_b64: '' }), open: async () => { throw new Error('no'); },
    cacheUsage: async () => ({ used_bytes: 0, budget_bytes: 0 }), setCacheBudget: async () => undefined, clearCache: async () => undefined,
    onFrameStopped: () => () => undefined,
} as unknown as MiniappsPlatformHost);

type Tab = 'a' | 'b' | 'dm' | 'home';
const Composer = ({ to }: { to: string }) => (
    <div className="cl-composer" data-testid="composer" style={{ margin: '0 14px 14px', padding: '8px 8px 8px 14px', borderRadius: 14, background: 'var(--cl-raise)', display: 'flex', alignItems: 'center', gap: 8 }}>
        <input aria-label="Message" placeholder={`Message ${to}`} style={{ flex: 1, minWidth: 0, background: 'none', border: 0, color: 'var(--cl-text)', fontSize: 14 }} />
        <button data-testid="send" style={{ padding: '6px 14px', borderRadius: 10, border: 0, background: 'var(--cl-lume)', color: 'var(--cl-on-lume)', fontWeight: 800 }}>Send</button>
    </div>
);
const Chat = ({ title }: { title: string }) => (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--cl-border)', color: 'var(--cl-text)', fontWeight: 800 }}>{title}</div>
        <div style={{ flex: 1, minHeight: 0, padding: 18, color: 'var(--cl-muted)', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 10, overflow: 'hidden' }}>
            <div><b style={{ color: 'var(--cl-text)' }}>Elena</b> &nbsp;checkers after this?</div>
            <div><b style={{ color: 'var(--cl-text)' }}>Kenji</b> &nbsp;give me two minutes</div>
        </div>
        <Composer to={title} />
    </div>
);

function Window() {
    useMiniapps();
    const [tab, setTab] = React.useState<Tab>('a');
    const [settings, setSettings] = React.useState(false);
    const [call, setCall] = React.useState(false);
    const [menu, setMenu] = React.useState(false);
    const gate = settings ? null : tab === 'a' ? 's1' : tab === 'b' ? 's2' : null; // Dashboard's settingsOpen ? null : gateServerId
    React.useLayoutEffect(() => { miniappsStore.setFrontServer(gate); }, [gate]);
    React.useEffect(() => {
        registerMiniappNavigator((serverId, installId) => {
            setTab(serverId === 's1' ? 'a' : 'b'); setSettings(false);
            const a = APPS.find(x => x.install === installId)!;
            miniappsStore.openStage({ installId, serverId, channelId: a.channel, appId: a.manifest.id });
            return true;
        });
        Object.assign(window, {
            __tab: setTab, __settings: setSettings, __call: setCall, __menu: setMenu, __store: miniappsStore, __ws: dispatchMiniappWs,
            __ready: true,
        });
    }, []);
    const rail = (id: Tab, label: string) => <button data-testid={`rail-${id}`} aria-pressed={tab === id} onClick={() => setTab(id)} style={{ width: 52, height: 44, borderRadius: 14, border: '1px solid var(--cl-border)', background: tab === id ? 'var(--cl-raise)' : 'var(--cl-deep)', color: 'var(--cl-text)', fontWeight: 800, fontSize: 12 }}>{label}</button>;
    return (
        <ToastProvider>
            <div data-layout="drift" style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
                <div className="drag-region" style={{ height: 32, flex: 'none', color: 'var(--cl-faint)', fontSize: 12, padding: '7px 14px', boxSizing: 'border-box' }}>Cipherline</div>
                <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 10, padding: '0 8px 8px 0' }}>
                    <div style={{ width: 62, flex: 'none', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                        {rail('home', 'Home')}{rail('dm', 'DMs')}{rail('a', 'Owls')}{rail('b', 'Guild')}
                        <button data-testid="rail-settings" onClick={() => setSettings(true)} style={{ marginTop: 'auto', width: 52, height: 44, borderRadius: 14, border: '1px solid var(--cl-border)', background: 'var(--cl-deep)', color: 'var(--cl-text)' }}>Set</button>
                    </div>
                    <aside style={{ width: 'clamp(200px, 18vw, 320px)', flex: 'none', background: 'var(--cl-deep)', borderRadius: 18, padding: 14, color: 'var(--cl-muted)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <b style={{ color: 'var(--cl-text)' }}>{tab === 'a' ? 'Night Owls' : tab === 'b' ? 'Raid Guild' : tab === 'dm' ? 'Messages' : 'Home'}</b>
                        <span># general</span><span># memes</span>
                        {tab === 'a' && APPS.map(a => <AppChannelRow key={a.install} className="flex items-center gap-2 rounded-lg px-2 py-1" ch={{ channel_id: a.channel, server_id: 's1', name: a.name, miniapp_install_id: a.install, miniapp_app_id: a.manifest.id }} />)}
                    </aside>
                    <main className="app-pane3-sheet" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--cl-abyss)', borderRadius: 18, border: '1px solid var(--cl-border)', position: 'relative' }}>
                        {tab === 'a' ? <MiniappChannelView channel={null} serverId="s1" token="harness" chat={<Chat title="#general" />} />
                            : tab === 'home' ? <div style={{ padding: 24, color: 'var(--cl-text)', display: 'grid', gridTemplateColumns: 'repeat(2,1fr)', gap: 12 }}>{['Friends', 'Calls', 'Recent', 'Files'].map(x => <div key={x} style={{ height: 150, borderRadius: 16, background: 'var(--cl-deep)', padding: 14 }}>{x}</div>)}</div>
                                : <Chat title={tab === 'dm' ? 'Elena' : '#raid-planning'} />}
                        {menu && <div role="menu" data-testid="menu" style={{ position: 'absolute', right: 10, bottom: 80, width: 220, height: 200, zIndex: 50, background: 'var(--cl-raise)', border: '1px solid var(--cl-border)', borderRadius: 12, padding: 10, color: 'var(--cl-text)' }}>A menu</div>}
                    </main>
                    {tab !== 'home' && (
                        <aside style={{ width: 'clamp(240px, 20vw, 380px)', flex: 'none', background: 'var(--cl-deep)', borderRadius: 18, position: 'relative', color: 'var(--cl-muted)', padding: 14 }}>
                            <b style={{ color: 'var(--cl-text)' }}>Members</b><div>Elena</div><div>Kenji</div><div>Mira</div>
                            {call && <div data-over-panel="bar" style={{ position: 'absolute', left: 8, right: 8, bottom: 8 }}>
                                <div className="cl-console" data-testid="call-controls" style={{ display: 'flex', justifyContent: 'center', gap: 8, padding: 10, height: 96, boxSizing: 'border-box', alignItems: 'center', borderRadius: 16, background: 'var(--cl-raise)', border: '1px solid var(--cl-lume)' }}>
                                    {['Mute', 'Deafen', 'Leave'].map(x => <button key={x} style={{ padding: '8px 10px', borderRadius: 10, border: 0, background: 'var(--cl-deep)', color: 'var(--cl-text)' }}>{x}</button>)}
                                </div>
                            </div>}
                        </aside>
                    )}
                </div>
                {settings && <div data-testid="settings" className="sd-root" style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'var(--cl-abyss)', color: 'var(--cl-text)', padding: 60 }}><h2>Settings</h2><button data-testid="settings-close" onClick={() => setSettings(false)}>Close</button></div>}
                <MiniappFrameLayer token="harness" />
            </div>
        </ToastProvider>
    );
}

const st = document.createElement('style');
st.textContent = 'html,body,#root{height:100%;margin:0}';
document.head.appendChild(st);

(async () => {
    try { await secureLocalStore.hydrate(); } catch { /* a cold store is fine for a harness */ }
    secureLocalStore.setItem('cipherline_user_id', ME);
    try { await secureLocalStore.whenAccountReady(); } catch { /* */ }
    setMiniappsIdentity({ userId: ME, deviceId: '44444444-4444-4444-8444-444444444444' });
    miniappsStore.setAccount(ME);
    miniappsStore.openStage({ installId: APP, serverId: 's1', channelId: APPS[0].channel, appId: APPS[0].manifest.id });
    createRoot(document.getElementById('root')!).render(<Window />);
})();
