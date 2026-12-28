/* eslint-disable -- harness, not shipped */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
import { Pin, Hash } from 'lucide-react';
import { PanelToggleButton, ChatHeaderSearch } from '../src/components/server/ChatHeaderPanelControls';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/layout-drift.css';
import { ServerChannelList } from '../src/components/server/ServerChannelList';
import { ServerContextPanel, type ServerContextPanelProps } from '../src/components/server/ServerContextPanel';
import { ServerCallsSection } from '../src/components/server/ServerCallsSection';
import { ServerHappeningNow } from '../src/components/server/ServerHappeningNow';
import { ServerMemberStrip } from '../src/components/server/ServerMemberStrip';
import { ClButton } from '../src/components/ClButton';
import { ToastProvider } from '../src/contexts/ToastContext';
import secureLocalStore from '../src/utils/secureLocalStore';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import {
    resolvePanelDrag, parseRightPanelMode, RIGHT_PANEL_STRIP_PX, type RightPanelMode,
} from '../src/utils/rightPanelMode';
import { callPlacement } from '../src/utils/callPlacement';
import { ALL_PERMISSIONS, DEFAULT_EVERYONE_PERMISSIONS } from '@cipherline/shared';
import type { CategoryInfo, ChannelInfo, HuddleCallInfo, ServerInfo } from '../src/hooks/useServers';

/**
 * Collapsible right panel (owner 2026-12-12) in the app's window layout: the
 * REAL ServerChannelList with the REAL "Happening now" (ServerHappeningNow) on
 * top and the REAL Calls block (ServerCallsSection = ServerContextPanel
 * section="calls") closing it; the REAL right panel (ServerContextPanel
 * section="members" with Hide) / strip (ServerMemberStrip) / nothing; the
 * divider drag runs the same utils/rightPanelMode.resolvePanelDrag the
 * Dashboard runs. The chat column is a stand-in (ChatPane needs the whole
 * app); its header buttons are the same ClButton JSX ChatPane renders.
 * All API traffic is an in-page axios stub: nothing leaves the page.
 *
 *   ?mode=full|strip|hidden   ?theme=dark|light   ?quiet=1 (no calls anywhere)
 *   ?broken=1                 positive control: a control pushed out of the chat column
 * Driven by harness/collapsible-panel-shots.mjs.
 */
const q = new URLSearchParams(location.search);
applyTheme(THEMES[(q.get('theme') === 'light' ? 'light' : 'dark')]);
document.body.style.background = 'var(--cl-abyss)';
const quiet = q.get('quiet') === '1';
const ME = 'me';

const SERVERS = [
    { server_id: 's1', name: 'Night Owls', description: null, owner_user_id: ME, created_at: '' },
    { server_id: 's2', name: 'Game Night', description: null, owner_user_id: 'x', created_at: '' },
] as unknown as ServerInfo[];
const cat = (id: string, name: string, position: number, kind = 'text'): CategoryInfo =>
    ({ category_id: id, server_id: 's1', name, position, kind, icon_name: null, parent_category_id: null, icon_emoji: null }) as CategoryInfo;
const ch = (id: string, name: string, parent: string | null, position: number, kind = 'text', extra: Partial<ChannelInfo> = {}, server = 's1'): ChannelInfo => ({
    channel_id: id, server_id: server, kind, name, topic: null, icon_emoji: null, icon_name: null,
    position, parent_category_id: parent, active_call_session_id: null, member_limit: null, max_calls: null,
    my_permissions: ALL_PERMISSIONS.toString(), can_start_call: true, ...extra,
}) as ChannelInfo;
const categories = [cat('welcome', 'Welcome', 1000), cat('community', 'Community', 2000), cat('hang', 'Hangouts', 3000, 'huddle')];
const channels = [
    ch('rules', 'rules', 'welcome', 1000), ch('announcements', 'announcements', 'welcome', 2000), ch('intros', 'introductions', 'welcome', 3000),
    ch('general', 'general', 'community', 1000), ch('memes', 'memes', 'community', 2000), ch('pets', 'pets', 'community', 3000),
    ch('music', 'music', 'community', 4000), ch('art', 'art-share', 'community', 5000),
    ch('hangout', 'Hangout', 'hang', 1000, 'huddle'), ch('gaming', 'Gaming', 'hang', 2000, 'huddle', { member_limit: 5 }),
    ch('lounge', 'Lounge', null, 9000, 'voice'),
];
const otherServer = [ch('raid', 'Raids', null, 1000, 'huddle', {}, 's2')];
const allChannels = [...channels, ...otherServer];

