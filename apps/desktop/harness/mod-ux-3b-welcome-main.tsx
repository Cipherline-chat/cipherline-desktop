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
import * as engine from '../src/theme/engine';
import React from 'react';
import axios from 'axios';
import { Permissions } from '@cipherline/shared';
import { WelcomeRolesTab } from '../src/components/server/community/WelcomeRolesTab';
import { OnboardingPrompt } from '../src/components/server/community/OnboardingFlow';
import { ChannelRoleMenus } from '../src/components/server/community/ChannelRoleMenus';
import { AutomationNoticeHost } from '../src/components/server/community/AutomationNoticeHost';
import { AUTOMATION_NOTICE_EVENT } from '../src/utils/modEvents';

/**
 * Welcome & roles builders harness (mod-ux-build3b). The REAL components over an app-like backdrop, network stubbed.
 *   ?d=welcome   &s=default|limited|pending|long|empty
 *   ?d=prompt    &s=default|long          (member onboarding card)
 *   ?d=chanmenus &s=default|many          (role menus above a channel's messages)
 *   ?d=notice    &s=default|long          (welcome notice card)
 *   &theme=dark|light
 */
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'welcome';
const s = q.get('s') ?? 'default';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const rej = (status: number, data: any = {}) => Object.assign(new Error('Request failed ' + status), { isAxiosError: true, response: { status, data, headers: {} } });
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1);
const LONG = s === 'long';
const ROLE_MEMBER = uid(21), ROLE_GAMER = uid(25), ROLE_FRIEND = uid(22), ROLE_MODS = uid(23), ROLE_ADMIN = uid(24), ROLE_PINK = uid(26);
const COLOUR_ROLES = Array.from({ length: 9 }, (_, i) => uid(40 + i));
const CH_GENERAL = uid(31), CH_ROLES = uid(32), CH_LOUNGE = uid(33);

const ROLES = [
    { role_id: uid(20), name: '@everyone', position: 0, permissions: '0', is_everyone: true },
    { role_id: ROLE_MEMBER, name: 'Member', position: 1, permissions: '0', is_everyone: false },
    { role_id: ROLE_GAMER, name: 'Gamer', position: 2, permissions: '0', is_everyone: false },
    { role_id: ROLE_FRIEND, name: LONG ? 'Friends of the Extraordinarily Long-Named Cartographers of Westmarch' : 'Friend', position: 3, permissions: '0', is_everyone: false },
    { role_id: ROLE_PINK, name: 'Pink', position: 4, permissions: '0', is_everyone: false },
    ...COLOUR_ROLES.map((role_id, i) => ({ role_id, name: ['Red', 'Blue', 'Green', 'Amber', 'Violet', 'Teal', 'Rose', 'Slate', 'Mint'][i] + ' colour', position: 10 + i, permissions: '0', is_everyone: false })),
    { role_id: ROLE_MODS, name: 'Moderators', position: 8, permissions: String(Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS), is_everyone: false },
    { role_id: ROLE_ADMIN, name: 'Admins', position: 9, permissions: String(Permissions.ADMINISTRATOR), is_everyone: false },
];
const CHANNELS = [{ channel_id: CH_GENERAL, name: 'general', kind: 'text' }, { channel_id: CH_ROLES, name: 'roles', kind: 'text' }, { channel_id: CH_LOUNGE, name: 'Lounge', kind: 'voice' }];

