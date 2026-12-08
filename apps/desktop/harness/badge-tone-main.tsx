/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import React, { useState } from 'react';
import axios from 'axios';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/layout-drift.css';
import '../src/utils/clPhysics';
import { loadWebFonts } from '../src/utils/webFonts';
import { secureLocalStore } from '../src/utils/secureLocalStore';
import { applyLanguage } from '../src/i18n/load';
import { serverRailBadgeStates, serverChannelBadges, effectiveChannelMode, type NotifMode } from '../src/utils/unreadBadges';

/**
 * Badge tone harness (owner rule 2026-12-05: grey = new messages, red = what
 * would ping you). Two scenes, both REAL components with stubbed data:
 *   ?scene=home      HomePanel: pills on Pick back up / What you missed / pins,
 *                    fed exactly like Dashboard feeds them (serverRailBadgeStates
 *                    per channel level, a per-conversation mode).
 *   ?scene=channels  ServerChannelList in an app-shaped frame (rail + list +
 *                    chat pane): row badges by each channel's own level, and the
 *                    right-click "Notifications" submenu. window.__levels() →
 *                    the channel levels picked so far.
 */
loadWebFonts();

const reply = (config: any, data: any, status = 200) => ({ data, status, statusText: 'OK', headers: {}, config });
axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    if (url.startsWith('/billing/status')) return reply(config, { subscription_status: 'active', effective_status: 'active', has_subscription: true });
    if (url.startsWith('/auth/me')) return reply(config, { user_id: 'u-me', username: 'Dawson', discriminator: 4821, display_name: 'Dawson' });
    return reply(config, Array.isArray(config.data) ? [] : {});
};
(window as any).electronAPI = new Proxy({}, {
    get(_t, prop: string) {
        if (['secureKvOpen', 'secureKvSeal', 'getLocalMasterKeyStatus', 'then'].includes(prop)) return undefined;
        if (prop === 'platform') return 'win32';
        if (/^on[A-Z]/.test(prop)) return () => () => {};
        return () => Promise.resolve(undefined);
    },
});

const NOW = Date.now();
const MIN = 60_000;
const scene = new URLSearchParams(location.search).get('scene') ?? 'home';
const lang = new URLSearchParams(location.search).get('lang');
const noop = () => {};

// ── Home ──────────────────────────────────────────────────────────────────────
// Mira named you (red 1) · Ada pings (counted 5) · Weekend crew is @mentions only
// (grey dot) · Jonas is muted (nothing, and not in What you missed).
// Neon Guild: a channel on "all" (counted) · Design Team: server on all, its only
// unread channel set to @mentions only (grey dot) · Quiet Club: server set to
// nothing (nothing — the raw total used to show a 7).
const conversations = [
    { conversation_id: 'c1', type: 'dm', title: 'Mira', other_user_id: 'user-mira', avatar_url: null, updated_at: new Date(NOW - 4 * MIN).toISOString() },
    { conversation_id: 'c2', type: 'group', title: 'Weekend crew', avatar_url: null, updated_at: new Date(NOW - 20 * MIN).toISOString() },
    { conversation_id: 'c3', type: 'dm', title: 'Jonas', other_user_id: 'user-jonas', avatar_url: null, updated_at: new Date(NOW - 9 * MIN).toISOString() },
    { conversation_id: 'c4', type: 'dm', title: 'Ada', other_user_id: 'user-ada', avatar_url: null, updated_at: new Date(NOW - 30 * MIN).toISOString() },
];
const convModes: Record<string, NotifMode> = { c2: 'mentions', c3: 'none' };
const unreadCounts = { c1: 3, c2: 4, c3: 2, c4: 5 };
const mentionCounts = { c1: 1 };
const servers = [
    { server_id: 'S1', name: 'Neon Guild', role: 'owner' },
    { server_id: 'S2', name: 'Design Team', role: 'member' },
    { server_id: 'S3', name: 'Quiet Club', role: 'member' },
];
const channelServer: Record<string, string> = { n1: 'S1', n2: 'S1', d1: 'S2', q1: 'S3' };
const serverChannels = {
    S1: [{ channel_id: 'n1', name: 'raid-planning', kind: 'text', server_id: 'S1' }, { channel_id: 'n2', name: 'loot', kind: 'text', server_id: 'S1' }],
    S2: [{ channel_id: 'd1', name: 'crit', kind: 'text', server_id: 'S2' }],
    S3: [{ channel_id: 'q1', name: 'lounge', kind: 'text', server_id: 'S3' }],
};
const channelUnread = { n1: 4, n2: 2, d1: 3, q1: 7 };
const channelPrefs: Record<string, NotifMode> = { d1: 'mentions' };
const serverModes: Record<string, NotifMode> = { S1: 'mentions', S3: 'none' };
// n1 on "all" inside an @mentions-only server → the server still pings.
channelPrefs.n1 = 'all';
const serverTileBadges = serverRailBadgeStates(channelUnread, {}, id => channelServer[id],
    id => effectiveChannelMode(id, channelPrefs, cid => channelServer[cid], sid => serverModes[sid]));
const serverBadges = serverChannelBadges(channelUnread, {}, id => channelServer[id]).byServer;

