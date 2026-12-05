/* eslint-disable -- visual harness, not shipped */
import { serverAbbreviation } from '../src/utils/serverAbbreviation';
import { createRoot } from 'react-dom/client';
import React, { useState } from 'react';
import axios from 'axios';
import { MessageSquare, MessagesSquare, Plus, Users, Settings as SettingsIcon } from 'lucide-react';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/settings-descent.css';
import '../src/styles/layout-drift.css';
import '../src/styles/night-dive.css';
import '../src/styles/formatting.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/role-style.css';
import '../src/styles/modstate.css';
import '../src/styles/theme-contrast.css';
import { loadWebFonts } from '../src/utils/webFonts';
import { secureLocalStore } from '../src/utils/secureLocalStore';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import { ALL_PERMISSIONS, DEFAULT_EVERYONE_PERMISSIONS } from '@cipherline/shared';
import { memberEventFromHistory } from '../src/utils/systemMessages';
import { ProfileOpenContext } from '../src/contexts/ProfileOpenContext';
import type { ChannelInfo, ServerInfo } from '../src/hooks/useServers';

/**
 * Welcome rows (owner, 2026-12-04): member join / leave rows as a welcome card with the member's
 * avatar and a random-but-stable line. The REAL ServerChannelList / ChatPane / ServerContextPanel
 * inside Dashboard's drift shell; the feed is a #welcome channel the way the API serves it
 * (history rows with `system_subject`, parsed by the real utils/systemMessages), mixed with
 * ordinary messages.
 *   ?theme=dark|light|midnight|hc-dark|hc-light     (default dark)
 *   ?feed=welcome|mixed                              welcome = mostly joins/leaves; mixed = a chat with a few
 *   ?panels=0                                        no channel list / member panel
 * Avatars: SVG portraits (static), REAL files for static PNG, animated GIF and animated WebP
 * (harness/welcome-rows-assets, registered in window.__art before render), and no avatar.
 * window.__ready is set once the files are registered and the tree is mounted.
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const themeParam = q.get('theme') ?? 'dark';
{
    const setPref = (engine as any).setThemePreference as undefined | ((p: string, host: object) => Promise<void>);
    if (setPref) void setPref(themeParam, {});
    else engine.applyTheme(themes.resolveTheme(themeParam));
}
const feed = q.get('feed') ?? 'welcome';
const panels = q.get('panels') !== '0';
const ME = 'me';
const NOW = Date.now();
const MIN = 60_000;
const t = (m: number) => NOW - m * MIN;
const noop = () => {};
const NONE: never[] = [];
const EMPTY = {};
const SET = new Set<string>();

const SERVER_NAME = 'Maker Collective';
const SERVER = {
    server_id: 's1', name: SERVER_NAME, description: null,
    icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: ME, created_at: '',
} as ServerInfo;
const ch = (id: string, position: number, kind: 'text' | 'voice' = 'text'): ChannelInfo => ({
    channel_id: id, server_id: 's1', kind, name: id, topic: null, icon_emoji: null, icon_name: null,
    position, parent_category_id: null, active_call_session_id: null, member_limit: null, max_calls: null,
});
const CHANNELS: ChannelInfo[] = [ch('welcome', 1000), ch('general', 2000), ch('show-and-tell', 3000), ch('help', 4000), ch('Lounge', 5000, 'voice')];

// ── People ────────────────────────────────────────────────────────────────────
// Current members (in the roster) and people who have since LEFT (not in the roster: before the
// fix they read "A former member"; now the history row carries who they are).
type Person = { uid: string; name: string; avatar: string | null; deco?: string | null; theme?: { primary: string; accent: string } | null };
const P: Record<string, Person> = {
    mira:  { uid: 'u-mira',  name: 'Mira',  avatar: 'img-mira' },
    jun:   { uid: 'u-jun',   name: 'Jun',   avatar: 'file-anim-gif', deco: 'lume-ring' },
    sana:  { uid: 'u-sana',  name: 'Sana',  avatar: 'img-sana' },
    okoye: { uid: 'u-okoye', name: 'Okoye', avatar: 'file-anim-webp', deco: 'aurora-ring', theme: { primary: '#7c3aed', accent: '#22d3ee' } },
    kenji: { uid: 'u-kenji', name: 'Kenji', avatar: 'file-static-png' },
    zara:  { uid: 'u-zara',  name: 'Zara',  avatar: null },
    marco: { uid: 'u-marco', name: 'marco_builds', avatar: 'img-marco', deco: 'pearl-string' },
    elena: { uid: 'u-elena', name: 'Elena', avatar: 'img-elena' },
};
const IN_ROSTER = ['mira', 'jun', 'okoye', 'kenji', 'zara'];
let n = 0;
const member = (p: Person | { uid: string; name: string; avatar: null }, status: string, role_ids: string[] = []) => ({
    user_id: p.uid, username: p.name, discriminator: 1000 + ++n, nickname: null, avatar_url: p.avatar,
    status, joined_at: '2026-01-01T00:00:00Z', muted_until: null, role_ids,
});
const members = [
    member({ uid: ME, name: 'Dawson', avatar: 'img-me' } as any, 'online', ['mods']),
    member(P.mira, 'online', ['mods']), member(P.jun, 'online', ['artists']), member(P.okoye, 'idle'),
    member(P.kenji, 'online'), member(P.zara, 'offline'),
];
const roles = [
    { role_id: 'ev', name: '@everyone', position: 0, is_everyone: true, hoisted: false, color: -1, permissions: DEFAULT_EVERYONE_PERMISSIONS.toString() },
    { role_id: 'mods', name: 'Moderators', position: 5, is_everyone: false, hoisted: true, color: 0x25e0c8, permissions: '0' },
    { role_id: 'artists', name: 'Artists', position: 3, is_everyone: false, hoisted: true, color: 0xa78bfa, permissions: '0' },
];
const reply = (config: any, data: any, status = 200) => Promise.resolve({ data, status, statusText: 'OK', headers: {}, config } as any);
axios.defaults.adapter = (config: any) => {
    const url = String(config.url ?? '').replace(/^.*\/v1/, '');
    const method = String(config.method ?? 'get').toLowerCase();
    if (/\/servers\/s1\/members$/.test(url)) return reply(config, members);
    if (/\/servers\/s1\/roles$/.test(url)) return reply(config, roles);
    if (/\/me\/permissions$/.test(url)) return reply(config, { permissions: ALL_PERMISSIONS.toString() });
    if (/\/overrides$/.test(url)) return reply(config, []);
    if (url.startsWith('/billing/status')) return reply(config, { subscription_status: 'active', effective_status: 'active', trial_ends_at: null, trial_extended: false, trial_days_left: 0, current_period_end: null, has_subscription: true, stripe_customer_id: 'cus_x', period_ends_in_days: 21, plan_amount: 250, plan_currency: 'usd', automatic_tax: false });
    if (url.startsWith('/auth/me')) return reply(config, { user_id: ME, username: 'Dawson', discriminator: 4821, display_name: 'Dawson' });
    if (url.startsWith('/friends/status/')) return reply(config, { status: 'none' });
    // The per-user lookup: a current server never needs it for these rows (the identity rides
    // on the row). ?lookup=429 makes it fail the way the old bug did, to prove the row still names them.
    if (/^\/auth\/users\//.test(url)) return q.get('lookup') === '429'
        ? Promise.reject(Object.assign(new Error('Too Many Requests'), { response: { status: 429, headers: {} }, config }))
        : reply(config, null);
    if (method !== 'get') return reply(config, { ok: true });
    return reply(config, []);
};
function installElectronStub() {
    const excluded = new Set(['secureKvOpen', 'secureKvSeal', 'getLocalMasterKeyStatus', 'then', 'bootThemeId', 'bootCustomTheme', 'saveFileAs']);
    (window as any).electronAPI = new Proxy({}, {
        get(_t, prop: string) {
            if (excluded.has(prop)) return undefined;
            if (prop === 'platform') return 'win32';
            if (/^on[A-Z]/.test(prop)) return () => () => {};
            return (..._args: unknown[]) => Promise.resolve(undefined);
        },
    });
}

// ── The feed, as the API serves it ─────────────────────────────────────────────
let rowN = 0;
const ids = [
    '44444444-4444-4444-8444-444444444441', '0b6d2c1e-6f3a-4c55-9a0e-2f1d8e7b3c10', '7f1c2a90-1e2b-4c3d-8e4f-5a6b7c8d9e01',
    'c3d4e5f6-0718-4293-a4b5-c6d7e8f90a1b', '9a8b7c6d-5e4f-4321-8fed-cba987654321', '1234abcd-5678-4ef0-9abc-def012345678',
    'deadbeef-0000-4000-8000-00000000c0de', 'f00dfeed-1111-4222-8333-444455556666', 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
    'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e', 'c0ffee00-1234-4abc-8def-0123456789ab',
];
const identity = (p: Person) => ({
    user_id: p.uid, username: p.name, discriminator: 4000 + p.name.length, avatar_url: p.avatar,
    avatar_decoration: p.deco ?? null, profile_theme: p.theme ?? null, cosmetic_options: null,
});
const sysRow = (event: 'member_join' | 'member_leave', who: Person | null, at: number) => {
    const id = ids[rowN++ % ids.length];
    return memberEventFromHistory('welcome', {
        id, kind: 'system', system_event: event,
        system_subject_user_id: who ? who.uid : null, system_actor_user_id: null,
        system_subject: who ? identity(who) : null, system_actor: null,
        created_at: new Date(at).toISOString(),
    } as any)!;
};
const msg = (id: string, p: Person | 'me', at: number, text: string) => {
    const uid = p === 'me' ? ME : p.uid;
    return {
        id, conversation_id: 'welcome', channel_id: 'welcome', sender_user_id: uid, sender_device_id: `d-${uid}`,
        sender_username: p === 'me' ? 'Dawson' : p.name, timestamp: new Date(at).toISOString(), content: { type: 'text', text },
    };
};
const WELCOME_FEED = [
    sysRow('member_join', P.mira, t(300)),
    msg('w1', 'me', t(298), 'Welcome Mira! Rules are pinned, intros go in #show-and-tell.'),
    sysRow('member_join', P.jun, t(240)),                 // animated GIF + decoration
    sysRow('member_join', P.okoye, t(200)),               // animated WebP + themed decoration
    msg('w2', P.okoye, t(198), 'hi all 👋 found you through the woodworking subreddit'),
    sysRow('member_leave', P.sana, t(150)),               // left: no longer in the roster
    sysRow('member_join', P.kenji, t(90)),                // static PNG file
    sysRow('member_join', P.zara, t(60)),                 // no avatar
    sysRow('member_join', P.marco, t(40)),                // since left, decoration
    sysRow('member_leave', P.marco, t(20)),
    sysRow('member_join', null, t(12)),                   // deleted account
    sysRow('member_leave', P.elena, t(5)),
];
const MIXED_FEED = [
    msg('x1', P.mira, t(120), 'Did anyone try the new finish on the walnut board?'),
    msg('x2', 'me', t(118), 'Yes! Two coats, it came out **great**.'),
    sysRow('member_join', P.jun, t(100)),
    msg('x3', P.jun, t(99), 'hey everyone, excited to be here'),
    msg('x4', P.mira, t(97), 'Welcome Jun!'),
    sysRow('member_leave', P.sana, t(60)),
    msg('x5', P.kenji, t(30), 'Posting my bench build in #show-and-tell tonight.'),
    sysRow('member_join', P.okoye, t(10)),
];
const FEED = feed === 'mixed' ? MIXED_FEED : WELCOME_FEED;

// ── Real avatar files (animated GIF / WebP, static PNG) ─────────────────────────
async function registerArt() {
    const files: Array<[string, string, string]> = [
        ['file-anim-gif', '/harness/welcome-rows-assets/anim-sunny.gif', 'image/gif'],
        ['file-anim-webp', '/harness/welcome-rows-assets/anim-plum.webp', 'image/webp'],
        ['file-static-png', '/harness/welcome-rows-assets/static-amber.png', 'image/png'],
    ];
    (window as any).__art = {};
    for (const [id, path, mime] of files) {
        const blob = await (await fetch(path)).blob();
        (window as any).__art[id] = { url: URL.createObjectURL(new Blob([blob], { type: mime })), mime };
    }
}

function paneWidths(W: number) {
    const max = Math.max(500, Math.round(W * 0.35));
    return { left: Math.max(200, Math.min(max, 0.18 * W)), right: Math.max(240, Math.min(max, 0.2 * W)) };
}

async function boot() {
    await registerArt();
    await secureLocalStore.hydrate().catch(() => {});
    secureLocalStore.setItem('cipherline_user_id', ME);
    try { await secureLocalStore.whenAccountReady(); } catch { /* */ }
    installElectronStub();
    const [{ ToastProvider }, { UpdateProvider }, { NotificationProvider }, { RailTrack }, { RailTile }, { TitleBarWordmark },
        { default: ChatPane }, { useRetentionPolicy }, { ServerChannelList }, { ServerContextPanel }] = await Promise.all([
        import('../src/contexts/ToastContext'), import('../src/contexts/UpdateContext'), import('../src/contexts/NotificationContext'),
        import('../src/components/rail/RailTrack'), import('../src/components/rail/RailTile'), import('../src/components/TitleBarWordmark'),
        import('../src/components/ChatPane'), import('../src/hooks/useRetentionPolicy'),
        import('../src/components/server/ServerChannelList'), import('../src/components/server/ServerContextPanel'),
    ]);
    const Rail: React.FC = () => (
        <nav className="shrink-0 app-rail" style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', borderRight: '1px solid var(--cl-border)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--cl-rail-gap, 16px)', minHeight: 0, paddingTop: 8 }}>
            <RailTrack scroll activeIndex={3}>
                <RailTile icon={<MessageSquare size={19} />} title="Direct messages" />
                <RailTile icon={<MessagesSquare size={19} />} title="Group chats" />
                <RailTile label="NG" title="Neon Guild" />
                <RailTile label={serverAbbreviation(SERVER_NAME)} title={SERVER_NAME} active />
                <RailTile icon={<Plus size={19} />} title="Add a server" accent />
            </RailTrack>
            <div style={{ flex: 1 }} />
            <RailTrack activeIndex={-1}>
                <RailTile icon={<Users size={19} />} title="Friends" />
                <RailTile icon={<SettingsIcon size={19} />} title="Settings" />
            </RailTrack>
            <div style={{ height: 12 }} />
        </nav>
    );
    const W = window.innerWidth;
    const { left: lw, right: rw } = paneWidths(W);
    const channel = { channel_id: 'welcome', name: 'welcome', topic: 'say hi!', server_id: 's1', my_permissions: ALL_PERMISSIONS.toString() };
    const Chat: React.FC = () => {
        const retention = useRetentionPolicy(ME);
        const [active, setActive] = useState('welcome');
        return (
            <div data-layout="drift" className="w-screen h-screen flex flex-col bg-cl-abyss text-white overflow-hidden font-sans relative">
                <div className="drag-region h-[34px] w-full shrink-0 flex items-center px-3 bg-cl-abyss"><TitleBarWordmark /></div>
                <div className="flex flex-1 overflow-hidden app-mainrow">
                    <Rail />
                    {panels && (
                        <div className="select-none app-pane2" style={{ width: lw, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                            <aside className="view-enter app-pane2-sheet w-full h-full bg-cl-deep flex flex-col rounded-l-2xl border-l border-white/[0.04] shadow-xl relative" style={{ overflow: 'hidden' }}>
                                <ServerChannelList
                                    server={SERVER} channels={CHANNELS} categories={[]} dividers={[]} loading={false}
                                    activeChannelId={active} onSelectChannel={(c) => setActive(c.channel_id)}
                                    token={null} userId={ME} myPermissions={ALL_PERMISSIONS}
                                    unreadCounts={{ general: 3 }} mentionCounts={{}} serverNotifMode="all"
                                />
                            </aside>
                        </div>
                    )}
                    {panels && <div className="app-div1" style={{ width: 10, flexShrink: 0 }}><div className="w-full h-full" /></div>}
                    <div className="app-pane3" style={{ flex: 1, minWidth: 280, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderTopRightRadius: '1rem' }}>
                        <main className="app-pane3-sheet w-full h-full bg-cl-abyss flex flex-col relative" style={{ overflow: 'hidden', flex: 1, minHeight: 0 }}>
                            <ChatPane
                                bundleReady
                                activeChat={{ id: 'welcome' }}
                                activeChannel={channel}
                                serverChannels={CHANNELS}
                                serverCategories={[]}
                                onNavigateToChannel={noop}
                                messages={FEED as any}
                                messagesFetching={false}
                                onMessageSent={noop} onChannelMessageSent={noop} onPatchSentMessage={noop}
                                typingUsers={new Set<string>()} sendTypingEvent={noop}
                                readReceipts={{}} sendReadReceipt={noop} showReadReceipts
                                activeCall={null} onCallChange={noop}
                                retention={retention as any}
                                friendStatuses={{}}
                                serverSavedIds={[]} pinnedMsgIds={[]} onPinMessage={noop} onUnpinMessage={noop}
                                onServerSaveMessage={noop} onServerUnsaveMessage={noop}
                                pinnedSidebarExpanded={false} onTogglePinnedSidebar={noop} channelSearchOpen={false}
                                onOpenPinnedCallOverlay={noop} pinnedSearchQuery="" onOpenProfile={noop}
                                avatarUpdatedEvent={null}
                                memberRoleColors={{ 'u-mira': '#25e0c8', 'u-jun': '#a78bfa', [ME]: '#25e0c8' }}
                                serverMemberNicknames={{}}
                                convType="server"
                                servers={[{ id: 's1', server_id: 's1', name: SERVER_NAME, owner_id: ME, icon_url: null, message_styles: 'on' }] as any}
                                onInviteJoin={noop} onInviteCodeClick={noop}
                                channelPermissions={ALL_PERMISSIONS}
                                channelKeyMissing={false} channelKeyCoolingOff={false}
                                historyStart
                                myUserId={ME}
                                onReport={noop}
                            />
                        </main>
                    </div>
                    {panels && <div className="app-div1" style={{ width: 10, flexShrink: 0 }}><div className="w-full h-full" /></div>}
                    {panels && (
                        <div className="app-pane4" style={{ width: rw, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                            <aside className="app-pane4-sheet w-full h-full bg-cl-deep flex flex-col rounded-r-2xl relative" style={{ overflowY: 'auto' }}>
                                <ServerContextPanel
                                    server={SERVER} channel={CHANNELS[0]} token="harness" userId={ME}
                                    myPermissions={DEFAULT_EVERYONE_PERMISSIONS}
                                    allChannels={CHANNELS.filter(c => c.kind === 'text')} categories={NONE} dividers={NONE}
                                    voiceParticipants={EMPTY} friendStatuses={EMPTY} presenceAuthoritative={false}
                                    myStatus="online" myCurrentGame={null}
                                    globalFriends={null} conversations={NONE} sentFriendRequests={SET} setSentFriendRequests={noop}
                                    huddleCalls={EMPTY} searchableMessages={NONE} channelPermissionsMap={EMPTY}
                                    onOpenProfile={noop} onStartChat={noop} onOpenDMWithUser={async () => {}} onStartCall={noop} onBlock={noop}
                                />
                            </aside>
                        </div>
                    )}
                </div>
            </div>
        );
    };
    // Click check (welcome-rows-click.mjs): record every profile open the chat makes, and show a chip where it would open.
    const opens: Array<{ userId: string; anchor?: { x: number; y: number }; serverId?: string }> = [];
    (window as any).__profileOpens = opens;
    const ProfileProbe: React.FC<{ children: React.ReactNode }> = ({ children }) => {
        const [last, setLast] = useState<{ userId: string; x: number; y: number } | null>(null);
        const open = React.useCallback((userId: string, anchor?: { x: number; y: number }, roleCtx?: { serverId?: string }) => {
            opens.push({ userId, anchor, serverId: roleCtx?.serverId });
            setLast({ userId, x: anchor?.x ?? 0, y: anchor?.y ?? 0 });
        }, []);
        return (
            <ProfileOpenContext.Provider value={open}>
                {children}
                {last && (
                    <div data-profile-probe style={{ position: 'fixed', left: last.x + 12, top: last.y - 14, zIndex: 9999, padding: '6px 10px', borderRadius: 10, background: 'var(--cl-raise)', border: '1px solid var(--cl-border)', color: 'var(--cl-text)', font: '700 13px Nunito', pointerEvents: 'none' }}>
                        Profile opened: {last.userId}
                    </div>
                )}
            </ProfileOpenContext.Provider>
        );
    };
    createRoot(document.getElementById('root')!).render(
        <ToastProvider><UpdateProvider><NotificationProvider><ProfileProbe><Chat /></ProfileProbe></NotificationProvider></UpdateProvider></ToastProvider>,
    );
    (window as any).__ready = true;
}
boot();