const NAMES = ['Dawson', 'Elena', 'Kenji', 'Mira', 'Priya', 'Tomas', 'Hana', 'Jun', 'Rio', 'Okoye', 'Ada', 'Sam', 'Wren', 'Noor', 'Theo',
    'Bartholomew-Alexander Longname-Smythe', 'Avery', 'Blake', 'Casey', 'Devon', 'Emery', 'Finley', 'Gale', 'Harper', 'Indy', 'Jordan', 'Kai', 'Lane'];
const members = NAMES.map((name, i) => ({
    user_id: i === 0 ? ME : `u${i}`, username: name, discriminator: 1000 + i, nickname: null, avatar_url: null,
    status: i < 16 ? (i % 7 === 3 ? 'idle' : 'online') : 'offline', joined_at: '2026-01-01T00:00:00Z', muted_until: null,
    // Admins: Kenji + offline Harper; Moderators: Dawson, Elena + offline Devon (offline
    // members stay in their role section in the strip, dimmed).
    role_ids: i === 2 || i === 23 ? ['admins', 'mods'] : i < 2 || i === 19 ? ['mods'] : [],
}));
const roles = [
    { role_id: 'ev', name: '@everyone', position: 0, is_everyone: true, hoisted: false, color: -1, permissions: DEFAULT_EVERYONE_PERMISSIONS.toString() },
    { role_id: 'mods', name: 'Moderators', position: 5, is_everyone: false, hoisted: true, color: 0x25e0c8, permissions: '0' },
    { role_id: 'admins', name: 'Admins', position: 9, is_everyone: false, hoisted: true, color: 0xf0a020, permissions: '0' },
];
const SEARCHABLE = [
    { id: 'm1', sender_user_id: 'u1', sender_display_name: 'Elena', text: 'Late night chat is open in Hangout if anyone wants to join', created_at: '' },
    { id: 'm2', sender_user_id: 'u4', sender_display_name: 'Priya', text: "We're starting the movie in 5, Movie night call", created_at: '' },
    { id: 'm3', sender_user_id: 'u7', sender_display_name: 'Jun', text: 'Ranked is full right now, next round in ~20 min', created_at: '' },
];
const statuses = Object.fromEntries(members.map(m => [m.user_id, { status: m.status, custom_status_text: null, custom_status_emoji: null, current_game: m.user_id === 'u7' ? 'Valorant' : null }]));
axios.defaults.adapter = async (config) => {
    const url = String(config.url ?? '');
    let data: unknown = [];
    if (/\/servers\/s1\/members$/.test(url)) data = members;
    else if (/\/servers\/s1\/roles$/.test(url)) data = roles;
    else if (/\/me\/permissions$/.test(url)) data = { permissions: ALL_PERMISSIONS.toString() };
    return { data, status: 200, statusText: 'OK', headers: {}, config } as any;
};

const call = (id: string, huddle: string, name: string, who: string[], minsAgo: number): HuddleCallInfo => ({
    call_id: id, huddle_id: huddle, name, spawner_user_id: who[0], spawned_at: new Date(Date.now() - minsAgo * 60_000).toISOString(), participants: who,
});
const huddleCalls: Record<string, HuddleCallInfo[]> = quiet ? {} : {
    hangout: [call('c-late', 'hangout', 'Late night chat', [ME, 'u1', 'u2', 'u3'], 72), call('c-movie', 'hangout', 'Movie night 🎬', ['u4', 'u5', 'u6'], 38)],
    gaming: [call('c-ranked', 'gaming', 'Ranked grind', ['u7', 'u8', 'u9', 'u10', 'u11'], 8)],
    raid: [call('c-raid', 'raid', 'Raid night', ['u12', 'u13'], 20)],
};
const voiceParticipants: Record<string, string[]> = quiet ? {} : { lounge: ['u14'] };
const session = { voiceChannelId: null, huddleCallId: quiet ? null : 'c-late' };

