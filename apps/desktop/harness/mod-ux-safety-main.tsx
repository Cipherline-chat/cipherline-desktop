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
import { ServerSafetyTab } from '../src/components/server/ServerSafetyTab';
import { SafetyWizard } from '../src/components/server/SafetyWizard';
import { StartLockdownDialog } from '../src/components/server/LockdownDialog';

/**
 * Safety QA harness. The REAL ServerSafetyTab (home + sub-pages), SafetyWizard and the lockdown dialog inside a Server-Settings-like frame
 * (sidebar with Safety highlighted, the same scroll pane and padding as the modal), network stubbed with a tiny stateful API so every
 * save round-trips like the real one.
 *   ?d=safety|wizard|lockdown     what to render (default safety)
 *   &s=default|attention|lockdown|fresh|limited|loading|error|migration|custom|trap|joinchecks      state of the stubbed API
 *   &step=0..5     wizard step (clicks Next that many times)
 *   &theme=dark|light
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'safety';
const s = q.get('s') ?? 'default';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const never = () => new Promise<never>(() => {});
const rej = (status: number, data: any = {}) => Object.assign(new Error('Request failed ' + status), { isAxiosError: true, response: { status, data, headers: {} } });
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const ahead = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1);

const sets = (o: any = {}) => ({
    join: { min_account_age_hours: 24, require_verified_email: true, pow_difficulty: 0, approval: 'lockdown_only', ...o.join },
    raid: { mode: 'lockdown', joins_per_minute: 15, lockdown_minutes: 30, ...o.raid },
    antinuke: { mode: 'freeze', budgets: { channel_delete: 3, role_delete: 3, kick: 10, ban: 10, purge: 5, permission_grant: 5 }, ...o.antinuke },
    invites: 'as_set',
    dm: { friend_request_min_days: 0, pause_in_lockdown: true, ...o.dm },
    lockdown: { join_mode: 'queue', quarantine_recent: true, slowmode_seconds: 30 },
    ...o.top,
});
const PRESETS: any = {
    off: sets({ join: { min_account_age_hours: 0, require_verified_email: false, approval: 'off' }, raid: { mode: 'off' }, antinuke: { mode: 'alert' } }),
    relaxed: sets({ join: { min_account_age_hours: 0, require_verified_email: false, approval: 'off' }, raid: { mode: 'alert', joins_per_minute: 25 }, antinuke: { mode: 'alert' } }),
    balanced: sets(),
    strict: sets({ join: { min_account_age_hours: 168, pow_difficulty: 14, approval: 'failing_gate' }, raid: { joins_per_minute: 8, lockdown_minutes: 60 }, antinuke: { mode: 'strip' }, dm: { friend_request_min_days: 3 }, top: { invites: 'mods_only' } }),
    lockdown: sets(),
};
const MOD_DEFAULT = {
    join_checks: { created_within_hours: 0, created_between: null, name_patterns: [], generated_name: { enabled: false, checks: [] }, on_hit: 'queue' },
    honeypot: { channel_id: null, action: 'quarantine', duration_s: 86400, cleanup_window_s: 3600 },
    logs: { mod_log_channel_id: null, categories: { moderation: true, invites: false, safety: true }, include_automated: true },
};
const fresh = s === 'fresh';
const mod: any = {
    join_checks: s === 'joinchecks' || s === 'trap' ? { ...MOD_DEFAULT.join_checks, created_within_hours: 48, name_patterns: ['support*', '*admin*', 'free?nitro'], generated_name: { enabled: true, checks: ['trailing_digits', 'random_letters'] }, on_hit: 'queue' } : MOD_DEFAULT.join_checks,
    honeypot: s === 'trap' ? { channel_id: uid(104), action: 'ban', duration_s: 86400, cleanup_window_s: 3600 } : MOD_DEFAULT.honeypot,
    logs: s === 'default' || s === 'attention' || s === 'lockdown' || s === 'custom' ? { ...MOD_DEFAULT.logs } : MOD_DEFAULT.logs,
};
const CHANNELS = [
    { channel_id: uid(101), name: 'general', kind: 'text' }, { channel_id: uid(102), name: 'lfg', kind: 'text' },
    { channel_id: uid(103), name: 'off-topic-and-memes-and-everything-else', kind: 'text' }, { channel_id: uid(104), name: 'do-not-post', kind: 'text' },
    { channel_id: uid(105), name: 'Lounge', kind: 'voice' },
];
let safety: any = {
    pending_migration: s === 'migration', configured: !fresh, level: fresh ? 'relaxed' : 'balanced', custom: s === 'custom', overrides: {},
    settings: s === 'custom' ? sets({ join: { min_account_age_hours: 72 }, raid: { joins_per_minute: 20 } }) : fresh ? PRESETS.relaxed : PRESETS.balanced,
    presets: PRESETS,
    limits: { MIN_JOINS_PER_MINUTE: 3, MAX_JOINS_PER_MINUTE: 1000, MAX_LOCKDOWN_MINUTES: 1440, MAX_SLOWMODE_SECONDS: 21600, MAX_BUDGET: 200, MAX_FRIEND_REQUEST_DAYS: 30 },
    server_kind: fresh ? null : 'community',
    rules: fresh ? [] : [{ title: 'Be kind and respectful' }, { title: 'No spam or advertising', detail: 'This includes invite links to other servers.' }],
    wizard_completed: !fresh, owner_user_id: 'me',
    trusted_admins: [{ user_id: uid(7), username: 'Okoye', discriminator: '0009' }],
    lockdown: s === 'lockdown' ? { active: true, until: ahead(24), auto: true, started_by: null, started_at: ago(6), opts: {} } : { active: false, until: null, auto: false, started_by: null, started_at: null, opts: {} },
    raid: { joins_last_minute: s === 'lockdown' ? 41 : 2, threshold: 15, member_count: 340 },
    pending_join_requests: s === 'attention' ? 3 : 0,
    mod: { pending_migration: s === 'migration', config: mod, suggested_ladder: [], warnings: s === 'attention' ? ['MOD_LOG_CHANNEL_VISIBLE_TO_ALL'] : [] },
};
const NA: any = s === 'attention' ? {
    total: 4, pending_join_requests: 3, open_reports: 1, lockdown_active: false, paused_automations: [{ id: 'a1', name: 'Auto-role regulars', paused_reason: 'ROLE_ABOVE_EDITOR' }], runner_error_streaks: [], schedules_running_low: [],
} : s === 'lockdown' ? { total: 1, pending_join_requests: 0, open_reports: 0, lockdown_active: true, lockdown_until: ahead(24), paused_automations: [], runner_error_streaks: [], schedules_running_low: [] }
    : s === 'limited' ? { total: 3, pending_join_requests: 3, open_reports: 0, lockdown_active: false, paused_automations: [], runner_error_streaks: [], schedules_running_low: [] }
        : { total: 0, pending_join_requests: 0, open_reports: 0, lockdown_active: false, paused_automations: [], runner_error_streaks: [], schedules_running_low: [] };

const SNAPS = [
    { id: 'sn1', cause: 'daily', label: null, created_at: ago(60 * 5), stats: { channels: 14, roles: 9 }, actor_username: null },
    { id: 'sn2', cause: 'manual', label: null, created_at: ago(60 * 24 * 6), stats: { channels: 12, roles: 8 }, actor_username: 'Dawson' },
];
const DELETED = [{ id: 'd1', name: 'old-memes', kind: 'text', deleted_at: ago(60 * 20), purge_at: ahead(60 * 24 * 6), message_count: 1240, messages_kept: true, deleted_by_username: 'Okoye' }];
const merge = (a: any, b: any): any => { const o = { ...a }; for (const k of Object.keys(b)) o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object' ? merge(a[k], b[k]) : b[k]; return o; };

axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    ((window as any).__http ||= []).push([m, url, config.data ?? null]);
    await wait(30);
    if (/\/safety\/status$/.test(url)) { if (s === 'loading') return never(); return ok({ lockdown: safety.lockdown, pending_migration: false }); }
    if (/\/safety$/.test(url) && m === 'get') {
        if (s === 'loading') return never();
        if (s === 'error') throw rej(500);
        if (s === 'limited') throw rej(403);
        return ok(safety);
    }
    if (/\/safety$/.test(url) && m === 'put') {
        const body = JSON.parse(config.data ?? '{}');
        if (body.level) { safety = { ...safety, level: body.level, settings: PRESETS[body.level], custom: false }; }
        if (body.settings) safety = { ...safety, settings: merge(safety.settings, body.settings), custom: true };
        if (body.mod) {
            const cfg = { ...safety.mod.config };
            for (const k of Object.keys(body.mod)) cfg[k] = { ...(cfg[k] ?? {}), ...body.mod[k] };
            safety = { ...safety, mod: { ...safety.mod, config: cfg } };
        }
        return ok(safety);
    }
    if (/\/safety\/setup$/.test(url)) return ok(safety);
    if (/\/needs-attention$/.test(url)) { if (s === 'loading') return never(); if (s === 'error') throw rej(500); return ok(NA); }
    if (/\/safety\/snapshots$/.test(url)) return ok(SNAPS);
    if (/\/safety\/deleted-channels$/.test(url)) return ok(DELETED);
    if (/\/safety\/antinuke-events$/.test(url)) return ok([{ id: 'e1', actor_user_id: uid(11), actor_username: 'Jun', action: 'channel_delete', mode: 'strip', blocked: true, stripped_roles: 2, status: 'tripped', created_at: ago(18) }]);
    if (/\/servers\/[^/]+\/channels$/.test(url)) {
        if (m === 'post') { const b = JSON.parse(config.data ?? '{}'); return ok({ channel_id: uid(150), name: b.name, kind: b.kind }); }
        return ok(CHANNELS);
    }
    if (/\/servers\/[^/]+\/roles$/.test(url)) {
        if (m === 'post') return ok({ role_id: uid(160), name: 'Moderator' });
        return ok([{ role_id: uid(170), name: '@everyone', is_everyone: true }, { role_id: uid(171), name: 'Helpers' }, { role_id: uid(172), name: 'Regular' }]);
    }
    if (/\/servers\/[^/]+\/members$/.test(url)) return ok([{ user_id: 'me', username: 'Dawson' }, { user_id: uid(7), username: 'Okoye' }, { user_id: uid(12), username: 'Mira' }]);
    return ok({});
};

const SERVER = { server_id: SID, name: 'Game night', owner_user_id: 'me' };
const NavItem = ({ label, on, badge }: { label: string; on?: boolean; badge?: string }) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderRadius: 10, fontSize: 14, fontWeight: 700, color: on ? 'var(--cl-lume-text)' : 'var(--cl-muted)', background: on ? 'var(--cl-lume-tint)' : 'none' }}>
        <span style={{ flex: 1 }}>{label}</span>{badge && <span style={{ fontSize: 12 }}>{badge}</span>}
    </div>
);
// The settings modal's chrome: header, sidebar, scroll pane and the same padding the real tab body gets.
const Frame = ({ children }: { children: React.ReactNode }) => (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--cl-abyss)', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif' }}>
        <div style={{ height: 64, flex: 'none', display: 'flex', alignItems: 'center', padding: '0 24px', borderBottom: '1px solid var(--cl-border)', fontWeight: 800 }}>Game night <span style={{ marginLeft: 8, opacity: .6, fontWeight: 600, fontSize: 12 }}>SERVER SETTINGS</span></div>
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
            <div style={{ width: 224, flex: 'none', borderRight: '1px solid var(--cl-border)', padding: 10, display: 'flex', flexDirection: 'column', gap: 2 }}>
                <NavItem label="Overview" /><NavItem label="Members" /><NavItem label="Roles" />
                <NavItem label="Safety" on badge={s === 'attention' ? '2' : undefined} /><NavItem label="Rules & filters" badge="6 on" /><NavItem label="Moderation" /><NavItem label="Audit log" />
            </div>
            <div className="custom-scrollbar" style={{ flex: 1, minWidth: 0, overflowY: 'auto' }} data-testid="pane">
                <div className="px-10 py-8 max-w-5xl mx-auto">{children}</div>
            </div>
        </div>
    </div>
);

const hold = (name: string) => () => { ((window as any).__calls ||= []).push(name); };
const App = () => {
    if (d === 'wizard') return <Frame><ServerSafetyTab server={SERVER} token="t" userId="me" /><SafetyWizard serverId={SID} serverName="Game night" token="t" initial={safety} onClose={hold('close')} /></Frame>;
    if (d === 'lockdown') return <Frame><ServerSafetyTab server={SERVER} token="t" userId="me" /><StartLockdownDialog open onClose={hold('close')} serverId={SID} serverName="Game night" token="t" settings={safety.settings} onChanged={hold('changed')} /></Frame>;
    return (
        <Frame>
            <ServerSafetyTab server={SERVER} token="t" userId="me" modInboxCount={s === 'limited' ? 3 : 4} onOpenModInbox={hold('inbox')} onGoToTab={hold('tab')}
                myPermissions={s === 'limited' ? (1n << 4n) : (1n << 40n) - 1n} />
        </Frame>
    );
};
createRoot(document.getElementById('root')!).render(<App />);
