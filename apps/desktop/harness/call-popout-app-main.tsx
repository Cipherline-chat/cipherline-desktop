/* eslint-disable -- harness, not shipped */
// The call in the app's frame, for the pop-out and the floating video: the REAL CallPane (its own encrypted LiveKit
// connection), SidebarConference, ControlBar, channel list, member panel, CallDock and CallPopoutLife. Stood in for:
// Dashboard (this frame, with its element ids and classes), the API (axios answers here), the chat, profile pictures.
//   ?kind=server|group  ?theme=dark
import { AloneGuard } from '../src/utils/aloneLeave';
import { annotationStore, trackKey } from '../src/utils/annotationStore';
import React from 'react';
import { createRoot } from 'react-dom/client';
import axios from 'axios';
import { RemoteTrackPublication } from 'livekit-client';
import { Hash, Home, Paperclip, Plus, SendHorizontal, Smile } from 'lucide-react';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/brand-fonts.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/layout-drift.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/theme-contrast.css';
import './calls-as-channels.css';
import { CallPane } from '../src/components/CallPane';
import { CallDock } from '../src/components/call/CallDock';
import { ServerChannelList } from '../src/components/server/ServerChannelList';
import { ServerContextPanel, type ServerContextPanelProps } from '../src/components/server/ServerContextPanel';
import { CallPopoutLife } from '../src/components/call/popout/CallPopoutLife';
import { callPopout } from '../src/components/call/popout/popoutController';
import { CallProvider, useCallContext } from '../src/contexts/CallContext';
import { ToastProvider } from '../src/contexts/ToastContext';
import { NotificationProvider } from '../src/contexts/NotificationContext';
import { useVoiceSettings } from '../src/hooks/useVoiceSettings';
import { miniappsStore, useMiniapps } from '../src/miniapps/store';
import { MiniappPanelChat } from '../src/miniapps/ui/MiniappRightPanel';
import { setScreenLockEngaged } from '../src/utils/screenLockEngaged';
import secureLocalStore from '../src/utils/secureLocalStore';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { ALL_PERMISSIONS } from '@cipherline/shared';
import { Portrait } from './calls-as-channels-avatar';
import { ME, NAME, PEOPLE, ROLE } from './calls-as-channels-data';
import { FullApp } from './call-popout-fullapp';

const q = new URLSearchParams(location.search);
const W = window as any;
const kind = q.get('kind') === 'group' ? 'group' : 'server';
applyTheme((THEMES as any)[q.get('theme') ?? 'dark']);
document.body.style.background = 'var(--cl-abyss)';

// Every connection this page opens, to prove that the pop-out opens none.
W.pcs = [];
const PC = window.RTCPeerConnection;
window.RTCPeerConnection = class extends PC { constructor(...a: any[]) { super(...(a as [])); W.pcs.push(this); } } as never;
// The picture size the app asks the server for, per track (0 low, 1 medium, 2 high).
W.asked = {}; W.askedLog = [];
// The real guard and the real store behind the two questions the call can ask; only the 24 hours of waiting are skipped.
const arm = AloneGuard.prototype.arm; AloneGuard.prototype.arm = function () { W.guard = this; return arm.call(this); };
const disarm = AloneGuard.prototype.disarm; AloneGuard.prototype.disarm = function () { W.guard = this; return disarm.call(this); };
W.alone = () => { W.guard.d.probe = () => ({ hook: 0, live: 0, presence: null }); W.guard.expire(); };
W.wantsToDraw = (who: string) => annotationStore.addRequest(trackKey(ME, 'screen_share'), who);
W.forgetDraw = () => annotationStore.reset();
W.mayDraw = () => annotationStore.getState().grants[trackKey(ME, 'screen_share')] ?? [];
const setQuality = RemoteTrackPublication.prototype.setVideoQuality; RemoteTrackPublication.prototype.setVideoQuality = function (q) { W.asked[this.trackSid] = q; W.askedLog.push([Math.round(performance.now()), this.trackSid.slice(-4), `quality ${q}`]); return setQuality.call(this, q); };
const setEnabled = RemoteTrackPublication.prototype.setEnabled; RemoteTrackPublication.prototype.setEnabled = function (on) { W.askedLog.push([Math.round(performance.now()), this.trackSid.slice(-4), on ? 'on' : 'off']); return setEnabled.call(this, on); };
W.sockets = 0;
const WS = window.WebSocket;
window.WebSocket = class extends WS { constructor(...a: any[]) { super(...(a as [string])); W.sockets++; } } as never;
W.inbound = async () => {
    const out: any[] = [];
    for (const pc of W.pcs as RTCPeerConnection[]) if (pc.connectionState !== 'closed') (await pc.getStats()).forEach((s: any) => { if (s.type === 'inbound-rtp') out.push({ kind: s.kind, mid: s.mid, frames: s.framesDecoded ?? null, bytes: s.bytesReceived, w: s.frameWidth ?? null }); });
    return out;
};
// Everything that plays sound: elements playing an audio track that is not muted, and graph sources made from one.
const players = new Set<HTMLMediaElement>(); const nodes = new Set<{ id: string }>();
const play = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { players.add(this); return play.call(this); };
const source = AudioContext.prototype.createMediaStreamSource; AudioContext.prototype.createMediaStreamSource = function (m) {
    const n = source.call(this, m), e = { id: m.getAudioTracks()[0]?.id }; nodes.add(e); const off = n.disconnect; (n as any).disconnect = function (...a: any[]) { if (!a.length) nodes.delete(e); return (off as any).apply(this, a); }; return n;
};
W.sound = () => {
    const on = [...players].filter((e) => !e.muted && e.volume > 0 && !e.paused).flatMap((e) => ((e.srcObject as MediaStream | null)?.getAudioTracks() ?? []).filter((t) => t.readyState === 'live').map((t) => t.id));
    return { playing: on.length, tracks: new Set(on).size, elements: [...players].filter((e) => (e.srcObject as MediaStream | null)?.getAudioTracks().length).length, graph: [...nodes].filter((n) => on.includes(n.id)).length };
};

