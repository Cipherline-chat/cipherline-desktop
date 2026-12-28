/* eslint-disable -- harness, not shipped */
/**
 * App shapes (owner 2026-12-12) in the app's own window layout (data-layout="drift", the Dashboard's pane classes):
 * the REAL ServerChannelList with app rows (a click opens, a second click on the open app closes),
 * the REAL AppStage / MiniappChannelView in the chat pane, the REAL MiniappRightPanel (panel app, or the chat beside
 * the app) over the REAL ServerContextPanel members list, and the REAL frame layer over a fake platform host serving
 * the stub app page. Pane placement is miniapps/stage.ts's stagePlacement, exactly what Dashboard runs. The chat is a
 * stand-in (ChatPane needs the whole app). All API traffic is an in-page axios stub: nothing leaves the page.
 *
 *   ?app=board|cal|sound   open that app (Board Night = text, Calendar = full, Soundboard = panel)
 *   ?companion=1           then single-click #general (its chat goes beside the app)
 *   ?theme=dark|light      ?broken=1  positive control: square frame corners and a header pushed out of its pane
 * Driven by harness/app-shapes-shots.mjs.
 */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
import { Hash } from 'lucide-react';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/layout-drift.css';
import { ServerChannelList } from '../src/components/server/ServerChannelList';
import { ServerContextPanel, type ServerContextPanelProps } from '../src/components/server/ServerContextPanel';
import { ToastProvider } from '../src/contexts/ToastContext';
import secureLocalStore from '../src/utils/secureLocalStore';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { setMiniappsHostForTests, type MiniappsPlatformHost } from '../src/miniapps/host';
import { miniappsStore, useMiniapps } from '../src/miniapps/store';
import { stagePlacement, COMPANION_MIN_PX } from '../src/miniapps/stage';
import { MiniappFrameLayer } from '../src/miniapps/FrameLayer';
import { MiniappChannelView } from '../src/miniapps/ui/MiniappChannelView';
import { MiniappPanelChat, MiniappRightPanel } from '../src/miniapps/ui/MiniappRightPanel';
import { setMiniappsIdentity } from '../src/miniapps/runtime/records';
import { ALL_PERMISSIONS, DEFAULT_EVERYONE_PERMISSIONS } from '@cipherline/shared';
import type { CategoryInfo, ChannelInfo, ServerInfo } from '../src/hooks/useServers';

const q = new URLSearchParams(location.search);
applyTheme(THEMES[(q.get('theme') === 'light' ? 'light' : 'dark')]);
document.body.style.background = 'var(--cl-abyss)';
const broken = q.get('broken') === '1';
if (broken) document.documentElement.style.setProperty('--mapp-pane-corner', '0px');
const ME = 'me';

// ── server, channels, apps ─────────────────────────────────────────────────
const SERVER = { server_id: 's1', name: 'Night Owls', description: null, owner_user_id: ME, created_at: '' } as unknown as ServerInfo;
const cat = (id: string, name: string, position: number, kind = 'text'): CategoryInfo =>
    ({ category_id: id, server_id: 's1', name, position, kind, icon_name: null, parent_category_id: null, icon_emoji: null }) as CategoryInfo;
