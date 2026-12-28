/* eslint-disable -- harness, not shipped */
/**
 * An open app, a call and a chat together (owner 2026-12-26), in Dashboard's own window layout. REAL: the channel list,
 * the app stage, the chat window and its divider (MiniappRightPanel), ChatPane, ServerContextPanel, SidebarConference with
 * its video tiles and controls, the placement rules (miniapps/stage, utils/callPlacement). Stood in for: the network, the
 * SFU (people drawn on a canvas, app-call-chat-call.ts) and the app's page (a picture of the real app).
 *
 *   ?app=board|cal|none   ?chat=app|general|none   ?people=4&cams=2   ?share=0.3 (height of the chat window)
 *   ?theme=dark|light|hc        ?long=1 long names       ?broken=1 positive control for the overflow check
 * Driven by harness/app-call-chat-shots.mjs.
 */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
import { MessageSquare, MessagesSquare, Plus, Users, Settings as SettingsIcon } from 'lucide-react';
import '../src/utils/clPhysics';
import '../src/styles/brand-fonts.css';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/layout-drift.css';
import '../src/styles/theme-light.css';
import '../src/styles/formatting.css';
import { ToastProvider } from '../src/contexts/ToastContext';
import { UpdateProvider } from '../src/contexts/UpdateContext';
import { NotificationProvider } from '../src/contexts/NotificationContext';
import { CallProvider } from '../src/contexts/CallContext';
import { RailTrack } from '../src/components/rail/RailTrack';
import { RailTile } from '../src/components/rail/RailTile';
import { TitleBarWordmark } from '../src/components/TitleBarWordmark';
import { ServerChannelList } from '../src/components/server/ServerChannelList';
import { ServerHappeningNow } from '../src/components/server/ServerHappeningNow';
import { ServerCallsSection } from '../src/components/server/ServerCallsSection';
import { ServerContextPanel, type ServerContextPanelProps } from '../src/components/server/ServerContextPanel';
import ChatPane from '../src/components/ChatPane';
import { SidebarConference } from '../src/components/SidebarConference';
import { CallDock } from '../src/components/call/CallDock';
import { useRetentionPolicy } from '../src/hooks/useRetentionPolicy';
import { useVoiceSettings } from '../src/hooks/useVoiceSettings';
import secureLocalStore from '../src/utils/secureLocalStore';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { setMiniappsHostForTests, type MiniappsPlatformHost } from '../src/miniapps/host';
import { miniappsStore, useMiniapps } from '../src/miniapps/store';
import { publishAppChats } from '../src/miniapps/appChat';
import { stagePlacement, COMPANION_MIN_PX } from '../src/miniapps/stage';
import { PANEL_CHAT_KEY } from '../src/miniapps/panelChat';
import { callPlacement } from '../src/utils/callPlacement';
import { MiniappFrameLayer } from '../src/miniapps/FrameLayer';
import { MiniappChannelView } from '../src/miniapps/ui/MiniappChannelView';
import { MiniappPanelChat, MiniappRightPanel } from '../src/miniapps/ui/MiniappRightPanel';
import { CallEncryptionIndicator } from '../src/components/server/CallEncryptionIndicator';
import { FloatingHuddleCard } from '../src/components/call/FloatingHuddleCard';
import { EncryptedAvatar } from '../src/components/EncryptedAvatar';
import { Phone, PhoneIncoming, PhoneOff } from 'lucide-react';
import { setMiniappsIdentity } from '../src/miniapps/runtime/records';
import { ALL_PERMISSIONS, DEFAULT_EVERYONE_PERMISSIONS } from '@cipherline/shared';
import { startCall } from './app-call-chat-call';
import type { CategoryInfo, ChannelInfo, HuddleCallInfo, ServerInfo } from '../src/hooks/useServers';

const q = new URLSearchParams(location.search);
const themeId = q.get('theme') ?? 'dark';
applyTheme((THEMES as any)[themeId] ?? THEMES.dark);
document.body.style.background = 'var(--cl-abyss)';
const ME = 'me';
const LONG = q.get('long') === '1';
const noop = () => {};
const NONE: never[] = [], EMPTY = {}, SET = new Set<string>();
const NOW = Date.now(), t = (m: number) => new Date(NOW - m * 60_000).toISOString();