const channel = (id: string, name: string, position: number, extra = {}) => ({ channel_id: id, server_id: 's1', kind: 'text', name, topic: null, icon_emoji: null, icon_name: null, position, parent_category_id: null, active_call_session_id: null, member_limit: null, max_calls: null, my_permissions: ALL_PERMISSIONS.toString(), can_start_call: true, ...extra }) as any;
const channels = [channel('welcome', 'welcome', 1000), channel('general', 'general', 2000), channel('memes', 'memes', 3000), channel('music', 'music', 4000), channel('clips', 'clips', 5000), channel('hangout', 'Hangout', 6000, { kind: 'huddle' })];
const server = { server_id: 's1', name: 'Night Owls', description: null, owner_user_id: ME, created_at: '' } as any;
const members = PEOPLE.slice(0, 16).map(([id, name], i) => ({ user_id: id, username: name, discriminator: 1000 + i, nickname: null, avatar_url: null, status: 'online', joined_at: '2026-01-01T00:00:00Z', muted_until: null, role_ids: [] }));
const statuses = Object.fromEntries(members.map((m) => [m.user_id, { status: 'online', custom_status_text: null, custom_status_emoji: null, current_game: null }]));
axios.defaults.adapter = async (config) => {
    const url = String(config.url ?? '');
    const data: unknown = /\/servers\/s1\/members$/.test(url) ? members : /\/me\/permissions$/.test(url) ? { permissions: ALL_PERMISSIONS.toString() } : /\/servers\/s1\/roles$/.test(url) ? [{ role_id: 'ev', name: '@everyone', position: 0, is_everyone: true, hoisted: false, color: -1, permissions: '0' }] : /\/calls\//.test(url) ? {} : [];
    return { data, status: 200, statusText: 'OK', headers: {}, config } as any;
};