const ch = (id: string, name: string, parent: string | null, position: number, kind = 'text', extra: Record<string, unknown> = {}): ChannelInfo => ({
    channel_id: id, server_id: 's1', kind, name, topic: null, icon_emoji: null, icon_name: null,
    position, parent_category_id: parent, active_call_session_id: null, member_limit: null, max_calls: null,
    my_permissions: ALL_PERMISSIONS.toString(), can_start_call: true, ...extra,
}) as ChannelInfo;
const IDS = { board: 'a0000000-0000-4000-8000-00000000000b', cal: 'a0000000-0000-4000-8000-00000000000c', sound: 'a0000000-0000-4000-8000-00000000000e' };
const APP_IDS = { board: 'cl.boardnight', cal: 'cl.calendar', sound: 'cl.soundboard' };
const NAMES = { board: 'Table Flip', cal: 'Event Calendar', sound: 'Soundboard' };
const SHAPES = { board: 'text', cal: 'full', sound: 'panel' } as const;
type AppKey = keyof typeof IDS;
const appCh = (k: AppKey, pos: number) => ch(`app-${k}`, NAMES[k], 'apps', pos, 'app', { miniapp_install_id: IDS[k], miniapp_app_id: APP_IDS[k], miniapp_platforms: ['desktop'] });
const categories = [cat('welcome', 'Welcome', 1000), cat('community', 'Community', 2000), cat('apps', 'Apps', 3000)];
const channels = [
    ch('rules', 'rules', 'welcome', 1000), ch('announcements', 'announcements', 'welcome', 2000),
    ch('general', 'general', 'community', 1000), ch('memes', 'memes', 'community', 2000), ch('pets', 'pets', 'community', 3000),
    appCh('board', 1000), appCh('cal', 2000), appCh('sound', 3000),
];

const members = ['Dawson', 'Elena', 'Kenji', 'Mira', 'Priya', 'Tomas', 'Hana', 'Jun', 'Rio', 'Okoye', 'Ada', 'Sam'].map((name, i) => ({
    user_id: i === 0 ? ME : `u${i}`, username: name, discriminator: 1000 + i, nickname: null, avatar_url: null,
    status: i < 8 ? 'online' : 'offline', joined_at: '2026-01-01T00:00:00Z', muted_until: null, role_ids: [],
}));
const roles = [{ role_id: 'ev', name: '@everyone', position: 0, is_everyone: true, hoisted: false, color: -1, permissions: DEFAULT_EVERYONE_PERMISSIONS.toString() }];
const statuses = Object.fromEntries(members.map(m => [m.user_id, { status: m.status, custom_status_text: null, custom_status_emoji: null, current_game: null }]));

const manifest = (k: AppKey) => ({
    manifest_version: 1, id: APP_IDS[k], name: NAMES[k], version: '1.0.0', description: '', icon: 'icon.png', age_rating: '0+', kind: 'on_device', bridge: 1,
    entry: 'index.html', platforms: ['desktop'], sessions: { shared: true }, layouts: q.get('both') ? ['center', 'right_panel'] : ['center'], shape: SHAPES[k],
    capabilities: ['members.names', 'ui.fullscreen'], actions: [],
});
const keyOf = (installId: string) => (Object.entries(IDS).find(([, v]) => v === installId)?.[0] ?? 'board') as AppKey;

axios.defaults.adapter = async (config) => {
    const url = String(config.url ?? '');
    const p = new URL(url, 'http://x').pathname;
    let data: unknown = [];
    let m: RegExpMatchArray | null;
    if (/\/servers\/s1\/members$/.test(p)) data = members;
    else if (/\/servers\/s1\/roles$/.test(p)) data = roles;
    else if (/\/me\/permissions$/.test(p)) data = { permissions: ALL_PERMISSIONS.toString() };
    else if ((m = p.match(/\/miniapps\/releases\/rel-(\w+)/))) data = { release_id: `rel-${m[1]}`, app_id: APP_IDS[m[1] as AppKey], version: '1.0.0', bundle_hash: 'f'.repeat(32), manifest: manifest(m[1] as AppKey) };
    else if ((m = p.match(/\/miniapps\/installs\/([^/]+)\/me$/))) {
        const k = keyOf(m[1]);
        data = { install_id: m[1], app_id: APP_IDS[k], release_id: `rel-${k}`, pending_release_id: null, channel_id: `app-${k}`, capabilities: manifest(k).capabilities, settings: {}, actions: [], can_manage: true, app_user_id: 'meappuseridaaaaaaaaaaaaaa', storage: { stored_bytes: 0, cap_bytes: null } };
    } else if ((m = p.match(/\/miniapps\/installs\/([^/]+)\/sessions$/))) data = { sessions: [{ session_id: m[1], install_id: m[1], mode: 'shared', created_by: ME, spectators: false, head_seq: 0, players: [] }] };
    else if (p.includes('/miniapps/installs/') && p.endsWith('/members')) data = { members: [{ user_id: ME, app_user_id: 'meappuseridaaaaaaaaaaaaaa' }] };
    else if (p.endsWith('/events')) data = { events: [], head_seq: 0 };
    else if (p.endsWith('/snapshot')) data = { head_seq: 0, snapshot: null };
    else if (p.includes('/miniapps/')) data = {};
    return { data, status: 200, statusText: 'OK', headers: {}, config } as any;
};