const PEOPLE: Array<[string, string, string?, string?]> = [
    [ME, 'Dawson', 'mods'], ['elena', 'Elena', 'mods'], ['kenji', LONG ? 'kenji_from_the_very_long_username_club' : 'Kenji'], ['mira', 'Mira'], ['priya', 'Priya'], ['tomas', 'Tomas'], ['hana', 'Hana'],
    ['jun', 'Jun'], ['rio', 'Rio'], ['okoye', 'Okoye'], ['ada', 'Ada'], ['sam', 'Sam', undefined, 'offline'], ['wren', 'Wren', undefined, 'offline'], ['theo', 'Theo', undefined, 'offline'],
    // Enough for a crowded call.
    ...['Nia', 'Luca', 'Ines', 'Omar', 'Yuki', 'Pablo', 'Zara', 'Felix', 'Noor', 'Bram'].map((n): [string, string] => [n.toLowerCase(), n]),
];
const NAMES = Object.fromEntries(PEOPLE.map(([id, n]) => [id, n]));
const count = Number(q.get('people') ?? 4), camCount = Number(q.get('cams') ?? 0);
const inCall = count ? PEOPLE.slice(0, count).map(([id]) => id) : [];
// Your own camera comes second: with one camera on it is somebody else's.
const first = ['elena', ME, 'kenji', 'mira', 'priya', 'tomas'];
const cams = [...first, ...inCall.filter(id => !first.includes(id))].filter(id => inCall.includes(id)).slice(0, camCount);
if (inCall.length) startCall(inCall, NAMES, cams, ['mira'], ['elena'], q.get('screens')?.split(',') ?? []);

const SERVER = { server_id: 's1', name: 'Night Owls', description: null, owner_user_id: ME, created_at: '' } as unknown as ServerInfo;
const cat = (id: string, name: string, position: number, kind = 'text'): CategoryInfo =>
    ({ category_id: id, server_id: 's1', name, position, kind, icon_name: null, parent_category_id: null, icon_emoji: null }) as CategoryInfo;
const ch = (id: string, name: string, parent: string | null, position: number, kind = 'text', extra: Record<string, unknown> = {}): ChannelInfo => ({
    channel_id: id, server_id: 's1', kind, name, topic: null, icon_emoji: null, icon_name: null, position, parent_category_id: parent, active_call_session_id: null,
    member_limit: null, max_calls: null, my_permissions: ALL_PERMISSIONS.toString(), can_start_call: true, ...extra }) as ChannelInfo;
