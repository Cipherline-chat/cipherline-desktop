/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
import { MessageSquare, MessagesSquare, Plus, Users, Compass, Settings as SettingsIcon } from 'lucide-react';
import '../../src/utils/clPhysics';
import '../../src/index.css';
import '../../src/styles/cl-kit.css';
import '../../src/styles/modstate.css';
import '../../src/styles/cl-kit-fallback.css';
import '../../src/styles/cl-kit-ext.css';
import '../../src/styles/theme-light-kit.css';
import '../../src/styles/layout-drift.css';
import '../../src/styles/night-dive.css';
import '../../src/styles/brand-fonts.css';
import '../../src/styles/theme-light.css';
import '../../src/styles/i18n.css';
import { secureLocalStore } from '../../src/utils/secureLocalStore';
import * as engine from '../../src/theme/engine';
import * as themes from '../../src/theme/themes';
import { listeningStore } from '../../src/utils/integrations/listening';
import { ME, NOW, ago, iso, world, CALLS, FRESH, LISTINGS } from './world';

/**
 * Home dashboard concepts (2026-12-12). Mockups only: nothing here ships.
 *   ?concept=current|a|b|c   the real HomePanel, or concept A (Live), B (Places), C (Today)
 *   &theme=dark|light        &fresh=1 a brand-new account (no friends, servers or chats)
 *   &caption=win             the Windows caption buttons (Electron on Windows and Cipherline Next both draw them)
 */
const q = new URLSearchParams(location.search);
const concept = q.get('concept') ?? 'current';
const themeParam = q.get('theme') ?? 'dark';
{
    const setPref = (engine as any).setThemePreference as undefined | ((p: string, host: object) => Promise<void>);
    if (setPref) void setPref(themeParam, {});
    else engine.applyTheme(themes.resolveTheme(themeParam));
}
const noop = () => {};

const reply = (config: any, data: any, status = 200) => Promise.resolve({ data, status, statusText: 'OK', headers: {}, config } as any);
axios.defaults.adapter = (config: any) => {
    const url = String(config.url ?? '').replace(/^.*\/v1/, '');
    if (url.startsWith('/billing/status')) return reply(config, { subscription_status: 'active', effective_status: 'active', has_subscription: true });
    if (url.startsWith('/auth/me')) return reply(config, { user_id: ME, username: 'Dawson', discriminator: 4821, display_name: 'Dawson' });
    if (/\/discovery\/servers(\?|$)/.test(url)) return reply(config, { items: LISTINGS.map(l => ({ language: 'en', featured: false, ...l })), featured: [], total: LISTINGS.length });
    if (url.includes('/discovery/meta')) return reply(config, { visible: true, preview: true, languages: [], report_types: [], categories: [['gaming', 'Gaming'], ['technology', 'Technology'], ['music', 'Music'], ['art', 'Art'], ['education', 'Education']].map(([id, label]) => ({ id, label })) });
    return reply(config, []);
};
(window as any).electronAPI = new Proxy({}, {
    get(_t, prop: string) {
        if (['secureKvOpen', 'secureKvSeal', 'getLocalMasterKeyStatus', 'then', 'bootThemeId', 'bootCustomTheme'].includes(prop)) return undefined;
        if (prop === 'platform') return 'win32';
        if (/^on[A-Z]/.test(prop)) return () => () => {};
        return () => Promise.resolve(undefined);
    },
});

import { friendStatuses, presence, serverChannels, voiceParticipants, huddleCalls } from './props';

