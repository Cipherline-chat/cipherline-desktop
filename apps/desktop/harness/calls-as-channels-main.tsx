/* eslint-disable -- harness, not shipped */
/**
 * The server's calls on a server whose call channels stand anywhere among the text channels (0.2.7 stored them that way), drawn by
 * the real ServerContextPanel, ServerCallsSection + ServerChannelList and ControlBar. Where they go is utils/callPlacement's answer:
 * the right panel, or the channel list's own Calls block while the panel is hidden. Stand-ins: the server rail, the chat, the pictures.
 * Nothing leaves the page: axios is answered here.
 *   ?theme=<id>   ?bar=muted|live|joining   ?panel=full|hidden   ?listw=<px>   ?panelw=<px>   ?me=<call id|none>   ?scene=normal|long|big
 * scene=big: 200 channels, 50 live calls, 1,000 people. window.__cac drives speaking, joins and reads what happened.
 */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
import { Pin, Hash, Paperclip, Smile, SendHorizontal, Home, Plus } from 'lucide-react';
import '../src/utils/clPhysics';
import '../src/styles/brand-fonts.css';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/settings-descent.css';
import '../src/styles/layout-drift.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import './calls-as-channels.css';
import { PanelToggleButton, ChatHeaderSearch } from '../src/components/server/ChatHeaderPanelControls';
import { ServerChannelList } from '../src/components/server/ServerChannelList';
import { ServerContextPanel, type ServerContextPanelProps } from '../src/components/server/ServerContextPanel';
import { ServerHappeningNow } from '../src/components/server/ServerHappeningNow';
import { ServerCallsSection } from '../src/components/server/ServerCallsSection';
import { ControlBar } from '../src/components/call/ControlBar';
import { JoiningControlBar } from '../src/components/call/JoiningControlBar';
import { CallDock } from '../src/components/call/CallDock';
import { callPlacement } from '../src/utils/callPlacement';
import { CallProvider } from '../src/contexts/CallContext';
import { useCallTelemetrySettersSafe } from '../src/contexts/callTelemetrySlices';
import { setCallParticipantSpeaking } from '../src/utils/callSpeakingStore';
import { huddleCallMediaKey, setCallMedia } from '../src/utils/callMediaPresence';
import { ClButton } from '../src/components/ClButton';
import { ToastProvider } from '../src/contexts/ToastContext';
import secureLocalStore from '../src/utils/secureLocalStore';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { ALL_PERMISSIONS, DEFAULT_EVERYONE_PERMISSIONS, TOP_BAND_BASE } from '@cipherline/shared';
import type { CategoryInfo, ChannelInfo, HuddleCallInfo, ServerInfo } from '../src/hooks/useServers';
import { Portrait } from './calls-as-channels-avatar';
import { CALLS, FLAGS, ME, NAME, PEOPLE, ROLE } from './calls-as-channels-data';

const q = new URLSearchParams(location.search);
const theme = q.get('theme') ?? 'dark';
applyTheme((THEMES as any)[theme]);
document.body.style.background = 'var(--cl-abyss)';
const scene = q.get('scene') ?? 'normal';
const myCall = q.get('me') === 'none' ? null : q.get('me') ?? (scene === 'big' ? 'k0' : 'c2');
const panel = q.get('panel') === 'hidden' && !myCall ? 'hidden' : 'full'; // a running call holds the panel open (utils/rightPanelMode)

const server = { server_id: 's1', name: 'Night Owls', description: null, owner_user_id: ME, created_at: '' } as unknown as ServerInfo;
const cat = (id: string, name: string, position: number, kind?: string) => ({ category_id: id, server_id: 's1', name, position, kind, icon_name: null, parent_category_id: null, icon_emoji: null }) as unknown as CategoryInfo;
const ch = (id: string, name: string, parent: string | null, position: number, extra: Record<string, unknown> = {}) => ({
    channel_id: id, server_id: 's1', kind: 'text', name, topic: null, icon_emoji: null, icon_name: null, position, parent_category_id: parent,
    active_call_session_id: null, member_limit: null, max_calls: null, my_permissions: ALL_PERMISSIONS.toString(), can_start_call: true, ...extra,
}) as unknown as ChannelInfo;
const LONG = scene === 'long';
const LONG_NAME = 'The Extraordinarily Long Winded Weekly Community Gathering';
const N_BIG = scene === 'big' ? 20 : 0; // categories; 10 channels each, a quarter of them calls
const categories: CategoryInfo[] = N_BIG
    ? Array.from({ length: N_BIG }, (_, i) => cat(`g${i}`, `Group ${i + 1}`, (i + 1) * 1000, 'text'))
    : [cat('community', LONG ? LONG_NAME : 'Community', 1000, 'text'), cat('games', 'Games', 2000, 'text')];