const APPS = {
    board: { id: 'a0000000-0000-4000-8000-00000000000b', app: 'cl.boardnight', name: 'Table Flip', shape: 'text', chat: true },
    cal: { id: 'a0000000-0000-4000-8000-00000000000c', app: 'cl.calendar', name: 'Event Calendar', shape: 'full', chat: false },
} as const;
type AppKey = keyof typeof APPS;
const CHAT = { pictures: true, files: true, gifs: true, stickers: true, voice: true, polls: true, reactions: true, link_previews: true };
const appCh = (k: AppKey, pos: number) => ch(`app-${k}`, APPS[k].name, 'apps', pos, 'app', { miniapp_install_id: APPS[k].id, miniapp_app_id: APPS[k].app, miniapp_platforms: ['desktop'], ...(APPS[k].chat && { miniapp_chat: CHAT }) });
const categories = [cat('welcome', 'Welcome', 1000), cat('community', 'Community', 2000), cat('apps', 'Apps', 3000), cat('calls', 'Hangouts', 4000, 'huddle')];
const channels = [
    ch('rules', 'rules', 'welcome', 1000), ch('announcements', 'announcements', 'welcome', 2000),
    ch('general', 'general', 'community', 1000), ch('memes', 'memes', 'community', 2000), ch('pets', 'pets', 'community', 3000), ch('music', 'music', 'community', 4000),
    appCh('board', 1000), appCh('cal', 2000),
    ch('lounge', 'The Lounge', 'calls', 1000, 'huddle'), ch('hangout', LONG ? 'Saturday night tabletop and everything after' : 'Game Night', 'calls', 2000, 'huddle'), ch('study', 'Quiet Study', 'calls', 3000, 'huddle'),
];
const huddles: Record<string, HuddleCallInfo[]> = {
    ...(inCall.length && { hangout: [{ call_id: 'k1', huddle_id: 'hangout', name: LONG ? 'Loser picks the movie for the next three weeks' : 'Table Flip rematch', spawner_user_id: 'elena', spawned_at: t(24), participants: inCall } as unknown as HuddleCallInfo] }),
    lounge: [{ call_id: 'k2', huddle_id: 'lounge', name: "Hana's Call", spawner_user_id: 'hana', spawned_at: t(7), participants: ['hana', 'jun'].filter(id => !inCall.includes(id)) } as unknown as HuddleCallInfo],
};
const members = PEOPLE.map(([id, name, role, status], i) => ({ user_id: id, username: name, discriminator: 1000 + i, nickname: null, avatar_url: null, status: status ?? (i % 5 === 4 ? 'idle' : 'online'), joined_at: '2026-01-01T00:00:00Z', muted_until: null, role_ids: role ? [role] : [] }));
const roles = [
    { role_id: 'ev', name: '@everyone', position: 0, is_everyone: true, hoisted: false, color: -1, permissions: DEFAULT_EVERYONE_PERMISSIONS.toString() },
    { role_id: 'mods', name: 'Moderators', position: 5, is_everyone: false, hoisted: true, color: 0x25e0c8, permissions: '0' },
];
const statuses = Object.fromEntries(members.map(m => [m.user_id, { status: m.status, custom_status_text: null, custom_status_emoji: null, current_game: null }]));

let n = 0;
const msg = (ch: string, uid: string, m: number, text: string, extra: object = {}) => ({ id: `m${++n}`, conversation_id: `c-${ch}`, channel_id: ch, sender_user_id: uid, sender_device_id: `d-${uid}`, sender_username: NAMES[uid], timestamp: t(m), content: { type: 'text', text }, ...extra });
const MESSAGES: Record<string, unknown[]> = {
    'app-board': [
        msg('app-board', 'elena', 31, 'Ludo first, then chess for whoever is still awake'),
        msg('app-board', 'kenji', 30, 'I call green'),
        msg('app-board', ME, 29, 'Loser picks the movie, same as last week'),
        msg('app-board', 'mira', 22, 'You only say that because you never lose', { reactions: [{ emoji: '😂', count: 3, user_ids: ['elena', 'kenji', ME] }] }),
        msg('app-board', 'elena', 12, 'Kenji that was my piece'),
        msg('app-board', 'kenji', 11, 'It was in the way'),
        msg('app-board', 'mira', 4, 'Rolling a six now, watch'),
        msg('app-board', ME, 2, 'Nobody move, I am getting tea'),
    ],
    general: [
        msg('general', 'priya', 190, 'Movie night is still on for Friday, right?'),
        msg('general', 'hana', 186, 'Yes, eight o\'clock. I am bringing the good popcorn'),
        msg('general', 'jun', 95, 'Does anyone have a spare controller for Saturday?'),
        msg('general', 'okoye', 93, 'I have two, come and pick one up', { reactions: [{ emoji: '🙌', count: 2, user_ids: ['jun', 'priya'] }] }),
        msg('general', 'jun', 92, 'You are the best'),
        msg('general', 'priya', 41, 'The pictures from the hike are in the album now'),
        msg('general', 'tomas', 14, 'We are in Game Night if anyone wants to join, there is a free seat'),
        msg('general', 'hana', 6, 'Give me ten minutes'),
    ],
};