const QUESTIONS = [
    { id: 'q1', title: LONG ? 'Which of the many, many games that this wonderfully sprawling community plays together would you say you play the most often?' : 'What do you play?', multiple: true, required: false,
      options: [{ id: 'o1', label: 'Chess', role_ids: [ROLE_GAMER] }, { id: 'o2', label: LONG ? 'Go, and every other board game on the very long list of board games we have' : 'Go', role_ids: [] }, { id: 'o3', label: 'Cards', role_ids: [ROLE_FRIEND] }] },
    { id: 'q2', title: 'How did you find us?', multiple: false, required: true, options: [{ id: 'p1', label: 'A friend' }, { id: 'p2', label: 'Search' }].map(o => ({ ...o, role_ids: [] })) },
];
const SETTINGS = {
    pending_migration: s === 'pending',
    activity: { enabled: true, leaderboard: true, excluded_channel_ids: [CH_LOUNGE], tz: 'America/Chicago' },
    welcome: { enabled: true, on: 'join', channel_id: CH_GENERAL, template_id: 'tpl1', notice: true, variant_template_ids: [], role_ids: [ROLE_MEMBER] },
    sticky_roles: { enabled: true, window_days: 14, blocked_role_ids: [], restore_after_kick: false },
    onboarding: { enabled: true, questions: s === 'empty' ? [] : QUESTIONS },
};
const opt = (id: string, role: string, label: string, emoji = '') => ({ id, role_id: role, label, ...(emoji ? { emoji } : {}) });
const menu = (n: number, name: string, mode: string, count: number, over: any = {}) => ({
    id: uid(400 + n),
    menu: { name, channel_id: CH_ROLES, mode, blocked_role_ids: [], also_remove_role_ids: [], paused: false, options: Array.from({ length: count }, (_, i) => opt('c' + i, COLOUR_ROLES[i], ['Red', 'Blue', 'Green', 'Amber', 'Violet', 'Teal', 'Rose', 'Slate', 'Mint'][i % 9], ['🔴', '🔵', '🟢', '🟠', '🟣', '🟢', '🌹', '⚪', '🍃'][i % 9])), ...over },
    options: Array.from({ length: count }, (_, i) => ({ id: 'c' + i, role_id: COLOUR_ROLES[i], held_by_me: i === 1, ...(i === 2 && s === 'many' ? { remaining: 0 } : {}) })),
});
const mk = (n: number, name: string, mode: string, labels: string[], held: number[]) => ({
    id: uid(400 + n),
    menu: { name, channel_id: CH_ROLES, mode, blocked_role_ids: [], also_remove_role_ids: [], paused: false, options: labels.map((label, i) => opt('c' + i, COLOUR_ROLES[i % 9], label)) },
    options: labels.map((_, i) => ({ id: 'c' + i, role_id: COLOUR_ROLES[i % 9], held_by_me: held.includes(i) })),
});
const OFFICIAL = [mk(1, 'Pings', 'multi', ['Announcements', 'Releases', 'Events', 'Polls'], [0, 2]), mk(2, 'Your platforms', 'multi', ['Windows', 'macOS', 'Linux', 'iPhone', 'Android'], [0])];
const OFFICIAL_NONE = [mk(1, 'Pings', 'multi', ['Announcements', 'Releases', 'Events', 'Polls'], []), mk(2, 'Your platforms', 'multi', ['Windows', 'macOS', 'Linux', 'iPhone', 'Android'], [])];
const HUGE = [1, 2, 3, 4].map(n => mk(n, ['Pings', 'Your platforms', 'Games you play', 'Regions and time zones'][n - 1], 'multi', Array.from({ length: 12 }, (_, i) => ['Announcements', 'Releases and patch notes', 'Community events', 'Polls', 'Game nights', 'Movie nights', 'Support helpers', 'Beta testers', 'Artists and creators', 'Developers', 'Translators', 'The Extraordinarily Long-Named Cartographers'][i]), [0, 3, 5]));
const MENUS = s === 'official' ? OFFICIAL : s === 'official-none' ? OFFICIAL_NONE : s === 'huge' ? HUGE : s === 'many'
    ? [menu(1, 'Colour roles', 'unique', 6), menu(2, 'Notification pings', 'multi', 4, { max_picks: 2 }), menu(3, 'Verify', 'add_only', 1, { options: [opt('v', ROLE_MEMBER, 'I agree to the rules')] }), menu(4, 'A menu that ended', 'multi', 3, { expires_at: '2020-01-01T00:00:00.000Z' })]
    : [menu(1, 'Colour roles', 'unique', 6), menu(2, 'Notification pings', 'multi', 4)];
const LEVELS = [
    { id: uid(501), name: 'Regular', category: 'levels', trigger_kind: 'activity_threshold', enabled: true, mode: 'on', paused_reason: null, paused_at: null, version: 1, runs_on: 'server', updated_at: new Date().toISOString(),
      automation: { schema: 'cipherline.automation/v1', name: 'Regular', category: 'levels', enabled: true, mode: 'on', trigger: { kind: 'activity_threshold', metric: 'messages', at: 100 }, conditions: [], actions: [{ type: 'add_role', role_id: ROLE_GAMER }] } },
    { id: uid(502), name: 'Veteran', category: 'levels', trigger_kind: 'activity_threshold', enabled: true, mode: 'test', paused_reason: null, paused_at: null, version: 1, runs_on: 'server', updated_at: new Date().toISOString(),
      automation: { schema: 'cipherline.automation/v1', name: 'Veteran', category: 'levels', enabled: true, mode: 'test', trigger: { kind: 'activity_threshold', metric: 'voice_hours', at: 20 }, conditions: [], actions: [{ type: 'add_role', role_id: ROLE_FRIEND }] } },
];

axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const body = config.data ? JSON.parse(config.data) : {};
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    ((window as any).__http ||= []).push([m, url, config.data ?? null]);
    await wait(30);
    if (/\/roles$/.test(url)) return ok(ROLES);
    if (/\/channels$/.test(url)) return ok(CHANNELS);
    if (/\/automations\/simulate$/.test(url)) return ok({ dry_run: true, problems: [], would_affect: 12 });
    if (/\/automations$/.test(url) && m === 'get') return ok({ pending_migration: false, automations: LEVELS, limits: { automations: 50, schedules: 20 }, used: { total: 2, schedules: 0 } });
    if (/\/automation-settings$/.test(url)) { if (s === 'limited') throw rej(403, { message: 'no' }); return ok(SETTINGS); }
    if (/\/automation-settings\//.test(url)) return ok({ ok: true, [url.split('/').pop() as string]: body.value });
    if (/\/role-menus$/.test(url) && m === 'get') return ok({ pending_migration: false, menus: MENUS });
    if (/\/role-menus(\/[^/]+)?$/.test(url) && (m === 'post' || m === 'put')) return ok({ id: uid(499), menu: body.menu });
    if (/\/role-menus\/[^/]+\/select$/.test(url)) return ok({ added: [ROLE_PINK], removed: [], skipped: [] });
    if (/\/onboarding$/.test(url) && m === 'get') return ok({ enabled: true, version: 2, answered: false, questions: QUESTIONS.map(qq => ({ ...qq, options: qq.options.map(({ id, label }) => ({ id, label })) })) });
    if (/\/onboarding$/.test(url) && m === 'post') return ok({ ok: true, added: [ROLE_GAMER], skipped: [] });
    return ok({});
};

const Backdrop: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep)' }}>
        <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 14 }}>
            {[0, 1, 2].map(i => <div key={i} style={{ width: 46, height: 46, borderRadius: i === 0 ? 16 : 23, background: i === 0 ? 'var(--cl-lume)' : 'var(--cl-border)' }} />)}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
);
const Panel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div style={{ position: 'absolute', inset: 0, left: 72, overflow: 'auto', display: 'flex', justifyContent: 'center', padding: '20px 16px' }}>
        <div data-testid="panel" style={{ width: '100%', maxWidth: 760, minWidth: 0 }}>{children}</div>
    </div>
);
const Msg: React.FC<{ who: string; text: string }> = ({ who, text }) => (
    <div style={{ display: 'flex', gap: 10, padding: '6px 16px' }}><div style={{ width: 36, height: 36, borderRadius: 18, background: 'var(--cl-border)', flex: 'none' }} /><div><strong style={{ fontSize: 14 }}>{who}</strong><div style={{ fontSize: 14, color: 'var(--cl-muted)' }}>{text}</div></div></div>
);

const Scene: React.FC = () => {
    const perms = s === 'limited' ? Permissions.SEND_MESSAGES : Permissions.MANAGE_SERVER;
    React.useEffect(() => {
        if (d !== 'notice') return;
        const t = setTimeout(() => window.dispatchEvent(new CustomEvent(AUTOMATION_NOTICE_EVENT, { detail: { server_id: SID, kind: 'welcome', template_id: 'tpl1', variant_template_ids: [], channel_id: CH_GENERAL, automation_id: null, actor_user_id: null } })), 500);
        return () => clearTimeout(t);
    }, []);
    if (d === 'prompt') return <Backdrop><Panel><div style={{ height: 600 }} /></Panel><OnboardingPrompt serverId={SID} serverName={LONG ? 'The Extraordinarily Long-Named Cartographers of Westmarch' : 'Game night'} token="t" /></Backdrop>;
    if (d === 'chanmenus') return <Backdrop><div data-testid="chat" style={{ position: 'absolute', inset: 0, left: 72, overflow: 'auto', paddingTop: 12 }}>
        <ChannelRoleMenus serverId={SID} channelId={CH_ROLES} token="t" />
        <Msg who="Wren" text="Pick whatever colour you like, you can change it any time." /><Msg who="Orrin" text="Pink for me." />
    </div></Backdrop>;
    if (d === 'notice') return <Backdrop><div data-testid="chat" style={{ position: 'absolute', inset: 0, left: 72 }}><Msg who="Wren" text="Hello!" /></div>
        <AutomationNoticeHost token="t" userId={uid(2)} username="Wren" serverName={() => 'Game night'} /></Backdrop>;
    return <Backdrop><Panel><WelcomeRolesTab server={{ server_id: SID, name: 'Game night' }} token="t" userId={uid(2)} myPermissions={perms} onOpenAutomations={() => ((window as any).__automations = true)} /></Panel></Backdrop>;
};

createRoot(document.getElementById('root')!).render(<Scene />);