const text = N_BIG
    ? Array.from({ length: 150 }, (_, i) => ch(`t${i}`, `topic-${i + 1}`, `g${i % N_BIG}`, 1000 * (1 + Math.floor(i / N_BIG) * 2)))
    : [
        ch('welcome', 'welcome', null, 1000), ch('announcements', 'announcements', null, 2000),
        ch('general', 'general', 'community', 1000), ch('memes', 'memes', 'community', 3000), ch('music', 'music', 'community', 5000),
        ch('lfg', 'looking-for-group', 'games', 1000), ch('clips', 'clips', 'games', 4000),
    ];
const locked: Record<string, number> = {};
const calls = N_BIG
    ? Array.from({ length: 50 }, (_, i) => ch(`r${i}`, `Room ${i + 1}`, `g${i % N_BIG}`, 2000 + 2000 * Math.floor(i / N_BIG), { kind: 'huddle' }))
    : Object.values(CALLS).map(c => {
        if (c.locked) locked[c.id] = 65536;
        // A loose call stands at the top because somebody put it there; the server marks that with the top band (packages/shared/channel-layout.ts).
        return ch(c.id, LONG ? `${c.name} ${LONG_NAME}` : c.name, c.parent, c.parent ? c.pos : TOP_BAND_BASE + c.pos, { kind: 'huddle', member_limit: c.limit ?? null, ...(c.locked ? { my_permissions: '65536', can_start_call: false } : {}) });
    });
// The loose rows of the normal scene share one numbering with the categories, as after a drag.
if (!N_BIG) { for (const c of text) if (!c.parent_category_id) c.position += TOP_BAND_BASE; for (const c of categories) c.position += TOP_BAND_BASE + 9000; }
// ?apps=1: two app rows with people inside (contract §22), one loose and one in a category.
const APPS = q.get('apps') ? ([['aw', 'cl.watch', 'Watch Party', null, TOP_BAND_BASE + 3500], ['ab', 'cl.boards', 'Table Flip', 'games', 2500]] as const)
    .map(([id, app, name, parent, pos]) => ch(id, name, parent, pos, { kind: 'app', miniapp_install_id: `i-${id}`, miniapp_app_id: app })) : [];
const channels = [...text, ...calls, ...APPS];
const everyone: Array<[string, string]> = N_BIG ? [[ME, 'Robin'], ...Array.from({ length: 999 }, (_, i): [string, string] => [`p${i}`, `Person ${i + 1}`])] : PEOPLE.map(([id, n]) => [id, LONG ? `${n} of the Extraordinarily Long Display Name` : n]);
const firstCalls: Record<string, HuddleCallInfo[]> = N_BIG
    ? Object.fromEntries(calls.map((c, i) => [c.channel_id, [{ call_id: `k${i}`, huddle_id: c.channel_id, name: 'Call', spawner_user_id: everyone[i * 20][0], spawned_at: new Date(Date.now() - 6e5).toISOString(), participants: everyone.slice(i * 20, i * 20 + 20).map(p => p[0]) } as HuddleCallInfo]]))
    : Object.fromEntries(Object.values(CALLS).filter(c => c.calls.length).map(c => [c.id, c.calls.map(k => ({
        call_id: k.id, huddle_id: c.id, name: LONG ? `${k.name} ${LONG_NAME}` : k.name, spawner_user_id: k.people[0], spawned_at: new Date(Date.now() - k.mins * 60_000).toISOString(),
        participants: k.people.filter(p => p !== ME || k.id === myCall),
    }) as HuddleCallInfo)]));

const offline = new Set(['reese', 'sasha', 'toby', 'uma']);
const members = everyone.map(([id, name], i) => ({ user_id: id, username: name, discriminator: 1000 + i, nickname: null, avatar_url: null,
    status: offline.has(id) ? 'offline' : i % 9 === 4 ? 'idle' : 'online', joined_at: '2026-01-01T00:00:00Z', muted_until: null, role_ids: ROLE[id] ? [ROLE[id]!] : [] }));