axios.defaults.adapter = async (config) => {
    const p = new URL(String(config.url ?? ''), 'http://x').pathname;
    const app = (id: string) => (Object.keys(APPS) as AppKey[]).find(k => APPS[k].id === id) ?? 'board';
    const manifest = (k: AppKey) => ({ manifest_version: 1, id: APPS[k].app, name: APPS[k].name, version: '1.0.0', description: '', icon: 'icon.png', age_rating: '0+', kind: 'on_device', bridge: 1, entry: 'index.html', platforms: ['desktop'], sessions: { shared: true }, layouts: ['center'], shape: APPS[k].shape, capabilities: ['members.names', 'ui.fullscreen'], actions: [], ...(APPS[k].chat && { chat: true }) });
    let data: unknown = [];
    let m: RegExpMatchArray | null;
    if (/\/servers\/s1\/members$/.test(p)) data = members;
    else if (/\/servers\/s1\/roles$/.test(p)) data = roles;
    else if (/\/me\/permissions$/.test(p)) data = { permissions: ALL_PERMISSIONS.toString() };
    else if (p.endsWith('/miniapps/me')) data = { enabled: true };
    else if ((m = p.match(/\/miniapps\/releases\/rel-(\w+)/))) data = { release_id: `rel-${m[1]}`, app_id: APPS[m[1] as AppKey].app, version: '1.0.0', bundle_hash: 'f'.repeat(32), manifest: manifest(m[1] as AppKey) };
    else if ((m = p.match(/\/miniapps\/installs\/([^/]+)\/me$/))) { const k = app(m[1]); data = { install_id: m[1], app_id: APPS[k].app, release_id: `rel-${k}`, pending_release_id: null, channel_id: `app-${k}`, capabilities: manifest(k).capabilities, settings: {}, actions: [], can_manage: true, app_user_id: 'meappuseridaaaaaaaaaaaaaa' }; }
    else if ((m = p.match(/\/miniapps\/installs\/([^/]+)\/sessions$/))) data = { sessions: [{ session_id: m[1], install_id: m[1], mode: 'shared', created_by: ME, spectators: false, head_seq: 0, players: [] }] };
    else if (p.includes('/miniapps/installs/') && p.endsWith('/members')) data = { members: [{ user_id: ME, app_user_id: 'meappuseridaaaaaaaaaaaaaa' }] };
    else if (p.endsWith('/events')) data = { events: [], head_seq: 0 };
    else if (p.endsWith('/snapshot')) data = { head_seq: 0, snapshot: null };
    else if (p.includes('/miniapps/') || p.includes('/auth/me')) data = {};
    return { data, status: 200, statusText: 'OK', headers: {}, config } as any;
};
const appKey = (q.get('app') ?? 'board') as AppKey | 'none';
let frames = 0;
setMiniappsHostForTests({
    prepare: async () => ({ frame_id: `f${++frames}`, frame_src: `${location.origin}/harness/app-call-chat-frame.html?app=${appKey}` }),
    closeFrame: async () => undefined, setFrameVisible: async () => undefined, revoke: async () => undefined,
    seal: async () => ({ nonce_b64: '', ciphertext_b64: '', signature_b64: '' }), open: async () => { throw new Error('no'); },
    cacheUsage: async () => ({ used_bytes: 0, budget_bytes: 0 }), setCacheBudget: async () => undefined, clearCache: async () => undefined, onFrameStopped: () => () => undefined,
} as unknown as MiniappsPlatformHost);

// Dashboard's pane rules.
const W = window.innerWidth, maxPx = Math.max(500, Math.round(W * 0.35));
const LEFT = Number(q.get('lw')) || Math.max(200, Math.min(maxPx, 0.18 * W)), RIGHT = Number(q.get('rw')) || Math.max(240, Math.min(maxPx, 0.2 * W));