const noop = () => {};
const NONE: never[] = [];
const EMPTY = {};
const SET = new Set<string>();
const FRIENDS = new Set(['u1', 'u4']);

/** The app's sizing rules (Dashboard.tsx): left list 18% (min 200), right panel 20% (min 240, max max(500, 35%)). */
const W = window.innerWidth;
const RAIL = 68;
const LEFT = Math.max(200, Math.min(Math.max(500, Math.round(W * 0.35)), 0.18 * W));
const MIN = 240;
const maxPx = () => Math.max(500, Math.round(W * 0.35));

function Frame() {
    const [mode, setMode] = React.useState<RightPanelMode>(parseRightPanelMode(q.get('mode')));
    const [width, setWidth] = React.useState(Math.max(MIN, Math.min(maxPx(), 0.2 * W)));
    const [liveStatuses, setLiveStatuses] = React.useState(statuses);
    (window as any).__setStatus = (uid: string, status: string) => setLiveStatuses(p => ({ ...p, [uid]: { ...p[uid], status } }));
    const modeRef = React.useRef(mode); modeRef.current = mode;
    const widthRef = React.useRef(width); widthRef.current = width;
    React.useEffect(() => { (window as any).__ready = true; (window as any).__mode = () => modeRef.current; (window as any).__width = () => widthRef.current; }, []);

    /** The Dashboard's onDividerMouseDown('right'), right branch. */
    const onDividerDown = (e: React.MouseEvent) => {
        e.preventDefault();
        const x0 = e.clientX, w0 = widthRef.current;
        const startMode: 'full' | 'strip' = modeRef.current === 'strip' ? 'strip' : 'full';
        let cur: 'full' | 'strip' = startMode;
        const move = (ev: MouseEvent) => {
            const hardMax = Math.max(MIN, W - RAIL - LEFT - 16 - 280);
            const r = resolvePanelDrag({ startMode, startWidth: w0, delta: ev.clientX - x0, minPx: MIN, maxPx: Math.min(maxPx(), hardMax), canSnap: true });
            if (r.mode !== cur) { cur = r.mode; setMode(r.mode); }
            setWidth(r.width);
        };
        const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.style.cursor = ''; };
        document.body.style.cursor = 'col-resize';
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
    };

    const server = SERVERS[0];
    const general = channels.find(c => c.channel_id === 'general')!;
    const panelProps: ServerContextPanelProps = {
        server, channel: general, token: 'harness', userId: ME, myPermissions: ALL_PERMISSIONS,
        allChannels: channels, categories, dividers: NONE, voiceParticipants, friendStatuses: statuses, presenceAuthoritative: true,
        myStatus: 'online', myCurrentGame: null, globalFriends: null, conversations: NONE, sentFriendRequests: SET, setSentFriendRequests: noop,
        huddleCalls, activeHuddleCallId: session.huddleCallId, myCallEncryptionState: quiet ? null : 'connected',
        searchableMessages: NONE, channelPermissionsMap: EMPTY,
        onOpenProfile: noop, onStartChat: noop, onOpenDMWithUser: async () => {}, onStartCall: noop, onBlock: noop,
    };
    // Dashboard's rule: the expanded panel draws this server's calls, a collapsed one leaves them in the list.
    const at = callPlacement({ panel: mode, hasActiveChannel: true, panelTaken: false, activeTab: 'servers' }), callsInPanel = at.calls === 'panel';
    return (
        <ToastProvider>
            <div id="app" style={{ display: 'flex', height: '100vh', padding: '8px 8px 8px 0', boxSizing: 'border-box', gap: 8 }}>
                <div id="rail" style={{ width: RAIL - 8, flexShrink: 0 }} />
                <aside id="list" style={{ width: LEFT, flexShrink: 0, background: 'var(--cl-deep)', borderRadius: 16, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                    <ServerChannelList
                        server={server} channels={channels} categories={categories} loading={false}
                        activeChannelId="general" onSelectChannel={noop} token="harness" userId={ME} myPermissions={ALL_PERMISSIONS}
                        unreadCounts={{ announcements: 2, memes: 14 }} mentionCounts={{ music: 1 }} serverNotifMode="all" onMarkChannelRead={noop}
                        topSlot={at.happeningNow &&
                            <ServerHappeningNow
                                voiceParticipants={voiceParticipants} huddleCalls={huddleCalls} channels={allChannels} servers={SERVERS}
                                localCallSession={session} friendIds={FRIENDS} token="harness"
                                onJoinVoice={noop} onJoinHuddleCall={noop} onOpenCall={noop}
                                serverId={server.server_id}
                            />
                        }
                        bottomSlot={callsInPanel ? null : <ServerCallsSection {...panelProps} />}
                    />
                </aside>
                <main id="chat" style={{ flex: 1, minWidth: 0, background: 'var(--cl-deep)', borderRadius: 16, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    {/* The server-channel header buttons, the same JSX ChatPane renders. */}
                    <div id="hdr" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 12px', borderBottom: '1px solid var(--cl-border)' }}>
                        <Hash className="w-5 h-5" style={{ color: 'var(--cl-lume-text)' }} />
                        <span style={{ flex: 1, minWidth: 0, color: 'var(--cl-text)', fontWeight: 700, fontSize: 15, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>general</span>
                        {q.get('broken') && <button id="broken" style={{ position: 'relative', left: 4000, width: 140, flexShrink: 0 }}>pushed out</button>}
                        <div className="cl-hdr-actions flex items-center gap-0.5 relative">
                            <ClButton icon onClick={noop} tooltip="Pinned messages" variant="ghost" active={false}>
                                <Pin className="w-5 h-5" />
                            </ClButton>
                            {mode !== 'full' && <ChatHeaderSearch channelId="general" getMessages={() => SEARCHABLE} onJumpToMessage={(id) => { (window as any).__jumped = id; }} />}
                            <PanelToggleButton open={mode === 'full'} onToggle={() => setMode(mode === 'full' ? 'hidden' : 'full')} />
                        </div>
                    </div>
                    <div style={{ flex: 1, padding: '16px 18px', color: 'var(--cl-muted)', fontSize: 14, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 10 }}>
                        <div><b style={{ color: 'var(--cl-text)' }}>Elena</b> &nbsp;Late night chat is open in Hangout if anyone wants to join 🌙</div>
                        <div><b style={{ color: 'var(--cl-text)' }}>Priya</b> &nbsp;We're starting the movie in 5, Movie night call</div>
                        <div><b style={{ color: 'var(--cl-text)' }}>Jun</b> &nbsp;Ranked is full right now, next round in ~20 min</div>
                    </div>
                </main>
                {mode !== 'hidden' && (<>
                    <div id="divider" onMouseDown={onDividerDown} style={{ width: 4, marginLeft: -6, marginRight: -6, flexShrink: 0, cursor: 'col-resize', zIndex: 20 }} />
                    <aside id="panel" data-panel-mode={mode} style={{
                        width: mode === 'strip' ? RIGHT_PANEL_STRIP_PX : width, flexShrink: 0, background: 'var(--cl-deep)', borderRadius: 16,
                        overflow: 'hidden', display: 'flex', flexDirection: 'column',
                    }}>
                        {mode === 'strip' ? (
                            <ServerMemberStrip serverId="s1" channel={general} token="harness" userId={ME} myStatus="online" friendStatuses={liveStatuses}
                                presenceAuthoritative onOpenProfile={noop} />
                        ) : (
                            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }} className="custom-scrollbar">
                                <ServerContextPanel {...panelProps} section={callsInPanel ? 'all' : 'members'} />
                            </div>
                        )}
                    </aside>
                </>)}
            </div>
        </ToastProvider>
    );
}

(async () => {
    try { await secureLocalStore.hydrate(); } catch { /* a cold store is fine for a harness */ }
    secureLocalStore.setItem('cipherline_user_id', ME);
    try { await secureLocalStore.whenAccountReady(); } catch { /* */ }
    createRoot(document.getElementById('root')!).render(<Frame />);
})();