let frames = 0;
const host: MiniappsPlatformHost = {
    prepare: async () => ({ frame_id: `f${++frames}`, frame_src: `${location.origin}/harness/miniapps-stub-frame.html` }),
    closeFrame: async () => undefined, setFrameVisible: async () => undefined, revoke: async () => undefined,
    seal: async () => ({ nonce_b64: '', ciphertext_b64: '', signature_b64: '' }), open: async () => { throw new Error('no'); },
    cacheUsage: async () => ({ used_bytes: 0, budget_bytes: 0 }), setCacheBudget: async () => undefined, clearCache: async () => undefined,
    onFrameStopped: () => () => undefined,
} as unknown as MiniappsPlatformHost;
setMiniappsHostForTests(host);

const noop = () => {};
const NONE: never[] = [];
const EMPTY = {};
const SET = new Set<string>();

/** The app's sizing rules (Dashboard.tsx): left list 18% (min 200), right panel 20% (min 240, max max(500, 35%)). */
const W = window.innerWidth;
const RAIL = 68;
const LEFT = Math.max(200, Math.min(Math.max(500, Math.round(W * 0.35)), 0.18 * W));
const maxPx = Math.max(500, Math.round(W * 0.35));
const RIGHT = Math.max(240, Math.min(maxPx, 0.2 * W));