const Rail = () => (
    <nav className="shrink-0 app-rail" style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', borderRight: '1px solid var(--cl-border)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--cl-rail-gap, 16px)', minHeight: 0 }}>
        <RailTrack scroll activeIndex={2}>
            <RailTile icon={<MessageSquare size={19} />} title="Direct messages" badge={{ count: 2, tone: 'alert' }} />
            <RailTile icon={<MessagesSquare size={19} />} title="Group chats" />
            <RailTile label="NO" title="Night Owls" active />
            <RailTile label="PF" title="Pixel Forge" badge={{ count: 4, tone: 'quiet' }} />
            <RailTile label="BC" title="Book Club" />
            <RailTile icon={<Plus size={19} />} title="Add a server" accent />
        </RailTrack>
        <RailTrack activeIndex={-1}><RailTile icon={<Users size={19} />} title="Friends" /><RailTile icon={<SettingsIcon size={19} />} title="Settings" /></RailTrack>
        <span style={{ marginTop: 'auto' }} />
    </nav>
);

/** `call`: 'server' (this server's, the usual), 'away' (a call on another server), 'group' or 'dm'. `ring=1`: somebody calls. */
const KIND = q.get('call') ?? 'server';
const Call = () => {
    const voice = useVoiceSettings(ME);
    const shared = { token: 'harness', sessionId: 'k1', onLeave: noop, voice, instantEnter: true };
    return KIND === 'group' || KIND === 'dm'
        ? <SidebarConference {...shared} isGroup={KIND === 'group'} activeChatTitle={KIND === 'group' ? 'Weekend plans' : 'Elena'} activeChatUserId={KIND === 'dm' ? 'elena' : undefined} />
        : <SidebarConference {...shared} noRinging isHuddle callServerId="s1" channelPermissions={ALL_PERMISSIONS} />;
};
/** As in Dashboard: the call's card while another server is in view. */
const AwayCard = () => (
    <div className="shrink-0 px-2 pt-2 pb-1" data-call-roster="">
        <FloatingHuddleCard {...({ channelName: 'Raid voice', iconName: null, iconEmoji: null, maxCalls: null, callId: 'k1', callName: 'Raid prep', spawnedAt: t(24), participantIds: inCall, canRename: false,
            token: 'harness', userId: ME, myUsername: NAMES[ME], myAvatarUrl: null, friendNameMap: Object.fromEntries(PEOPLE.map(([id, n]) => [id, { username: n, avatar_url: null }])), expanded: true, onToggleExpanded: noop, encryptionState: 'connected' } as any)} />
    </div>
);
/** The ringing screen: Dashboard's markup, without its state. */
const Ringing = () => (
    <div data-over-panel="screen" className="cl-incall-screen absolute inset-0 z-50 flex flex-col items-center justify-center p-6 text-center" style={{ background: 'radial-gradient(120% 120% at 50% 15%, var(--cl-deep) 0%, var(--cl-abyss) 65%)' }}>
        <div className="cl-incall-face relative mb-8 shrink-0" style={{ width: 136, height: 136 }}>
            {[0, 1, 2, 3].map(i => <div key={i} className="cl-incall-ring" />)}
            <div className="cl-incall-avatar w-full h-full relative z-10" style={{ borderRadius: '50%', overflow: 'hidden' }}><EncryptedAvatar attachmentId={null} userId="priya" token="harness" className="w-full h-full" fallbackSize={48} /></div>
        </div>
        <h2 className="cl-incall-name m-0 mb-3 max-w-full truncate px-2" style={{ fontFamily: 'var(--cl-font-display)', fontWeight: 600, fontSize: 25, color: 'var(--cl-text)' }}>Priya</h2>
        <div className="cl-incall-meta mb-10"><span className="cl-incall-badge" style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--cl-lume-text)' }}><PhoneIncoming size={15} />Incoming call</span></div>
        <div className="flex items-start gap-12 shrink-0">
            {(['decline', 'answer'] as const).map(k => (
                <div key={k} className="flex flex-col items-center">
                    <button type="button" className={`cl-incall-btn cl-incall-btn--${k}`} aria-label={k}>{k === 'answer' ? <Phone size={24} /> : <PhoneOff size={24} />}</button>
                    <span className="cl-incall-btnlabel">{k === 'answer' ? 'Answer' : 'Decline'}</span>
                </div>
            ))}
        </div>
    </div>
);
const RING = q.get('ring') === '1';
/** `note=key`: the call waits for its key. `note=device`: the caller's device is not verified. */
const NOTE = q.get('note');

