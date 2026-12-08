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
import { loadWebFonts } from '../src/utils/webFonts';
import * as engine from '../src/theme/engine';
import React from 'react';
import axios from 'axios';
import { Permissions } from '@cipherline/shared';
import { WelcomeRolesTab } from '../src/components/server/community/WelcomeRolesTab';
import { MemberActivityCard } from '../src/components/server/community/MemberActivityCard';
import { ServerPageShell } from '../src/components/server/menu/ServerPageShell';
import * as After from './leaderboard-after';
import { levelDoc } from '../src/components/server/community/activityModel';
import { FriendshipContext } from '../src/contexts/FriendshipContext';

/**
 * Leaderboard redo QA harness. The REAL components over an app-like backdrop, network stubbed.
 *   ?v=before|after  &d=settings|member  &s=default|off|private|optedout|empty|new|long|error|many|levelsoff
 *   &by=messages|voice_hours|active_days   &theme=dark|light
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const v = q.get('v') ?? 'after';
const d = q.get('d') ?? 'member';
const s = q.get('s') ?? 'default';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const rej = (status: number, data: any = {}) => Object.assign(new Error('Request failed ' + status), { isAxiosError: true, response: { status, data, headers: {} } });
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1);
const ME = uid(2);
const ROLE_REG = uid(21), ROLE_VET = uid(22), ROLE_VOICE = uid(23), ROLE_LEGEND = uid(24), ROLE_MODS = uid(28), ROLE_ADMIN = uid(29);
const CH_GENERAL = uid(31), CH_BOTS = uid(32), CH_MEMES = uid(33), CH_LOUNGE = uid(34);
const LONG = s === 'long';

const ROLES = [
    { role_id: uid(20), name: '@everyone', position: 0, permissions: '0', is_everyone: true },
    { role_id: ROLE_REG, name: 'Regular', position: 1, permissions: '0', is_everyone: false, color: '#25E0C8' },
    { role_id: ROLE_VET, name: LONG ? 'Veteran of the Extraordinarily Long Westmarch Campaign' : 'Veteran', position: 2, permissions: '0', is_everyone: false, color: '#B388FF' },
    { role_id: ROLE_VOICE, name: 'Night Owl', position: 3, permissions: '0', is_everyone: false, color: '#FFB547' },
    { role_id: ROLE_LEGEND, name: 'Legend', position: 4, permissions: '0', is_everyone: false, color: '#FF6B9D' },
    { role_id: ROLE_MODS, name: 'Moderators', position: 8, permissions: String(Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS), is_everyone: false },
    { role_id: ROLE_ADMIN, name: 'Admins', position: 9, permissions: String(Permissions.ADMINISTRATOR), is_everyone: false },
];
const CHANNELS = [
    { channel_id: CH_GENERAL, name: 'general', kind: 'text' }, { channel_id: CH_BOTS, name: 'bot-spam', kind: 'text' }, { channel_id: CH_MEMES, name: 'memes', kind: 'text' }, { channel_id: CH_LOUNGE, name: 'Lounge', kind: 'voice' },
];

const PEOPLE: Array<[string, string | null, number, number, number]> = [
    // name, avatar, messages, voice hours, active days
    ['mira', 'img-mira', 4210, 61.5, 88],
    ['jun.k', 'img-jun', 3388, 12, 71],
    ['Sana', 'img-sana', 2950, 140.2, 64],
    [LONG ? 'Okoye, Keeper of the Very Long Display Name That Never Ends' : 'okoye', 'img-okoye', 2101, 8, 52],
    ['elena', 'img-elena', 1877, 33, 49],
    ['Dawson', 'img-me', 1620, 22.4, 45],
    ['kenji', 'img-kenji', 1288, 0.4, 40],
    ['zara', 'img-zara', 990, 54, 31],
    ['marco', 'img-marco', 802, 2, 30],
    ['quietfox', null, 640, 0, 22],
    ['pixel', null, 455, 3.5, 18],
    ['lumen', null, 301, 0, 12],
];
const many = s === 'many' ? Array.from({ length: 13 }, (_, i) => [`player${i + 13}`, null, 290 - i * 20, i % 3, 10 - (i % 5)] as [string, null, number, number, number]) : [];
const ALL = [...PEOPLE, ...many];
const meIdx = s === 'new' ? -1 : 5;
const people = ALL.map((p, i) => ({ id: i === 5 ? ME : uid(200 + i), name: p[0], avatar: p[1], messages: p[2], voice: Math.round(p[3] * 3600), days: p[4] }));
const visible = s === 'new' || s === 'optedout' ? people.filter(p => p.id !== ME) : people;
const MEMBERS = [...people, ...(s === 'new' ? [] : [])].map(p => ({ user_id: p.id, username: p.name, nickname: null, avatar_url: p.avatar, joined_at: '2026-01-01T00:00:00Z' }));
if (s === 'new' && !MEMBERS.some(m => m.user_id === ME)) MEMBERS.push({ user_id: ME, username: 'Dawson', nickname: null, avatar_url: 'img-me', joined_at: '2026-12-01T00:00:00Z' });
const sortBy = (by: string) => [...visible].sort((a, b) => by === 'voice_hours' ? b.voice - a.voice || b.messages - a.messages : by === 'active_days' ? b.days - a.days || b.messages - a.messages : b.messages - a.messages || b.voice - a.voice);
const MY = people[meIdx] ?? { messages: 0, voice: 0, days: 0 };

const LEVELS = s === 'levelsoff' ? [] : [
    { metric: 'messages', at: 200, role_id: ROLE_REG }, { metric: 'messages', at: 2000, role_id: ROLE_VET }, { metric: 'messages', at: 5000, role_id: ROLE_LEGEND },
    { metric: 'voice_hours', at: 50, role_id: ROLE_VOICE },
    { metric: 'active_days', at: 30, role_id: ROLE_REG },
];
const levelRow = (n: number, metric: string, at: number, role: string, mode: string) => ({
    id: uid(500 + n), name: `Level: ${at} ${metric}`, category: 'activity', trigger_kind: 'activity_threshold', enabled: true, mode, paused_reason: null, paused_at: null, version: 1, runs_on: 'server', updated_at: '2026-12-01T00:00:00Z',
    automation: levelDoc({ metric: metric as any, at, role_id: role }, mode as any),
});
const LEVEL_ROWS = LEVELS.map((l, i) => levelRow(i, l.metric, l.at, l.role_id, i === 2 ? 'test' : 'on'));

const counting = s !== 'off';
const board = s !== 'private' && s !== 'off';
const SETTINGS = {
    pending_migration: false,
    activity: { enabled: counting, leaderboard: board, excluded_channel_ids: [CH_BOTS], tz: 'America/Chicago', tz_chosen: true },
    welcome: { enabled: true, on: 'join', channel_id: CH_GENERAL, template_id: null, notice: true, variant_template_ids: [], role_ids: [ROLE_REG] },
    sticky_roles: { enabled: true, window_days: 14, blocked_role_ids: [], restore_after_kick: false },
    onboarding: { enabled: false, questions: [] },
};

axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '').replace(/^https?:\/\/[^/]+/, '');
    const m = String(config.method).toLowerCase();
    const body = config.data ? JSON.parse(config.data) : {};
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    ((window as any).__http ||= []).push([m, url, config.data ?? null, config.params ?? null]);
    await wait(30);
    if (/\/roles$/.test(url)) return ok(ROLES);
    if (/\/channels$/.test(url)) return ok(CHANNELS);
    if (/\/members$/.test(url)) return ok(MEMBERS);
    if (/\/activity\/me$/.test(url) && m === 'get') {
        if (s === 'error') throw rej(500);
        return ok({ counted_messages: MY.messages, voice_seconds: MY.voice, active_days: MY.days, opted_out: s === 'optedout', counting });
    }
    if (/\/activity\/me$/.test(url)) return ok({ ok: true });
    if (/\/activity\/levels$/.test(url)) return ok({ counting, levels: counting ? LEVELS : [] });
    if (/\/activity\/totals$/.test(url)) return ok({ members_with_totals: people.length });
    if (/\/leaderboard$/.test(url)) {
        if (!board) throw rej(404);
        if (s === 'empty') return ok({ entries: [] });
        const by = config.params?.by ?? 'messages';
        return ok({ by, entries: sortBy(by).slice(0, 25).map(p => ({ user_id: p.id, counted_messages: p.messages, voice_seconds: p.voice, active_days: p.days })) });
    }
    if (/\/automations$/.test(url) && m === 'get') return ok({ pending_migration: false, automations: LEVEL_ROWS, limits: { automations: 50, schedules: 20 }, used: { total: LEVEL_ROWS.length, schedules: 0 } });
    if (/\/automations\/simulate$/.test(url)) return ok({ dry_run: true, problems: [], would_match: 7 });
    if (/\/automations/.test(url)) return ok({ ok: true });
    if (/\/automation-settings$/.test(url)) return ok(SETTINGS);
    if (/\/automation-settings\//.test(url)) return ok({ ok: true, [url.split('/').pop() as string]: body.value });
    if (/\/insights\/activity-heatmap$/.test(url)) {
        const grid = Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => { const n = Math.round(Math.max(0, Math.sin((h - 6) / 24 * Math.PI) * 90 + (d >= 5 ? 30 : 0) + ((h * 7 + d * 3) % 17))); return n < 10 ? null : n; }));
        return ok({ days: config.params?.days ?? 30, tz: config.params?.tz ?? 'UTC', channel_id: null, from: '2026-11-06', to: '2026-12-06', min_cell: 10, messages: grid, joins: grid.map(r => r.map(c => (c == null ? null : Math.round(c / 6) >= 10 ? Math.round(c / 6) : null))), channels_counted: 6 });
    }
    if (/\/role-menus$/.test(url)) return ok({ pending_migration: false, menus: [] });
    return ok({});
};

const SERVER: any = { server_id: SID, name: 'Night Shift', owner_id: ME, icon_attachment: null };

const Backdrop: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep)' }}>
        <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 14 }}>
            {[0, 1, 2].map(i => <div key={i} style={{ width: 46, height: 46, borderRadius: i === 0 ? 16 : 23, background: i === 0 ? 'var(--cl-lume)' : 'var(--cl-border)' }} />)}
        </div>
        <div style={{ width: 240, flex: 'none', background: 'var(--cl-abyss)', opacity: .6 }} />
        <div style={{ flex: 1, minWidth: 0, position: 'relative' }}>{children}</div>
    </div>
);
/** Settings: the real modal's content column is ~760px wide beside its 240px sidebar; this mimics it. */
const SettingsFrame: React.FC<{ children: React.ReactNode; tabLabel: string }> = ({ children, tabLabel }) => (
    <div style={{ position: 'fixed', inset: 0, display: 'flex', background: 'var(--cl-deep)', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)' }}>
        <div style={{ width: 232, flex: 'none', background: 'var(--cl-abyss)', padding: '24px 12px', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13.5, fontWeight: 700 }}>
            {(v === 'before'
                ? ['SERVER', 'Overview', 'Storage', 'PEOPLE', 'Members', 'Roles', 'Invites', 'COMMUNITY', 'Welcome & roles', 'Automations', 'Insights']
                : ['SERVER', 'Overview', 'Storage', 'PEOPLE', 'Members', 'Roles', 'Invites', 'COMMUNITY', 'Welcome & roles', 'Automations', 'Insights & activity']
            ).map(t => /^[A-Z]+$/.test(t)
                ? <div key={t} style={{ fontSize: 11, letterSpacing: '.1em', color: 'var(--cl-faint)', margin: '12px 10px 4px' }}>{t}</div>
                : <div key={t} style={{ padding: '7px 10px', borderRadius: 10, color: t === tabLabel ? 'var(--cl-text)' : 'var(--cl-muted)', background: t === tabLabel ? 'var(--cl-surface)' : 'none' }}>{t}</div>)}
        </div>
        <div data-testid="scroller" style={{ flex: 1, minWidth: 0, overflow: 'auto', display: 'flex', justifyContent: 'center', padding: '28px 24px' }}>
            <div data-testid="panel" style={{ width: '100%', maxWidth: 760, minWidth: 0 }}>
                {v !== 'before' && <div style={{ marginBottom: 18 }}><div style={{ fontFamily: 'Fredoka, sans-serif', fontSize: 22, fontWeight: 600 }}>Insights &amp; activity</div><div style={{ fontSize: 13, color: 'var(--cl-muted)' }}>When people are active, the leaderboard &amp; level roles</div></div>}
                {children}
            </div>
        </div>
    </div>
);

const Scene: React.FC = () => {
    const perms = Permissions.MANAGE_SERVER;
    if (d === 'settings') {
        if (v === 'before') return <SettingsFrame tabLabel="Welcome & roles"><WelcomeRolesTab server={{ server_id: SID, name: 'Night Shift' }} token="t" userId={ME} myPermissions={perms} /></SettingsFrame>;
        const half = q.get('half');
        const sections = { activity: half !== 'board', leaderboard: half !== 'activity' };
        return <SettingsFrame tabLabel="Insights & activity"><After.Settings server={{ server_id: SID, name: 'Night Shift' }} token="t" userId={ME} myPermissions={perms} sections={sections} initialView={q.get('view') ?? 'leaderboard'} /></SettingsFrame>;
    }
    if (v === 'before') {
        return (
            <Backdrop>
                <ServerPageShell open server={SERVER} token="t" title="Leaderboard & my activity" pageKey="activity" onClose={() => {}} testId="server-page-activity">
                    <MemberActivityCard server={{ server_id: SID, name: 'Night Shift' }} token="t" userId={ME} />
                </ServerPageShell>
            </Backdrop>
        );
    }
    return <Backdrop><After.Member server={SERVER} token="t" userId={ME} canManage={q.get('mgr') === '1'} /></Backdrop>;
};

// As in the app: the avatar friend gate is live, and nobody on this board is the viewer's friend. Without it every picture
// shows whatever a surface passes, which is how the missing pictures got past this harness.
createRoot(document.getElementById('root')!).render(<FriendshipContext.Provider value={id => id === ME}><Scene /></FriendshipContext.Provider>);
