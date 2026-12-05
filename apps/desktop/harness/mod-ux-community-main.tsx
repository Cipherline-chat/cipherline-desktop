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
import { AutomationsTab } from '../src/components/server/community/AutomationsTab';
import { WelcomeRolesTab } from '../src/components/server/community/WelcomeRolesTab';
import { recipeDoc } from '../src/components/server/community/automationRecipes';

/**
 * Welcome & roles + Automations QA harness. The REAL components over an app-like backdrop, network stubbed.
 *   ?d=automations   &s=recipes|yours|activity|empty|error|more|long
 *   ?d=welcome       &s=default|limited|pending
 *   &theme=dark|light
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'automations';
const s = q.get('s') ?? 'default';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const rej = (status: number, data: any = {}) => Object.assign(new Error('Request failed ' + status), { isAxiosError: true, response: { status, data, headers: {} } });
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1);
const ROLE_MEMBER = uid(21), ROLE_FRIEND = uid(22), ROLE_MODS = uid(23), ROLE_ADMIN = uid(24), ROLE_GAMER = uid(25);
const CH_GENERAL = uid(31), CH_ROLES = uid(32), CH_LOUNGE = uid(33);
const LONG = s === 'long';

const ROLES = [
    { role_id: uid(20), name: '@everyone', position: 0, permissions: '0', is_everyone: true },
    { role_id: ROLE_MEMBER, name: 'Member', position: 1, permissions: '0', is_everyone: false },
    { role_id: ROLE_GAMER, name: 'Gamer', position: 2, permissions: '0', is_everyone: false },
    { role_id: ROLE_FRIEND, name: LONG ? 'Friends of the Extraordinarily Long-Named Cartographers of Westmarch' : 'Friend', position: 3, permissions: '0', is_everyone: false },
    { role_id: ROLE_MODS, name: 'Moderators', position: 8, permissions: String(Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS), is_everyone: false },
    { role_id: ROLE_ADMIN, name: 'Admins', position: 9, permissions: String(Permissions.ADMINISTRATOR), is_everyone: false },
];
const CHANNELS = [
    { channel_id: CH_GENERAL, name: 'general', kind: 'text' }, { channel_id: CH_ROLES, name: 'roles', kind: 'text' }, { channel_id: CH_LOUNGE, name: 'Lounge', kind: 'voice' },
];

const row = (n: number, over: any = {}) => ({
    id: uid(100 + n), name: 'Starter role for new members', category: 'roles', trigger_kind: 'member_joined', enabled: true, mode: 'on', paused_reason: null, paused_at: null, version: 2, runs_on: 'server',
    updated_at: ago(60 * n), automation: recipeDoc('welcome_role', { role: ROLE_MEMBER }), ...over,
});
const ROWS = s === 'empty' ? [] : s === 'recipes' ? [row(1, { mode: 'test' })] : [
    row(1, { mode: 'on' }),
    row(2, { name: LONG ? 'Tell the mods whenever anybody files a report about anything at all in any channel of this very large server' : 'Tell the mods about reports', category: 'notify', trigger_kind: 'report_filed', mode: 'test', automation: recipeDoc('report_nudge') }),
    row(3, { name: 'Starter role for 7 days', mode: 'on', automation: recipeDoc('timed_role', { role: ROLE_GAMER, days: '7' }) }),
    row(4, { name: 'Warn ladder reminder', category: 'protect', trigger_kind: 'warn_count_reached', enabled: true, mode: 'on', paused_reason: 'AUTHORITY', automation: recipeDoc('warn_timeout') }),
];
const aRun = (n: number, over: any = {}) => ({ id: uid(300 + n), automation_id: ROWS[n % 3]?.id ?? uid(101), automation_name: ['Starter role for new members', 'Tell the mods about reports', 'Starter role for 7 days'][n % 3], at: ago(n * 17), trigger_kind: 'member_joined', target_user_id: null, action: ['add_role', 'alert_mods', 'add_role'][n % 3], outcome: 'done', error_code: null, ...over });
const RUNS = [aRun(0), aRun(1, { outcome: 'dry_run' }), aRun(2, { outcome: 'failed', error_code: 'ROLE_DANGEROUS' }), aRun(3), aRun(4, { outcome: 'skipped', error_code: 'MEMBER_GONE' }), aRun(5, { outcome: 'capped', error_code: 'RATE_CAP' }), aRun(6), aRun(7, { outcome: 'dry_run' })];

const SETTINGS = {
    pending_migration: s === 'pending',
    activity: { enabled: true, leaderboard: false, excluded_channel_ids: [], tz: 'UTC' },
    welcome: { enabled: true, on: 'join', channel_id: CH_GENERAL, template_id: 'tpl1', notice: true, variant_template_ids: [], role_ids: [ROLE_MEMBER] },
    sticky_roles: { enabled: true, window_days: 14, blocked_role_ids: [], restore_after_kick: false },
    onboarding: { enabled: true, questions: [{ id: 'q1', title: 'What do you play?', multiple: true, required: false, options: [{ id: 'o1', label: 'Chess', role_ids: [] }, { id: 'o2', label: 'Go', role_ids: [] }, { id: 'o3', label: 'Shogi', role_ids: [] }] }] },
};
const MENUS = [
    { id: uid(401), menu: { name: 'Colour roles', channel_id: CH_ROLES, mode: 'unique', blocked_role_ids: [], also_remove_role_ids: [], paused: false, options: Array.from({ length: 6 }, (_, i) => ({ id: 'c' + i, role_id: ROLE_GAMER, label: 'C' + i })) } },
    { id: uid(402), menu: { name: 'Notification pings', channel_id: CH_ROLES, mode: 'multi', blocked_role_ids: [], also_remove_role_ids: [], paused: false, options: Array.from({ length: 4 }, (_, i) => ({ id: 'n' + i, role_id: ROLE_GAMER, label: 'N' + i })) } },
    { id: uid(403), menu: { name: 'Games you play', channel_id: CH_ROLES, mode: 'multi', blocked_role_ids: [], also_remove_role_ids: [], paused: false, options: Array.from({ length: 9 }, (_, i) => ({ id: 'g' + i, role_id: ROLE_GAMER, label: 'G' + i })) } },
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
    if (/\/automations\/runs$/.test(url)) {
        if (s === 'error') throw rej(500);
        if (s === 'empty') return ok({ pending_migration: false, runs: [], retention_days: 30 });
        const p = config.params ?? {};
        const all = s === 'more' ? Array.from({ length: 40 }, (_, i) => aRun(i)) : RUNS;
        const list = p.before ? all.slice(30) : all.slice(0, 30);
        return ok({ pending_migration: false, runs: list, retention_days: 30 });
    }
    if (/\/automations$/.test(url) && m === 'get') {
        if (s === 'error') throw rej(500);
        return ok({ pending_migration: false, automations: ROWS, limits: { automations: 50, schedules: 20 }, used: { total: ROWS.length, schedules: 0 } });
    }
    if (/\/automations\/simulate$/.test(url)) return ok({ dry_run: true, problems: [], joins_last_7_days: 14, would_match: 14 });
    if (/\/automations$/.test(url) && m === 'post') return ok({ ...row(9), automation: body.automation });
    if (/\/automations\/[^/]+(\/(pause|resume))?$/.test(url)) return ok({ ok: true });
    if (/\/automation-settings$/.test(url)) { if (s === 'limited') throw rej(403, { message: 'no' }); return ok(SETTINGS); }
    if (/\/automation-settings\//.test(url)) return ok({ ok: true, [url.split('/').pop() as string]: body.value });
    if (/\/role-menus$/.test(url)) return ok({ pending_migration: false, menus: MENUS });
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

const Scene: React.FC = () => {
    const perms = s === 'limited' ? Permissions.SEND_MESSAGES : Permissions.MANAGE_SERVER;
    return (
        <Backdrop>
            <Panel>
                {d === 'welcome'
                    ? <WelcomeRolesTab server={{ server_id: SID, name: 'Game night' }} token="t" userId={uid(2)} myPermissions={perms} />
                    : <AutomationsTab server={{ server_id: SID, name: 'Game night' }} token="t" userId={uid(2)} myPermissions={perms} onOpenAudit={() => ((window as any).__audit = true)} />}
            </Panel>
        </Backdrop>
    );
};

createRoot(document.getElementById('root')!).render(<Scene />);