const roles = [
    { role_id: 'ev', name: '@everyone', position: 0, is_everyone: true, hoisted: false, color: -1, permissions: DEFAULT_EVERYONE_PERMISSIONS.toString() },
    { role_id: 'mods', name: 'Moderators', position: 5, is_everyone: false, hoisted: true, color: 0x25e0c8, permissions: '0' },
    { role_id: 'admins', name: 'Admins', position: 9, is_everyone: false, hoisted: true, color: 0xf0a020, permissions: '0' },
];
const GAME: Record<string, string> = { jun: 'Valorant', rio: 'Valorant', ada: 'Valorant', devon: 'Deep Rock Galactic', avery: 'Deep Rock Galactic' };
const statuses = Object.fromEntries(members.map(m => [m.user_id, { status: m.status, custom_status_text: null, custom_status_emoji: null, current_game: GAME[m.user_id] ?? null }]));
const sent: string[] = [];
axios.defaults.adapter = async (config) => {
    if (config.method !== 'get') sent.push(`${config.method} ${String(config.url).replace(/^.*\/v1/, '')} ${config.data ?? ''}`);
    const url = String(config.url ?? '');
    let data: unknown = [];
    if (url.includes('/v1/miniapps/me')) data = { enabled: true };
    if (url.includes('/here')) data = { apps: APPS.map((c, i) => ({ install_id: `i-${c.channel_id}`, count: i + 2, people: ['elena', 'jun', 'mira'].slice(0, i + 2).map(u => ({ user_id: u, name: NAME[u], avatar_url: null })) })), poll_ms: 60_000, cache_ms: 1_000 };
    if (/\/servers\/s1\/members$/.test(url)) data = members;
    else if (/\/servers\/s1\/roles$/.test(url)) data = roles;
    else if (/\/categories\/games\/overrides$/.test(url)) data = q.get('private') ? [{ target_kind: 'role', target_id: 'ev', allow_bits: '0', deny_bits: '65536' }, { target_kind: 'role', target_id: 'mods', allow_bits: '65536', deny_bits: '0' }] : [];
    else if (/\/me\/permissions$/.test(url)) data = { permissions: ALL_PERMISSIONS.toString() };
    return { data, status: 200, statusText: 'OK', headers: {}, config } as any;
};

const noop = () => {}, NONE: never[] = [], EMPTY = {}, SET = new Set<string>();
const W = window.innerWidth;
const LEFT = Number(q.get('listw')) || Math.max(200, Math.min(Math.max(500, Math.round(W * 0.35)), 0.18 * W)); // Dashboard's pane rule
const RIGHT = Number(q.get('panelw')) || Math.max(240, Math.min(Math.max(500, Math.round(W * 0.35)), 0.2 * W));