function Frame() {
    const s = useMiniapps();
    const retention = useRetentionPolicy(ME);
    const [activeId, setActiveId] = React.useState(q.get('chat') === 'app' ? `app-${appKey}` : 'general');
    const active = channels.find(c => c.channel_id === activeId)!;
    const beforeRef = React.useRef('general');
    const stage = s.stage && s.stage.serverId === 's1' ? s.stage : null;
    const callOn = inCall.length > 0 || NOTE === 'key';
    // As Dashboard: miniapps/stage and utils/callPlacement decide.
    const at = stage ? stagePlacement({ shape: stage.shape ?? 'text', companion: s.companion, callNeedsPanel: callOn || RING }) : null;
    const pane4 = at?.pane4 ?? 'members';
    const pane4W = pane4 === 'chat' ? Math.min(maxPx, Math.max(RIGHT, COMPANION_MIN_PX)) : pane4 === 'app' ? Math.min(maxPx, Math.max(RIGHT, 300)) : RIGHT;
    const calls = callPlacement({ panel: pane4 === 'none' ? 'hidden' : 'full', hasActiveChannel: true, panelTaken: pane4 === 'app', activeTab: 'servers' });
    const shown = stage && s.companion && activeId === stage.channelId ? activeId : null;
    React.useEffect(() => {
        publishAppChats({
            chats: { 'app-board': CHAT }, shown,
            open: (id) => { beforeRef.current = activeId.startsWith('app-') ? beforeRef.current : activeId; miniappsStore.showCompanion('s1'); setActiveId(id); },
            close: () => { miniappsStore.hideCompanion(); setActiveId(beforeRef.current); },
        });
    }, [shown, activeId]);
    React.useEffect(() => { (window as any).__ready = true; }, []);

    const panelProps = {
        server: SERVER, channel: active, token: 'harness', userId: ME, myPermissions: ALL_PERMISSIONS, allChannels: channels, categories, dividers: NONE, voiceParticipants: EMPTY,
        friendStatuses: statuses, presenceAuthoritative: true, myStatus: 'online', myCurrentGame: null, globalFriends: null, conversations: NONE, sentFriendRequests: SET, setSentFriendRequests: noop,
        huddleCalls: KIND === 'server' ? huddles : { lounge: huddles.lounge }, activeHuddleCallId: callOn && KIND === 'server' ? 'k1' : null, myCallEncryptionState: callOn && KIND === 'server' ? 'connected' : null, searchableMessages: NONE, channelPermissionsMap: EMPTY,
        onOpenProfile: noop, onStartChat: noop, onOpenDMWithUser: async () => {}, onStartCall: noop, onBlock: noop, onSpawnHuddleCall: noop, onJoinExistingHuddleCall: noop, onLeaveHuddleCall: noop,
    } as unknown as ServerContextPanelProps;
    const list = (
        <ServerChannelList server={SERVER} channels={channels} categories={categories} loading={false} activeChannelId={activeId} onSelectChannel={(c) => setActiveId(c.channel_id)}
            token="harness" userId={ME} myPermissions={ALL_PERMISSIONS} unreadCounts={{ memes: 3 }} serverNotifMode="all" onMarkChannelRead={noop}
            topSlot={calls.happeningNow && <ServerHappeningNow serverId="s1" voiceParticipants={EMPTY} huddleCalls={panelProps.huddleCalls!} channels={channels} servers={[SERVER]} localCallSession={null} friendIds={SET} token="harness" serverMemberAvatarMaps={EMPTY} voiceUserAvatarIds={EMPTY} onJoinVoice={noop} onJoinHuddleCall={noop} onOpenCall={noop} />}
            bottomSlot={calls.calls === 'list' && <ServerCallsSection {...panelProps} />} />
    );
    const chat = (
        <ChatPane {...({
            bundleReady: true, activeChat: { id: active.channel_id }, activeChannel: active, serverChannels: channels, serverCategories: categories, onNavigateToChannel: noop,
            messages: MESSAGES[active.channel_id] ?? NONE, messagesFetching: false, onMessageSent: noop, onChannelMessageSent: noop, onPatchSentMessage: noop, typingUsers: SET, sendTypingEvent: noop,
            readReceipts: EMPTY, sendReadReceipt: noop, showReadReceipts: true, activeCall: null, onCallChange: noop, retention, friendStatuses: EMPTY, serverSavedIds: NONE, pinnedMsgIds: NONE, onPinMessage: noop,
            onUnpinMessage: noop, onServerSaveMessage: noop, onServerUnsaveMessage: noop, pinnedSidebarExpanded: false, onTogglePinnedSidebar: noop, onOpenPinnedCallOverlay: noop, pinnedSearchQuery: '',
            onOpenProfile: noop, avatarUpdatedEvent: null, memberRoleColors: { me: '#25e0c8', elena: '#25e0c8' }, serverMemberNicknames: NAMES, convType: 'server', headerSearch: pane4 === 'chat',
            servers: [{ id: 's1', server_id: 's1', name: 'Night Owls', owner_id: ME, icon_url: null, message_styles: 'on' }], onInviteJoin: noop, onInviteCodeClick: noop, channelPermissions: ALL_PERMISSIONS,
            channelKeyMissing: false, channelKeyCoolingOff: false, historyStart: true, myUserId: ME, onReport: noop,
            rightPanelToggle: undefined, memberNames: NAMES,
        } as any)} />
    );
    const callRoot = React.useRef<HTMLDivElement>(null);
    return (
        <div data-layout="drift" className="w-screen h-screen flex flex-col bg-cl-abyss text-white overflow-hidden font-sans relative">
            <div className="drag-region h-[34px] w-full shrink-0 flex items-center px-3 bg-cl-abyss"><TitleBarWordmark /></div>
            <div className="flex flex-1 overflow-hidden app-mainrow">
                <Rail />
                <div data-banner-column="" className="app-contentcol" style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, height: '100%', overflow: 'hidden' }}>
                    <div className="app-contentrow" style={{ flex: 1, display: 'flex', minWidth: 0, overflow: 'hidden' }}>
                        <div className="app-callgroup" style={{ flex: 1, minWidth: 0, display: 'grid', gridTemplateColumns: 'auto auto minmax(0, 1fr)', gridTemplateRows: 'auto minmax(0, 1fr)', overflow: 'hidden' }}>
                            <div className="select-none app-pane2" style={{ width: LEFT, minWidth: 200, maxWidth: maxPx, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', gridColumn: 1, gridRow: '1 / 3' }}>
                                <aside id="list" className="app-pane2-sheet w-full h-full bg-cl-deep flex flex-col rounded-l-2xl border-l border-white/[0.04] shadow-xl relative" style={{ overflow: 'hidden' }}>
                                    {list}
                                </aside>
                            </div>
                            <div style={{ width: 1, flexShrink: 0, display: 'flex', gridColumn: 2, gridRow: '1 / 3' }} className="group relative app-div1"><div className="w-full h-full bg-white/[0.04]" /></div>
                            <div className="app-pane3-col" style={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, overflow: 'hidden', gridColumn: 3, gridRow: 2 }}>
                                <div className="app-pane3-row" style={{ flex: 1, display: 'flex', minWidth: 0, overflow: 'hidden' }}>
                                    <div className="app-pane3" style={{ flex: 1, minWidth: 280, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderTopRightRadius: '1rem' }}>
                                        <main id="chat" className="app-pane3-sheet w-full h-full bg-cl-abyss flex flex-col relative" style={{ overflow: 'hidden', flex: 1, minHeight: 0 }}>
                                            {q.get('broken') === '1' && <button id="broken" style={{ position: 'relative', left: 4000, width: 140, flexShrink: 0 }}>pushed out</button>}
                                            <MiniappChannelView channel={active} serverId="s1" token="harness" chat={chat} />
                                        </main>
                                    </div>
                                </div>
                            </div>
                        </div>
                        {pane4 !== 'none' && (<>
                            <div style={{ width: 4, flexShrink: 0 }} className="group relative app-div2" />
                            <div id="panel" className="select-none app-pane4" data-pane4={pane4} style={{ width: pane4W, minWidth: 240, maxWidth: maxPx, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderTopRightRadius: '1rem' }}>
                                <aside className="relative w-full h-full flex flex-col rounded-r-2xl border-r border-white/[0.04] shadow-xl" style={{ overflow: 'hidden' }}>
                                    <MiniappRightPanel token="harness" activeServerId="s1" pane4={at?.pane4 ?? null} />
                                    {RING && <Ringing />}
                                    <div data-call-scroll-zone className={`flex-1 min-h-0 overflow-y-auto custom-scrollbar flex flex-col isolate bg-cl-deep${callOn ? ' pb-24' : ''}`}>
                                        {NOTE === 'key' && <CallEncryptionIndicator mode="stalled" channelName="Table Flip rematch" onLeave={noop} />}
                                        {NOTE === 'device' && <CallEncryptionIndicator mode="unverified_device" warning={{ title: 'Elena is calling from a new device', body: 'You have not verified it yet. The call is encrypted.', onReview: noop } as any} />}
                                        {inCall.length > 0 && <><div id="call-video-root" className="shrink-0 w-full" /><div id="call-sidebar-root" ref={callRoot} className="shrink-0 w-full flex flex-col relative" style={{ display: KIND === 'group' || KIND === 'dm' ? undefined : 'none' }}><Call /></div>{KIND === 'away' && <AwayCard />}</>}
                                        <div className="flex flex-col"><ServerContextPanel {...panelProps} section={calls.calls === 'panel' ? 'all' : 'members'} aboveChat={pane4 === 'chat'} /></div>
                                    </div>
                                    {callOn && <CallDock><div id="call-controlbar-root" /></CallDock>}
                                    <MiniappPanelChat token="harness" activeServerId="s1" pane4={at?.pane4 ?? null} call={callOn || RING} />
                                </aside>
                            </div>
                        </>)}
                    </div>
                </div>
            </div>
            <MiniappFrameLayer token="harness" />
        </div>
    );
}