async function bootHome() {
    await secureLocalStore.hydrate();
    const [{ ToastProvider }, { UpdateProvider }, { NotificationProvider }, { SubscriptionProvider }, { HomePanel }] = await Promise.all([
        import('../src/contexts/ToastContext'), import('../src/contexts/UpdateContext'),
        import('../src/contexts/NotificationContext'), import('../src/contexts/SubscriptionContext'),
        import('../src/components/HomePanel'),
    ]);
    createRoot(document.getElementById('root')!).render(
        <ToastProvider><UpdateProvider><NotificationProvider><SubscriptionProvider>
            <div data-layout="drift" className="w-screen h-screen flex bg-cl-abyss text-white overflow-hidden font-sans">
                <div style={{ width: 72, flex: '0 0 72px', background: 'var(--cl-abyss)', borderRight: '1px solid var(--cl-border)' }} />
                <div className="app-pane-solo" style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, height: '100%', overflow: 'hidden' }}>
                    <HomePanel
                        userId="u-me" displayName="Dawson" token="harness-token"
                        conversations={conversations}
                        unreadCounts={unreadCounts} mentionCounts={mentionCounts}
                        lastActivityAt={{ c1: NOW - 4 * MIN, c2: NOW - 20 * MIN, c3: NOW - 9 * MIN, c4: NOW - 30 * MIN }}
                        presence={{}}
                        friends={{ accepted: [] }}
                        servers={servers as any} serverChannels={serverChannels as any}
                        voiceParticipants={{}} huddleCalls={{}}
                        serverBadges={serverBadges}
                        serverTileBadges={serverTileBadges}
                        conversationMode={(id: string) => convModes[id] ?? 'all'}
                        serverLastActivityAt={{ S1: NOW - 2 * MIN, S2: NOW - 6 * MIN, S3: NOW - 7 * MIN }}
                        pinnedItems={[{ type: 'conversation', id: 'c2' }, { type: 'conversation', id: 'c3' }, { type: 'conversation', id: 'c1' }]}
                        friendStatuses={{}}
                        onSelectConversation={noop} onJoinVoiceChannel={noop} onJoinHuddleCall={noop}
                        onPin={noop} onUnpin={noop} onOpenStorage={noop} onReorderPins={noop}
                    />
                </div>
            </div>
        </SubscriptionProvider></NotificationProvider></UpdateProvider></ToastProvider>,
    );
    (window as any).__booted = true;
}

// ── Channels ──────────────────────────────────────────────────────────────────
const SERVER = {
    server_id: 's1', name: 'Maker Collective', description: null, icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: 'owner', created_at: '',
};
const mk = (id: string, position: number) => ({
    channel_id: id, server_id: 's1', kind: 'text', name: id, topic: null, icon_emoji: null, icon_name: null,
    position, parent_category_id: null, active_call_session_id: null, member_limit: null, max_calls: null,
});
const NAMES = ['welcome', 'announcements', 'general', 'print-help', 'showcase', 'origami', 'bookbinding', 'woodshop',
    'electronics', 'sewing', 'pottery', 'off-topic', 'memes', 'feedback', 'a-very-long-channel-name-that-has-to-truncate'];
const CHANNELS = NAMES.map((n, i) => mk(n, i));

async function bootChannels() {
    await secureLocalStore.hydrate();
    if (lang) await applyLanguage(lang);
    const [{ ToastProvider }, { ServerChannelList }] = await Promise.all([
        import('../src/contexts/ToastContext'), import('../src/components/server/ServerChannelList'),
    ]);
    const Frame: React.FC = () => {
        // general: own @mentions only → grey dot · print-help: inherits "all" → counted ·
        // showcase: own "all" · bookbinding: a mention → red · the last channel: @mentions only.
        const [levels, setLevels] = useState<Record<string, NotifMode>>({ general: 'mentions', showcase: 'all', [NAMES[14]]: 'mentions' });
        (window as any).__levels = () => levels;
        return (
            <div data-layout="drift" className="w-screen h-screen flex bg-cl-abyss text-white overflow-hidden font-sans">
                <div style={{ width: 72, flex: '0 0 72px', background: 'var(--cl-abyss)', borderRight: '1px solid var(--cl-border)' }} />
                <div style={{ width: 240, flex: '0 0 240px', height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--cl-deep)', borderRight: '1px solid var(--cl-border)' }}>
                    <ServerChannelList
                        server={SERVER as any}
                        channels={CHANNELS as any}
                        categories={[]}
                        loading={false}
                        activeChannelId={null}
                        onSelectChannel={noop}
                        token={null}
                        userId={null}
                        unreadCounts={{ general: 3, 'print-help': 12, showcase: 2, bookbinding: 1, [NAMES[14]]: 4, 'off-topic': 6 }}
                        mentionCounts={{ bookbinding: 1 }}
                        serverNotifMode="all"
                        channelNotifPrefs={levels}
                        onSetChannelNotif={(id, mode) => setLevels(prev => {
                            const next = { ...prev };
                            if (mode) next[id] = mode; else delete next[id];
                            return next;
                        })}
                        onMarkChannelRead={noop}
                    />
                </div>
                <div style={{ flex: 1, minWidth: 0, background: 'var(--cl-abyss)' }} />
            </div>
        );
    };
    createRoot(document.getElementById('root')!).render(<ToastProvider><Frame /></ToastProvider>);
    (window as any).__booted = true;
}

void (scene === 'channels' ? bootChannels() : bootHome());