function Frame() {
    const s = useMiniapps();
    const [activeId, setActiveId] = React.useState('general');
    const active = channels.find(c => c.channel_id === activeId)!;
    const stage = s.stage && s.stage.serverId === 's1' ? s.stage : null;
    const at = stage ? stagePlacement({ shape: stage.shape ?? 'text', companion: s.companion, callNeedsPanel: false }) : null;
    const pane4 = at?.pane4 ?? 'members';
    const pane4W = pane4 === 'chat' ? Math.min(maxPx, Math.max(RIGHT, COMPANION_MIN_PX)) : pane4 === 'app' ? Math.min(maxPx, Math.max(RIGHT, 300)) : RIGHT;
    React.useEffect(() => {
        (window as any).__ready = true;
        (window as any).__state = () => { const x = miniappsStore.get(); return { stage: x.stage?.installId ?? null, shape: x.stage?.shape ?? null, companion: x.companion, active: activeIdRef.current }; };
    }, []);
    const activeIdRef = React.useRef(activeId); activeIdRef.current = activeId;

    const panelProps: ServerContextPanelProps = {
        server: SERVER, channel: active, token: 'harness', userId: ME, myPermissions: ALL_PERMISSIONS,
        allChannels: channels, categories, dividers: NONE, voiceParticipants: EMPTY, friendStatuses: statuses, presenceAuthoritative: true,
        myStatus: 'online', myCurrentGame: null, globalFriends: null, conversations: NONE, sentFriendRequests: SET, setSentFriendRequests: noop,
        huddleCalls: EMPTY, activeHuddleCallId: null, myCallEncryptionState: null, searchableMessages: NONE, channelPermissionsMap: EMPTY,
        onOpenProfile: noop, onStartChat: noop, onOpenDMWithUser: async () => {}, onStartCall: noop, onBlock: noop,
    } as unknown as ServerContextPanelProps;

    const chat = (
        <div className="hx-chat" data-testid={`chat-${active.channel_id}`}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 12px', borderBottom: '1px solid var(--cl-border)' }}>
                <Hash className="w-5 h-5" style={{ color: 'var(--cl-lume-text)', flex: 'none' }} />
                <span style={{ flex: 1, minWidth: 0, color: 'var(--cl-text)', fontWeight: 700, fontSize: 15, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{active.name}</span>
            </div>
            <div style={{ flex: 1, minHeight: 0, padding: '16px 18px', color: 'var(--cl-muted)', fontSize: 14, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 10, overflow: 'hidden' }}>
                <div><b style={{ color: 'var(--cl-text)' }}>Elena</b> &nbsp;checkers after this? loser picks the movie</div>
                <div><b style={{ color: 'var(--cl-text)' }}>Kenji</b> &nbsp;calendar says raid night is Friday 8 PM, who's in</div>
                <div><b style={{ color: 'var(--cl-text)' }}>Mira</b> &nbsp;someone add the airhorn to the soundboard pls</div>
            </div>
            <div style={{ margin: '0 14px 14px', padding: '10px 14px', borderRadius: 12, background: 'var(--cl-raise)', color: 'var(--cl-faint)', fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>Message #{active.name}</div>
        </div>
    );

    return (
        <ToastProvider>
            <div data-layout="drift" style={{ height: '100vh' }}>
                <div id="app" style={{ display: 'flex', height: '100vh', padding: '8px 8px 8px 0', boxSizing: 'border-box', gap: 10 }}>
                    <div id="rail" style={{ width: RAIL - 10, flexShrink: 0 }} />
                    <aside id="list" className="app-pane2" style={{ width: LEFT, flexShrink: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                        <div className="app-pane2-sheet" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--cl-deep)', overflow: 'hidden' }}>
                            <ServerChannelList
                                server={SERVER} channels={channels} categories={categories} loading={false}
                                activeChannelId={activeId} onSelectChannel={(c) => setActiveId(c.channel_id)} token="harness" userId={ME} myPermissions={ALL_PERMISSIONS}
                                unreadCounts={{ memes: 3 }} serverNotifMode="all" onMarkChannelRead={noop}
                            />
                        </div>
                    </aside>
                    <div id="chat" className="app-pane3" style={{ flex: 1, minWidth: 280, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                        <main className="app-pane3-sheet" style={{ flex: 1, minHeight: 0, background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' }}>
                            {broken && <div style={{ display: 'flex' }}><button id="broken" style={{ position: 'relative', left: 4000, width: 140, flexShrink: 0 }}>pushed out</button></div>}
                            <MiniappChannelView channel={active} serverId="s1" token="harness" chat={chat} />
                        </main>
                    </div>
                    {pane4 !== 'none' && (
                        <aside id="panel" className="app-pane4" data-pane4={pane4} style={{ width: pane4W, flexShrink: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                            <div className="relative w-full h-full flex flex-col" style={{ overflow: 'hidden', background: 'var(--cl-deep)' }}>
                                <MiniappRightPanel token="harness" activeServerId="s1" pane4={at?.pane4 ?? null} />
                                <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }} className="custom-scrollbar">
                                    <ServerContextPanel {...panelProps} section="members" />
                                </div>
                                <MiniappPanelChat token="harness" activeServerId="s1" pane4={at?.pane4 ?? null} call={false} />
                            </div>
                        </aside>
                    )}
                </div>
                <MiniappFrameLayer token="harness" />
            </div>
        </ToastProvider>
    );
}

const st = document.createElement('style');
st.textContent = `html,body,#root{height:100%;margin:0} .hx-chat{flex:1;display:flex;flex-direction:column;min-height:0;min-width:0}`;
document.head.appendChild(st);

(async () => {
    try { await secureLocalStore.hydrate(); } catch { /* a cold store is fine for a harness */ }
    secureLocalStore.setItem('cipherline_user_id', ME);
    try { await secureLocalStore.whenAccountReady(); } catch { /* */ }
    setMiniappsIdentity({ userId: ME, deviceId: '44444444-4444-4444-8444-444444444444' });
    miniappsStore.setAccount(ME);
    const app = q.get('app') as AppKey | null;
    if (app && IDS[app]) miniappsStore.openStage({ installId: IDS[app], serverId: 's1', channelId: `app-${app}`, appId: APP_IDS[app] });
    createRoot(document.getElementById('root')!).render(<Frame />);
})();