async function boot() {
    await secureLocalStore.hydrate().catch(() => {});
    secureLocalStore.setItem('cipherline_user_id', ME);
    try { await secureLocalStore.whenAccountReady(); } catch { /* */ }
    const [{ ToastProvider }, { UpdateProvider }, { NotificationProvider }, { RailTrack }, { RailTile }, { TitleBarWordmark }, { ServerIcon }, { RailBadge }] = await Promise.all([
        import('../../src/contexts/ToastContext'), import('../../src/contexts/UpdateContext'), import('../../src/contexts/NotificationContext'),
        import('../../src/components/rail/RailTrack'), import('../../src/components/rail/RailTile'), import('../../src/components/TitleBarWordmark'),
        import('../../src/components/server/ServerIcon'), import('../../src/components/RailBadge'),
    ]);
    const Caption: React.FC = () => (
        <div aria-hidden="true" style={{ position: 'fixed', top: 0, right: 0, height: 34, width: 138, display: 'flex', zIndex: 10001, color: 'var(--cl-muted)' }}>
            {['—', '☐', '✕'].map((g) => <span key={g} style={{ width: 46, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12 }}>{g}</span>)}
        </div>
    );
    const dmUnread = world.convs.filter(c => c.type === 'dm').reduce((n, c) => n + c.unread, 0);
    const grpUnread = world.convs.filter(c => c.type === 'group').reduce((n, c) => n + c.unread, 0);
    // The rail as on claude/discover-rail-home-panel: Discover (compass) right after the + tile.
    const Rail: React.FC = () => (
        <nav className="shrink-0 app-rail" style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', borderRight: '1px solid var(--cl-border)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--cl-rail-gap, 16px)', minHeight: 0, paddingTop: 8 }}>
            <RailTrack scroll activeIndex={-1}>
                <RailTile icon={<MessageSquare size={19} />} title="Direct messages" badge={dmUnread ? { count: dmUnread, tone: 'alert' } as any : null} />
                <RailTile icon={<MessagesSquare size={19} />} title="Group chats" badge={grpUnread ? { count: grpUnread, tone: 'alert' } as any : null} />
                {world.servers.map(s => (
                    <div key={s.server_id} className="relative" style={{ width: 44, height: 44 }}>
                        <button style={{ position: 'relative', zIndex: 1, width: 44, height: 44, border: 'none', background: 'none', borderRadius: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}>
                            <ServerIcon serverId={s.server_id} name={s.name} attachmentId={s.icon} keyB64={null} nonceB64={null} token="t"
                                className="w-10 h-10 text-sm rounded-[10px] object-cover ring-1 ring-white/[0.08] cl-rail-tile-ring" />
                        </button>
                        <RailBadge badge={s.mentions ? { count: s.mentions, tone: 'alert' } : s.unread ? { count: s.unread, tone: 'quiet' } : null} className="z-10 pointer-events-none" />
                    </div>
                ))}
                <RailTile icon={<Plus size={18} />} title="Create or Join Server" accent />
                <RailTile icon={<Compass size={19} />} title="Discover" />
            </RailTrack>
            <div style={{ flex: 1 }} />
            <RailTrack activeIndex={-1}>
                <RailTile icon={<Users size={19} />} title="Friends" />
                <RailTile icon={<SettingsIcon size={19} />} title="Settings" />
            </RailTrack>
            <div style={{ height: 12 }} />
        </nav>
    );
    const Shell: React.FC<{ children: React.ReactNode }> = ({ children }) => (
        <div data-layout="drift" className="w-screen h-screen flex flex-col bg-cl-abyss text-white overflow-hidden font-sans relative">
            <div className="drag-region h-[34px] w-full shrink-0 flex items-center px-3 bg-cl-abyss"><TitleBarWordmark />{q.get('caption') === 'win' && <Caption />}</div>
            <div className="flex flex-1 overflow-hidden app-mainrow">
                <Rail />
                {children}
            </div>
        </div>
    );

    let body: React.ReactNode;
    if (concept === 'current') {
        const { HomePanel } = await import('../../src/components/HomePanel');
        if (q.get('backup') !== '1') secureLocalStore.setItem(`cipherline_home_backup_muted_${ME}`, '1');
        body = (
            <div className="view-enter app-pane-solo" style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, height: '100%', overflow: 'hidden' }}>
                <HomePanel
                    userId={ME} displayName="Dawson" token="harness-token"
                    conversations={world.convs.map(c => ({ ...c, last_message_at: iso(c.last), updated_at: iso(c.last) })) as any}
                    unreadCounts={Object.fromEntries(world.convs.map(c => [c.conversation_id, c.unread]))}
                    mentionCounts={Object.fromEntries(world.convs.map(c => [c.conversation_id, c.mentions]))}
                    lastActivityAt={Object.fromEntries(world.convs.map(c => [c.conversation_id, c.last]))}
                    presence={presence}
                    friends={{ accepted: world.friends.map(f => ({ user_id: f.user_id, username: f.username, display_name: f.display_name, avatar_url: f.avatar_url })) } as any}
                    servers={world.servers.map(s => ({ server_id: s.server_id, name: s.name, role: s.role, icon_attachment: s.icon, icon_key_b64: null, icon_nonce_b64: null })) as any}
                    serverChannels={serverChannels as any}
                    voiceParticipants={voiceParticipants} huddleCalls={huddleCalls as any}
                    voiceUserNames={{ 'u-mira': 'Mira', 'u-jun': 'Jun', 'p-kit': 'Kit', 'p-quinn': 'Quinn' }}
                    voiceUserAvatarIds={{ 'u-mira': 'img-mira', 'u-jun': 'img-jun' }}
                    serverBadges={Object.fromEntries(world.servers.map(s => [s.server_id, { unread: s.unread, mentions: s.mentions }])) as any}
                    serverLastActivityAt={Object.fromEntries(world.servers.map(s => [s.server_id, s.last]))}
                    pinnedItems={FRESH ? [] : [{ type: 'server', serverId: 'S-neon' }, { type: 'conversation', id: 'c-crew' }] as any}
                    friendStatuses={friendStatuses}
                    localCallSession={{ voiceChannelId: null, huddleCallId: null }} inAnyCall={false}
                    canPlayGame={() => 'ok' as any} onPlayGame={noop}
                    onSelectConversation={noop} onJoinVoiceChannel={noop} onJoinHuddleCall={noop} onSelectServer={noop}
                    onPin={noop} onUnpin={noop} onOpenStorage={noop}
                    callsKnown discoveryVisible onOpenDiscover={noop} onOpenFriends={noop} onCreateServer={noop}
                    onCopyInviteLink={async () => true}
                />
            </div>
        );
    } else {
        const { ConceptHome } = await import('./concepts');
        body = <ConceptHome concept={concept} />;
    }
    createRoot(document.getElementById('root')!).render(
        <ToastProvider><UpdateProvider><NotificationProvider>
            <Shell>{body}</Shell>
        </NotificationProvider></UpdateProvider></ToastProvider>,
    );
    (window as any).__booted = true;
}
void boot();
void CALLS;
