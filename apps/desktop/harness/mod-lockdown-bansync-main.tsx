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
import '../src/styles/modstate.css';
import { loadWebFonts } from '../src/utils/webFonts';
import * as engine from '../src/theme/engine';
import React from 'react';
import axios from 'axios';
import { LockdownSheet, LiftLockdownSheet } from '../src/components/server/lockdown/LockdownSheet';
import { LockdownStripView } from '../src/components/server/lockdown/LockdownStrip';
import { RaidAlertCard } from '../src/components/server/lockdown/LockdownDialogHost';
import { BanSyncPage } from '../src/components/server/safety/BanSyncPage';
import { ComposerStateBar } from '../src/components/modstate/MemberStateViews';

/**
 * Lockdown upgrade + ban sync QA harness. The REAL components over a tiny stateful stub API.
 *   ?d=lockdown|lift|banner|bansync|raid
 *   &s=default|chatonly|joinsonly|unavailable|partial     (lockdown / lift)
 *   &s=mod|member                                          (banner)
 *   &s=default|off|empty|readonly                          (bansync)
 *   &theme=dark|light
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'lockdown';
const s = q.get('s') ?? 'default';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1);
const ROLES = [
    { role_id: uid(21), name: 'Admins', position: 30, moderation: true, administrator: true },
    { role_id: uid(22), name: 'Moderators', position: 20, moderation: true, administrator: false },
    { role_id: uid(23), name: 'Helpers', position: 15, moderation: true, administrator: false },
    { role_id: uid(24), name: 'Event hosts', position: 10, moderation: false, administrator: false },
    { role_id: uid(25), name: 'Regulars of the long-running Thursday tabletop campaign', position: 5, moderation: false, administrator: false },
];
const DEFAULT_EXEMPT = [uid(21), uid(22), uid(23)];
const can = s === 'chatonly' ? { joins: false, chat: true, remember: false, auto: false } : s === 'joinsonly' ? { joins: true, chat: false, remember: true, auto: false } : { joins: true, chat: true, remember: true, auto: true };
const preview = (body: any) => {
    const scope = body.scope ?? (s === 'chatonly' ? 'chat' : s === 'joinsonly' ? 'joins' : 'both');
    const exempt = body.exempt_role_ids ?? DEFAULT_EXEMPT;
    const wantChat = scope !== 'joins';
    return {
        preset: { scope: 'both', exempt_role_ids: null, duration_minutes: null, auto_on_raid: false, join_mode: 'queue', quarantine_recent: true, slowmode_seconds: 30 },
        can,
        parts: { joins: { requested: scope !== 'chat', allowed: can.joins }, chat: { requested: wantChat, allowed: can.chat, available: s !== 'unavailable' } },
        exempt: { role_ids: exempt, default_role_ids: DEFAULT_EXEMPT, roles: ROLES },
        admins: [{ role_id: uid(21), name: 'Admins' }],
        chat: wantChat && can.chat && s !== 'unavailable' ? {
            channels_total: 14,
            locked: ['general', 'lfg', 'memes', 'clips', 'tabletop', 'off-topic', 'art', 'music', 'pets', 'food', 'help'].map((n, i) => ({ channel_id: uid(100 + i), name: n })),
            skipped: [{ channel_id: uid(130), name: 'staff-announcements', reason: 'no_permission' }, { channel_id: uid(131), name: 'events', reason: 'channel_locked' }],
            locked_out: exempt.includes(uid(23)) ? [{ channel_id: uid(132), channel_name: 'rules-and-info', role_id: uid(23), role_name: 'Helpers', what: ['send messages'] }] : [],
            member_allows: [],
            exempt_allows: 22, stripped_role_allows: 1,
        } : null,
        lockdown_active: false,
    };
};
const ACCOUNTS = [
    { user_id: uid(201), username: 'free_nitro_drop', discriminator: '4821', account_age: 'under_1_day', member_here: true, moderator_here: false, latest_ban_at: ago(40),
        sources: [{ server_id: uid(301), server_name: 'Pixel Pals', banned_at: ago(40), banned_by: 'Okoye', reason: 'Scam links in #general' }, { server_id: uid(302), server_name: 'Retro Arcade', banned_at: ago(95), banned_by: 'Automatic', reason: null }] },
    { user_id: uid(202), username: 'xX_raider_Xx', discriminator: '0007', account_age: 'under_1_week', member_here: false, moderator_here: false, latest_ban_at: ago(70),
        sources: [{ server_id: uid(301), server_name: 'Pixel Pals', banned_at: ago(70), banned_by: 'Mira', reason: 'Raid, spammed every channel' }] },
    { user_id: uid(203), username: 'mira_helps', discriminator: '1180', account_age: 'over_1_year', member_here: true, moderator_here: true, latest_ban_at: ago(300),
        sources: [{ server_id: uid(302), server_name: 'Retro Arcade', banned_at: ago(300), banned_by: 'Jun', reason: null }] },
    { user_id: uid(204), username: 'support_desk_official_help_center', discriminator: '9999', account_age: 'under_1_month', member_here: false, moderator_here: false, latest_ban_at: ago(600),
        sources: [{ server_id: uid(301), server_name: 'Pixel Pals', banned_at: ago(600), banned_by: 'Okoye', reason: 'Impersonating staff' }] },
];
let banSync: any = {
    enabled: s !== 'off', share_reasons: true, can_toggle: s !== 'readonly', window: '24h', sources_checked: s === 'empty' ? 0 : 3, already_banned_here: s === 'empty' ? 0 : 1,
    accounts: s === 'empty' ? [] : ACCOUNTS, suggest: s === 'empty' ? null : { server_id: uid(301), server_name: 'Pixel Pals', count: 3 },
};

axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    const body = config.data ? JSON.parse(config.data) : {};
    ((window as any).__http ||= []).push([m, url, config.data ?? null]);
    await wait(30);
    if (/\/lockdown\/preview$/.test(url)) return ok(preview(body));
    if (/\/lockdown$/.test(url) && m === 'post') return ok({ ok: true, active: true, scope: { joins: body.scope !== 'chat', chat: body.scope !== 'joins' }, chat: { locked: 11, skipped: [], locked_out: [] }, skipped_parts: [] });
    if (/\/lockdown$/.test(url) && m === 'delete') {
        return ok(s === 'partial'
            ? { ok: true, active: true, partial: true, restored_channels: 10, remaining: { joins: false, chat_channels: [{ channel_id: uid(130), name: 'staff-announcements' }] } }
            : { ok: true, active: false, partial: false, restored_channels: 11, remaining: { joins: false, chat_channels: [] } });
    }
    if (/\/ban-sync$/.test(url)) return ok({ ...banSync, window: config.params?.window ?? '24h' });
    if (/\/ban-sync\/pre-ban$/.test(url)) return ok({ ok: true, banned: body.user_ids.length, results: body.user_ids.map((u: string) => ({ user_id: u, status: 'banned' })) });
    if (/\/safety$/.test(url) && m === 'put') { if (body.settings?.ban_sync) banSync = { ...banSync, ...body.settings.ban_sync }; return ok({}); }
    return ok({});
};

const hold = (name: string) => () => { ((window as any).__calls ||= []).push(name); };
const NavItem = ({ label, on }: { label: string; on?: boolean }) => (
    <div style={{ padding: '8px 12px', borderRadius: 10, fontSize: 14, fontWeight: 700, color: on ? 'var(--cl-lume-text)' : 'var(--cl-muted)', background: on ? 'var(--cl-lume-tint)' : 'none' }}>{label}</div>
);
// The Server Settings chrome (header, sidebar, scroll pane, the tab body's padding).
const SettingsFrame = ({ children, title }: { children: React.ReactNode; title: string }) => (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--cl-abyss)', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif' }}>
        <div style={{ height: 64, flex: 'none', display: 'flex', alignItems: 'center', padding: '0 24px', borderBottom: '1px solid var(--cl-border)', fontWeight: 800 }}>Game night <span style={{ marginLeft: 8, opacity: .6, fontWeight: 600, fontSize: 12 }}>SERVER SETTINGS</span></div>
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
            <div style={{ width: 224, flex: 'none', borderRight: '1px solid var(--cl-border)', padding: 10, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <NavItem label="Overview" /><NavItem label="Members" /><NavItem label="Roles" /><NavItem label="Safety" on /><NavItem label="Moderation" /><NavItem label="Audit log" />
            </div>
            <div className="custom-scrollbar" style={{ flex: 1, minWidth: 0, overflowY: 'auto' }} data-testid="pane">
                <div className="px-10 py-8 max-w-5xl mx-auto"><div className="ms-root"><h2 style={{ fontFamily: 'Fredoka, sans-serif', fontSize: 22, margin: '0 0 16px' }}>{title}</h2>{children}</div></div>
            </div>
        </div>
    </div>
);
// The app's chat layout at full width: rail, channel list, chat, member list (the chat is ~450 px at 1000x720).
const ChatFrame = ({ children, composer }: { children: React.ReactNode; composer: React.ReactNode }) => (
    <div style={{ height: '100vh', display: 'flex', background: 'var(--cl-abyss)', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif' }}>
        <div style={{ width: 72, flex: 'none', borderRight: '1px solid var(--cl-border)' }} />
        <div style={{ width: 240, flex: 'none', borderRight: '1px solid var(--cl-border)', padding: 12, display: 'grid', alignContent: 'start', gap: 4 }}>
            {['general', 'lfg', 'memes', 'clips', 'tabletop'].map((c, i) => <div key={c} style={{ padding: '6px 10px', borderRadius: 8, fontWeight: 700, color: i === 0 ? 'var(--cl-text)' : 'var(--cl-muted)', background: i === 0 ? 'var(--cl-overlay-hover)' : 'none' }}># {c}</div>)}
        </div>
        <div className="ms-root" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }} data-testid="pane">
            <div style={{ height: 52, flex: 'none', display: 'flex', alignItems: 'center', padding: '0 16px', borderBottom: '1px solid var(--cl-border)', fontWeight: 800 }}># general</div>
            {children}
            <div style={{ flex: 1, minHeight: 0, padding: 16, display: 'grid', alignContent: 'end', gap: 12 }}>
                {[['Okoye', 'Heads up, a raid is hitting a couple of servers tonight.'], ['Mira', 'Locking down for a bit, back soon!'], ['Jun', 'Thanks mods']].map(([n, t]) => <div key={n}><div style={{ fontWeight: 800 }}>{n}</div><div style={{ color: 'var(--cl-muted)' }}>{t}</div></div>)}
            </div>
            <div style={{ flex: 'none', padding: '0 12px 12px' }}>{composer}</div>
        </div>
        <div style={{ width: 240, flex: 'none', borderLeft: '1px solid var(--cl-border)' }} />
    </div>
);

const App = () => {
    if (d === 'lockdown') return <SettingsFrame title="Safety"><div style={{ height: 400 }} /><LockdownSheet open onClose={hold('close')} serverId={SID} serverName="Game night" token="t" onChanged={hold('changed')} /></SettingsFrame>;
    if (d === 'lift') return <SettingsFrame title="Safety"><div style={{ height: 400 }} /><LiftLockdownSheet open onClose={hold('close')} serverId={SID} token="t" onChanged={hold('changed')} /></SettingsFrame>;
    if (d === 'bansync') return <SettingsFrame title="Ban sync"><BanSyncPage serverId={SID} token="t" /></SettingsFrame>;
    if (d === 'raid') return <SettingsFrame title="Safety"><RaidAlertCard serverName="Game night" joins={48} locked={false} onModMode={hold('modmode')} onLockdown={hold('lockdown')} onDismiss={hold('dismiss')} /></SettingsFrame>;
    const mod = s !== 'member';
    const now = Date.now();
    return (
        <ChatFrame composer={mod ? <div style={{ height: 44, borderRadius: 12, background: 'var(--cl-surface)', boxShadow: 'inset 0 0 0 1px var(--cl-border)' }} />
            : <ComposerStateBar state={{ kind: 'paused', until: null, note: 'The server is in lockdown for a little while. Mods are on it.' }} channelName="general" serverId={SID} serverName="Game night" actions={{ onRules: hold('rules') }} />}>
            <LockdownStripView serverId={SID} serverName="Game night" until={null} now={now}
                detail={mod ? { scope: { joins: true, chat: true }, started_by_name: 'Okoye', started_at: ago(12), auto: false, chat_channels: 11, can_lift: true } : { scope: { joins: true, chat: true } }}
                onLift={hold('lift')} />
        </ChatFrame>
    );
};
createRoot(document.getElementById('root')!).render(<App />);