function electronStub() {
    const values: Record<string, unknown> = { getPlatform: 'win32', getAppVersion: '0.2.7', getRunningProcesses: [], getUiScale: { percent: 100, effective: 100, max: 200, source: 'set' }, getTheme: { id: themeId, pref: themeId } };
    const not = new Set(['callPopout', 'secureKvOpen', 'secureKvSeal', 'getLocalMasterKeyStatus', 'then', 'bootThemeId', 'bootCustomTheme', 'saveFileAs']);
    (window as any).electronAPI = new Proxy({}, { get: (_t, prop: string) => (not.has(prop) ? undefined : prop === 'platform' ? 'win32' : /^on[A-Z]/.test(prop) ? () => () => {} : (..._a: unknown[]) => Promise.resolve(values[prop])) });
}
(async () => {
    try { await secureLocalStore.hydrate(); } catch { /* a cold store is fine for a harness */ }
    secureLocalStore.setItem('cipherline_user_id', ME);
    try { await secureLocalStore.whenAccountReady(); } catch { /* */ }
    const share = Number(q.get('share'));
    if (share) secureLocalStore.setItem(PANEL_CHAT_KEY, JSON.stringify({ call: share, quiet: share }));
    electronStub();
    setMiniappsIdentity({ userId: ME, deviceId: '44444444-4444-4444-8444-444444444444' });
    miniappsStore.setAccount(ME);
    if (appKey !== 'none') {
        const a = APPS[appKey];
        miniappsStore.openStage({ installId: a.id, serverId: 's1', channelId: `app-${appKey}`, appId: a.app });
        if ((q.get('chat') ?? 'none') !== 'none') miniappsStore.showCompanion('s1');
        if (q.get('full') === '1') miniappsStore.setFullscreen(a.id);
    }
    createRoot(document.getElementById('root')!).render(<ToastProvider><UpdateProvider><NotificationProvider><CallProvider><Frame /></CallProvider></NotificationProvider></UpdateProvider></ToastProvider>);
})();