const noop = () => {}, NONE: never[] = [], EMPTY = {}, SET = new Set<string>();
const permissions = Object.fromEntries(channels.map((c) => [c.channel_id, ALL_PERMISSIONS]));
const MSGS: [string, string, string][] = [
    ['priya', '9:41 PM', 'Movie night starts at ten. Tonight is the one Hana has been going on about.'], ['hana', '9:42 PM', 'You will thank me later'],
    ['devon', '9:48 PM', 'Raid group: we are full on healers, still need one more tank.'], ['marlow', '9:50 PM', 'On my way, just updating'],
    ['elena', '10:03 PM', 'We are in the call with video if anyone wants to hang out'], ['kenji', '10:04 PM', 'Joined, but I am eating so I will stay muted'],
];
const Head = () => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 12px', borderBottom: '1px solid var(--cl-border)' }}>
        {kind === 'server' && <Hash className="w-5 h-5" style={{ color: 'var(--cl-lume-text)' }} />}<span className="truncate" style={{ flex: 1, minWidth: 0, color: 'var(--cl-text)', fontWeight: 700, fontSize: 15 }}>{kind === 'server' ? 'general' : 'Friday crew'}</span>
    </div>
);
const Chat = () => (
    <main id="chat" style={{ flex: 1, minWidth: 0, background: 'var(--cl-deep)', borderRadius: 16, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div id="call-focus-root" /><Head />
        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', padding: '14px 18px', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 16 }}>
            {MSGS.map(([id, at, body]) => (
                <div key={id + at} className="sx-msg">
                    <span style={{ width: 36, height: 36, borderRadius: 99, overflow: 'hidden', flexShrink: 0 }}><Portrait id={id} /></span>
                    <div style={{ minWidth: 0 }}><b style={{ fontSize: 14.5, color: ROLE[id] ? 'var(--cl-lume-text)' : 'var(--cl-text)' }}>{NAME[id]}</b><span style={{ marginLeft: 8, fontSize: 11.5, color: 'var(--cl-faint)' }}>{at}</span><p>{body}</p></div>
                </div>
            ))}
        </div>
        <div className="sx-composer"><Paperclip size={18} /><input id="composer" className="truncate" style={{ flex: 1, background: 'transparent', border: 0, outline: 0, color: 'var(--cl-text)' }} placeholder={kind === 'server' ? 'Message #general' : 'Message Friday crew'} /><Smile size={18} /><SendHorizontal size={18} /></div>
    </main>
);
const Rail = () => (
    <div className="sx-rail" style={{ width: 60, flexShrink: 0 }}>
        <span className="sx-srv" style={{ background: 'var(--cl-surface)', color: 'var(--cl-muted)' }}><Home size={19} /></span>
        {[['NO', '#4456B8', 1], ['PF', '#2E8B6F', 0], ['BC', '#B5553C', 0]].map(([s, c, on]) => <span key={String(s)} className={`sx-srv${on && kind === 'server' ? ' is-on' : ''}`} style={{ background: String(c) }}>{s}</span>)}
        <span className="sx-srv" style={{ background: 'transparent', color: 'var(--cl-faint)' }}><Plus size={20} /></span>
    </div>
);

function Frame() {
    const [callId, setCallId] = React.useState<string | null>('call-1');
    const [identities, setIdentities] = React.useState<string[]>([]);
    const [left, setLeft] = React.useState<string | null>(null);
    const ctx = useCallContext();
    const voice = useVoiceSettings();
    const [width, setWidth] = React.useState(window.innerWidth);
    React.useEffect(() => { const f = () => setWidth(window.innerWidth); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f); }, []);
    const list = Math.max(200, Math.min(500, .18 * width)), right = Math.max(240, Math.min(500, .2 * width)); // Dashboard's pane rule
    const huddleCalls = { hangout: callId ? [{ call_id: callId, huddle_id: 'hangout', name: 'Late night chat', spawner_user_id: 'elena', spawned_at: new Date(Date.now() - 72 * 60_000).toISOString(), participants: identities.length ? identities : [ME] }] : [] } as any;
    const props = {
        server, channel: channels[1], token: 'harness', userId: ME, myPermissions: ALL_PERMISSIONS, allChannels: channels, categories: NONE, dividers: NONE, voiceParticipants: EMPTY, friendStatuses: statuses as never, presenceAuthoritative: true, myStatus: 'online',
        myCurrentGame: null, globalFriends: null, conversations: NONE, sentFriendRequests: SET, setSentFriendRequests: noop, huddleCalls, activeHuddleCallId: callId, myCallEncryptionState: callId ? 'connected' : null, searchableMessages: NONE,
        channelPermissionsMap: permissions, onOpenProfile: noop, onStartChat: noop, onOpenDMWithUser: async () => {}, onStartCall: noop, onBlock: noop, onSpawnHuddleCall: noop, onJoinExistingHuddleCall: noop, onLeaveHuddleCall: noop,
    } as unknown as ServerContextPanelProps;
    const beside = useMiniapps().companion;
    W.A = { /** An app in full screen with its chat beside it: the real store and the real chat window, without messages in it. */
        beside: (on: boolean) => { if (on) { miniappsStore.openStage({ installId: 'x', serverId: 's1', channelId: 'app-x', appId: 'x' }); miniappsStore.showCompanion('s1'); } else miniappsStore.hideCompanion(); miniappsStore.setFullscreen(on ? 'x' : null); },
        app: (on: boolean) => miniappsStore.setFullscreen(on ? 'x' : null), lock: setScreenLockEngaged, call: setCallId, snap: () => ({ ...callPopout().get(), view: !!callPopout().get().view }), theme: (t: string) => applyTheme((THEMES as any)[t]), full: () => ctx.isFullscreen, focus: () => ctx.focusedStream, left: () => left, identities: () => identities,
        float: () => { const e = document.querySelector('.cl-talk'); if (!e) return null; const b = e.getBoundingClientRect(); return { label: e.getAttribute('aria-label'), box: [b.left, b.top, b.width, b.height].map(Math.round), frames: e.querySelector('video')?.getVideoPlaybackQuality().totalVideoFrames ?? null }; } };
    return (
        <>
            <div style={{ height: 34, WebkitAppRegion: 'drag' } as never} />
            <div id="app" style={{ display: 'flex', height: 'calc(100vh - 34px)', padding: '0 8px 8px 0', boxSizing: 'border-box', gap: 8 }}>
                <Rail />
                <aside id="list" style={{ width: list, flexShrink: 0, background: 'var(--cl-deep)', borderRadius: 16, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                    {kind === 'server'
                        ? <ServerChannelList {...({ server, channels: channels.filter((c) => c.kind === 'text'), categories: NONE, loading: false, activeChannelId: 'general', onSelectChannel: noop, token: 'harness', userId: ME, myPermissions: ALL_PERMISSIONS, unreadCounts: { memes: 4 }, mentionCounts: {}, serverNotifMode: 'all', onMarkChannelRead: noop } as unknown as React.ComponentProps<typeof ServerChannelList>)} />
                        : <div style={{ padding: 12, display: 'grid', gap: 12, color: 'var(--cl-text)', fontSize: 14 }}>{['elena', 'kenji', 'mira', 'sam', 'priya'].map((p) => <span key={p} style={{ display: 'flex', alignItems: 'center', gap: 10 }}><i style={{ width: 32, height: 32, borderRadius: 99, overflow: 'hidden' }}><Portrait id={p} /></i>{NAME[p]}</span>)}</div>}
                </aside>
                <Chat />
                <div className="select-none app-pane4" style={{ width: right, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderTopRightRadius: '1rem' }}>
                    <aside className="relative w-full h-full flex flex-col rounded-r-2xl border-r border-white/[0.04] shadow-xl" style={{ overflow: 'hidden' }}>
                        <div data-call-scroll-zone className={`flex-1 min-h-0 overflow-y-auto custom-scrollbar flex flex-col isolate bg-cl-deep${callId ? ' pb-24' : ''}`}>
                            {callId && <><div id="call-video-root" className="shrink-0 w-full" /><div id="call-sidebar-root" className="shrink-0 w-full flex flex-col relative" style={kind === 'server' ? { display: 'none' } : undefined} /></>}
                            {kind === 'server' && <div className="flex flex-col"><ServerContextPanel {...props} /></div>}
                        </div>
                        {callId && <CallDock><div id="call-controlbar-root" /></CallDock>}
                        <MiniappPanelChat token="harness" activeServerId="s1" pane4={beside ? 'chat' : null} call={!!callId} />
                    </aside>
                </div>
            </div>
            <div id="call-fullscreen-root" /><div id="call-fullscreen-controls-root" />
            <CallPopoutLife callId={callId} />
            <FullApp player={false} />
            {callId && (
                <div style={{ display: 'none' }}>
                    <CallPane key={callId} livekitUrl={q.get('lk')!} token={q.get('token')!} apiToken="harness" e2eeKeyB64={q.get('key')!} encryptionIndicatorMode="connected" onDisconnect={() => { setLeft(callId); setCallId(null); }}
                        onParticipantIdentities={setIdentities} isCallInitiator={false} activeChatTitle={kind === 'server' ? 'Hangout' : 'Friday crew'} sessionId={callId} isGroup noRinging={kind === 'server'} isHuddle={kind === 'server'} voice={voice} joinMuted
                        channelPermissions={kind === 'server' ? ALL_PERMISSIONS : undefined} callServerId={kind === 'server' ? 's1' : undefined} />
                </div>
            )}
        </>
    );
}
window.addEventListener('error', (e) => { (W.errors ??= []).push(e.message); });
const rootOptions = { onUncaughtError: (e: any, i: any) => { (W.errors ??= []).push(`${e?.message} ${String(i?.componentStack).split('\n').slice(0, 6).join(' <')}`); } };
(async () => {
    try { await secureLocalStore.hydrate(); } catch { /* no host store here */ }
    secureLocalStore.setItem('cipherline_user_id', ME);
    try { await secureLocalStore.whenAccountReady(); } catch { /* as above */ }
    createRoot(document.getElementById('root')!, rootOptions).render(<NotificationProvider><ToastProvider><CallProvider><Frame /></CallProvider></ToastProvider></NotificationProvider>);
})().catch((e) => { W.failed = String(e?.stack ?? e); });