const MSGS: Array<[string, string, string]> = [
    ['priya', '9:41 PM', 'Movie night starts in Watch Room at ten. Tonight is the one Hana has been going on about.'],
    ['hana', '9:42 PM', 'You will thank me later'],
    ['devon', '9:48 PM', 'Raid group: we are full on healers, still need one more tank. Hop into Raid Night if that is you.'],
    ['marlow', '9:50 PM', 'On my way, just updating'],
    ['elena', '10:03 PM', 'Hanging out in Hangout if anyone wants company while they work'],
    ['kenji', '10:04 PM', 'Joined, but I am eating so I will stay muted'],
    ['jun', '10:11 PM', 'Ranked is full right now, next round in about twenty minutes'],
];
const Chat = ({ mode, setMode }: { mode: string; setMode: (m: 'full' | 'hidden') => void }) => (
    <main id="chat" style={{ flex: 1, minWidth: 0, background: 'var(--cl-deep)', borderRadius: 16, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div id="hdr" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 12px', borderBottom: '1px solid var(--cl-border)' }}>
            <Hash className="w-5 h-5" style={{ color: 'var(--cl-lume-text)' }} />
            <span className="truncate" style={{ flex: 1, minWidth: 0, color: 'var(--cl-text)', fontWeight: 700, fontSize: 15 }}>general</span>
            <div className="cl-hdr-actions flex items-center gap-0.5 relative">
                <ClButton icon onClick={noop} tooltip="Pinned messages" variant="ghost" active={false}><Pin className="w-5 h-5" /></ClButton>
                {mode !== 'full' && <ChatHeaderSearch channelId="general" getMessages={() => NONE} onJumpToMessage={noop} />}
                <PanelToggleButton open={mode === 'full'} onToggle={() => setMode(mode === 'full' ? 'hidden' : 'full')} />
            </div>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', padding: '14px 18px', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 16 }}>
            {MSGS.map(([id, at, body]) => (
                <div key={id + at} className="sx-msg">
                    <span style={{ width: 36, height: 36, borderRadius: 99, overflow: 'hidden', flexShrink: 0 }}><Portrait id={id} /></span>
                    <div style={{ minWidth: 0 }}>
                        <b style={{ fontSize: 14.5, color: ROLE[id] === 'admins' ? 'var(--cl-glow-text)' : ROLE[id] ? 'var(--cl-lume-text)' : 'var(--cl-text)' }}>{NAME[id]}</b>
                        <span style={{ marginLeft: 8, fontSize: 11.5, color: 'var(--cl-faint)' }}>{at}</span><p>{body}</p>
                    </div>
                </div>
            ))}
        </div>
        <div className="sx-composer"><Paperclip size={18} /><span className="truncate" style={{ flex: 1 }}>Message #general</span><Smile size={18} /><SendHorizontal size={18} /></div>
    </main>
);
const Rail = () => (
    <div id="rail" className="sx-rail" style={{ width: 60, flexShrink: 0 }}>
        <span className="sx-srv" style={{ background: 'var(--cl-surface)', color: 'var(--cl-muted)' }}><Home size={19} /></span>
        {[['NO', '#4456B8', 1], ['PF', '#2E8B6F', 0], ['BC', '#B5553C', 0], ['RT', '#7A4FA8', 0]].map(([s, c, on]) => <span key={String(s)} className={`sx-srv${on ? ' is-on' : ''}`} style={{ background: String(c) }}>{s}</span>)}
        <span className="sx-srv" style={{ background: 'transparent', color: 'var(--cl-faint)' }}><Plus size={20} /></span>
    </div>
);
const voice = { settings: { noiseSuppression: true, noiseSuppressionMode: 'light' }, setNoiseSuppression: noop, setNoiseSuppressionMode: noop } as never;
const bar = q.get('bar') ?? '';
const Dock = () => (
    <CallDock>
        {bar === 'joining' ? <JoiningControlBar phase="securing" muted={false} deafened={false} canSpeak onToggleMute={noop} onToggleDeafen={noop} onLeave={noop} voice={voice} />
            : <ControlBar localParticipant={{ isMicrophoneEnabled: bar !== 'muted', isCameraEnabled: bar === 'live', isScreenShareEnabled: bar === 'live' } as never} isLocalDeafened={bar === 'muted'}
                pingStats={{ pingMs: bar === 'live' ? 187 : 21, packetLossPercent: 0, serverUrl: 'wss://rtc.cipherline.chat' } as never}
                onToggleMic={noop} onToggleDeafen={noop} onToggleCamera={noop} onToggleScreenshare={noop} onOpenScreenSharePicker={noop} onAdjustScreenShareQuality={noop} onToggleScreenShareAudio={noop}
                currentShareResolution="1080p" currentShareFrameRate={30 as never} currentShareAudio={false} onLeave={noop} showFullscreenButton={bar === 'live'} voice={voice} encryption={'encrypted' as never} />}
    </CallDock>
);

/** What a running call reports about the people in it: my call through LiveKit's state, the others through presence. */
const InCall = ({ callId }: { callId: string | null }) => {
    const set = useCallTelemetrySettersSafe();
    React.useEffect(() => {
        const mine = Object.values(firstCalls).flat().find(c => c.call_id === callId)?.participants ?? [];
        set?.setCallStats({ pingMs: 21, packetLossPercent: 0 } as never);
        set?.setParticipantTrackStates(Object.fromEntries(mine.map(u => [u, { hasCamera: !!FLAGS[u]?.cam, hasScreenShare: !!FLAGS[u]?.share, isMuted: !!FLAGS[u]?.muted }])));
        set?.setParticipantMetadata(Object.fromEntries(mine.map(u => [u, { deafened: !!FLAGS[u]?.deafened } as never])));
        for (const c of Object.values(firstCalls).flat()) for (const u of c.participants) {
            const f = FLAGS[u];
            if (f && c.call_id !== callId) setCallMedia(huddleCallMediaKey(c.call_id), u, { camera: !!f.cam, screen_share: !!f.share, muted: !!f.muted, deafened: !!f.deafened });
            if (f?.speaking) setCallParticipantSpeaking(u, true);
        }
    }, [callId, set]);
    return null;
};

const did: string[] = [];
const channelPermissionsMap = Object.fromEntries(channels.map(c => [c.channel_id, locked[c.channel_id] !== undefined ? BigInt(locked[c.channel_id]) : ALL_PERMISSIONS]));
const listProps = { server, channels, categories, loading: false, activeChannelId: 'general', onSelectChannel: (id: string) => { did.push(`open ${id}`); }, token: 'harness', userId: ME, myPermissions: ALL_PERMISSIONS,
    unreadCounts: { announcements: 2, memes: 14, aw: 3 }, mentionCounts: { music: 1 }, serverNotifMode: 'all', onMarkChannelRead: noop } as unknown as React.ComponentProps<typeof ServerChannelList>;

function Frame() {
    const [mode, setMode] = React.useState<'full' | 'hidden'>(panel);
    const [huddleCalls, setCalls] = React.useState(firstCalls);
    const [statusMap, setStatuses] = React.useState(statuses);
    React.useEffect(() => {
        (window as any).__cac = {
            sent, did, speak: setCallParticipantSpeaking,
            come: (room: string, uid: string) => setCalls(c => ({ ...c, [room]: c[room].map((k, i) => (i ? k : { ...k, participants: [...k.participants, uid] })) })),
            go: (room: string, uid: string) => setCalls(c => ({ ...c, [room]: c[room].map((k, i) => (i ? k : { ...k, participants: k.participants.filter(p => p !== uid) })) })),
            presence: (uid: string, status: string) => setStatuses(s => ({ ...s, [uid]: { ...s[uid], status } })),
        };
        (window as any).__ready = true;
    }, []);
    const props = {
        server, channel: text[2], token: 'harness', userId: ME, myPermissions: ALL_PERMISSIONS, allChannels: channels, categories,
        voiceParticipants: EMPTY, friendStatuses: statusMap as never, presenceAuthoritative: true, myStatus: 'online', myCurrentGame: null, globalFriends: null, conversations: NONE,
        sentFriendRequests: SET, setSentFriendRequests: noop, huddleCalls, activeHuddleCallId: myCall, myCallEncryptionState: myCall ? 'connected' : null,
        searchableMessages: NONE, channelPermissionsMap, onOpenProfile: (id: string) => { did.push(`profile ${id}`); }, onStartChat: noop, onOpenDMWithUser: async () => {}, onStartCall: noop, onBlock: noop,
        onSpawnHuddleCall: (c: ChannelInfo) => { did.push(`start ${c.channel_id}`); }, onJoinExistingHuddleCall: (id: string) => { did.push(`join ${id}`); }, onLeaveHuddleCall: () => { did.push('leave'); },
    } as unknown as ServerContextPanelProps;
    const at = callPlacement({ panel: mode, hasActiveChannel: true, panelTaken: false, activeTab: 'servers' });
    // As Dashboard: the calls block and "Happening now" are slots of the list.
    const list = <ServerChannelList {...listProps} topSlot={at.happeningNow && <ServerHappeningNow serverId="s1" voiceParticipants={EMPTY} huddleCalls={huddleCalls} channels={channels} servers={[server]} localCallSession={null} friendIds={SET} token="harness" serverMemberAvatarMaps={EMPTY} voiceUserAvatarIds={EMPTY} onJoinVoice={noop} onJoinHuddleCall={noop} onOpenCall={noop} />}
        bottomSlot={at.calls === 'list' && <ServerCallsSection {...props} />} />;
    return (
        <ToastProvider><CallProvider>
            <InCall callId={myCall} />
            <div id="app" style={{ display: 'flex', height: '100vh', padding: '8px 8px 8px 0', boxSizing: 'border-box', gap: 8 }}>
                <Rail />
                <aside id="list" style={{ width: LEFT, flexShrink: 0, background: 'var(--cl-deep)', borderRadius: 16, overflow: 'hidden', display: 'flex', flexDirection: 'column', position: 'relative' }}>
                    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                        {list}
                    </div>
                </aside>
                <Chat mode={mode} setMode={setMode} />
                {mode === 'full' && (
                    <aside id="panel" style={{ width: RIGHT, flexShrink: 0, background: 'var(--cl-deep)', borderRadius: 16, overflow: 'hidden', display: 'flex', flexDirection: 'column', position: 'relative' }}>
                        <div data-call-scroll-zone="" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }} className={`custom-scrollbar isolate${myCall ? ' pb-24' : ''}`}><ServerContextPanel {...props} section={at.calls === 'panel' ? 'all' : 'members'} /></div>
                        {myCall && <Dock />}
                    </aside>
                )}
            </div>
        </CallProvider></ToastProvider>
    );
}
(async () => {
    try { await secureLocalStore.hydrate(); } catch { /* */ }
    secureLocalStore.setItem('cipherline_user_id', ME);
    try { await secureLocalStore.whenAccountReady(); } catch { /* */ }
    createRoot(document.getElementById('root')!).render(<Frame />);
})();
