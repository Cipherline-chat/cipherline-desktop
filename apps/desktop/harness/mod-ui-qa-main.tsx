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
import { ServerSettingsModal } from '../src/components/server/ServerSettingsModal';
import { ModerateMemberDialog } from '../src/components/server/moderate/ModerateMemberDialog';
import { SafetyWizard } from '../src/components/server/SafetyWizard';
import { InvitePreviewModal } from '../src/components/server/JoinServerModal';
import { ReportModal } from '../src/components/ReportModal';
import { KitGallery } from './mod-ui-qa-kit';
import { ModCopyChip } from '../src/components/server/ModCopyChip';
import { composeCopyText } from '../src/utils/modLogCopy';
import { buildAudit, auditHandler, PEOPLE, ROLES, CHANNELS } from './mod-ui-qa-audit-data';

/**
 * Moderation / protection QA harness. The REAL components over a dimmed app-like backdrop, network stubbed.
 *   ?d=settings&tab=moderation|safety|bans|audit   Server Settings (the real dock)
 *   ?d=kick | ban | report | wizard&step=N | wait (&declined=1)
 *   &s=empty|error|loading|limited|custom|lockdown|setup|fresh     state of the stubbed API
 *   &theme=dark|light   &long=1  long names
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'settings';
const tab = q.get('tab') ?? 'moderation';
const s = q.get('s') ?? '';
const LONG = q.get('long') === '1';
const removedOn = s === 'removed-on' || s === 'removed-named';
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

const sets = (o: any = {}) => ({
    join: { min_account_age_hours: 24, require_verified_email: true, pow_difficulty: 0, approval: 'failing_gate', ...o.join },
    raid: { mode: 'lockdown', joins_per_minute: 12, lockdown_minutes: 30, ...o.raid },
    antinuke: { mode: 'freeze', budgets: { channel_delete: 3, role_delete: 3, kick: 10, ban: 10, purge: 5, permission_grant: 5 }, ...o.antinuke },
    invites: 'as_set',
    dm: { friend_request_min_days: 1, pause_in_lockdown: true },
    lockdown: { join_mode: 'queue', quarantine_recent: true, slowmode_seconds: 30 },
    ...o.top,
});
const PRESETS = {
    off: sets({ join: { min_account_age_hours: 0, require_verified_email: false, approval: 'off' }, raid: { mode: 'off' }, antinuke: { mode: 'alert' } }),
    relaxed: sets({ join: { min_account_age_hours: 0, require_verified_email: false, approval: 'off' }, raid: { mode: 'alert' }, antinuke: { mode: 'alert' } }),
    balanced: sets(),
    strict: sets({ join: { min_account_age_hours: 168, pow_difficulty: 14, approval: 'failing_gate' }, antinuke: { mode: 'strip' }, top: { invites: 'mods_only' } }),
    lockdown: sets(),
};
let safety: any = {
    pending_migration: false, configured: true, level: s === 'relaxed' ? 'relaxed' : 'balanced', custom: s === 'custom', overrides: {},
    settings: s === 'custom' ? sets({ join: { min_account_age_hours: 72 }, raid: { joins_per_minute: 20 } }) : PRESETS.balanced,
    presets: PRESETS,
    limits: { MIN_JOINS_PER_MINUTE: 3, MAX_JOINS_PER_MINUTE: 200, MAX_LOCKDOWN_MINUTES: 1440, MAX_SLOWMODE_SECONDS: 21600, MAX_BUDGET: 100, MAX_FRIEND_REQUEST_DAYS: 30 },
    server_kind: 'community', rules: [{ title: 'Be kind and respectful' }, { title: 'No spam or advertising', detail: 'This includes invite links to other servers.' }],
    wizard_completed: s !== 'setup', owner_user_id: 'me',
    trusted_admins: [{ user_id: uid(7), username: 'Okoye', discriminator: '0009' }],
    lockdown: s === 'lockdown' ? { active: true, until: ahead(24), auto: true, started_by: null, started_at: ago(6), opts: {} } : { active: false, until: null, auto: false, started_by: null, started_at: null, opts: {} },
    raid: { joins_last_minute: s === 'lockdown' ? 41 : 2, threshold: 12, member_count: 340 },
    pending_join_requests: 3,
    // Build 3A: the moderation document with the spam rules, the log preferences and the AI guard.
    mod: {
        pending_migration: false, warnings: s === 'logs-warn' ? ['MOD_LOG_CHANNEL_VISIBLE_TO_ALL'] : [], suggested_ladder: [],
        config: {
            ai_changes: s === 'ai-blocked' ? 'blocked' : 'allowed',
            join_checks: { created_within_hours: 0, created_between: null, name_patterns: [], generated_name: { enabled: false, checks: [] }, on_hit: 'queue' },
            honeypot: { channel_id: null, action: 'quarantine', duration_s: 86400, cleanup_window_s: 3600 },
            logs: { mod_log_channel_id: s === 'logs-set' || s === 'logs-warn' || s === 'removed-off' || removedOn ? uid(41) : null, categories: { moderation: true, invites: false, safety: true, settings: false }, include_automated: true, edits_deletes: s === 'edits-on' },
            spam: {
                flood: { enabled: s === 'spam-on', messages: 5, window_s: 10, action: 'alert', timeout_s: 60, test_only: true },
                reaction_spam: { enabled: s === 'spam-on', reactions: 12, window_s: 10, action: 'timeout', timeout_s: 300, test_only: false },
            },
        },
    },
};
if (s === 'lockdown-staff') safety.lockdown = { active: true, until: ahead(24), auto: false, started_by: null, started_at: ago(6), opts: { staff_only: true, slowmode_seconds: 30 } };
const mergeDeep = (a: any, b: any): any => { const o = { ...a }; for (const k of Object.keys(b)) o[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a?.[k] && typeof a[k] === 'object' ? mergeDeep(a[k], b[k]) : b[k]; return o; };

const REPORT_CATS = ['harassment', 'spam', 'hate', 'self_harm', 'impersonation'];
const REPORTS = s === 'empty' ? [] : [
    { id: 'r1', channel_id: 'c1', channel_name: 'general', message_id: 'm1', target_user_id: uid(11), target_username: LONG ? 'Sana the Extraordinarily Long-Named Cartographer of Westmarch' : 'Jun', target_discriminator: 77, category: 'harassment', status: 'open', claimed_by: null, claimed_by_username: null, created_at: ago(4), resolved_at: null, other_reports: 2 },
    { id: 'r2', channel_id: 'c2', channel_name: 'off-topic-and-memes-and-everything-else', message_id: 'm2', target_user_id: uid(12), target_username: 'Mira', category: 'spam', status: 'open', claimed_by: uid(3), claimed_by_username: 'Elena', created_at: ago(95), resolved_at: null, other_reports: 0 },
    { id: 'r3', channel_id: null, channel_name: null, message_id: null, target_user_id: uid(13), target_username: null, category: 'impersonation', status: 'open', claimed_by: null, claimed_by_username: null, created_at: ago(60 * 30), resolved_at: null, other_reports: 1 },
];
const JOINERS = s === 'empty' ? [] : [
    { id: 'j1', user_id: uid(21), username: 'newbie_77', discriminator: 4412, reason: 'gate_age', gate_results: { failed: ['age'] }, status: 'pending', created_at: ago(3), decided_at: null, account_created_at: ago(60 * 5), email_verified: true },
    { id: 'j2', user_id: uid(22), username: 'Zed', discriminator: 12, reason: 'gate_email', gate_results: {}, status: 'pending', created_at: ago(12), decided_at: null, account_created_at: ago(60 * 24 * 40), email_verified: false },
    { id: 'j3', user_id: uid(23), username: 'AVeryLongUsernameThatKeepsGoingAndGoing', discriminator: 9, reason: 'lockdown', gate_results: {}, status: 'pending', created_at: ago(41), decided_at: null, account_created_at: ago(60 * 24 * 400), email_verified: true },
];
const MEMBERS = ['Dawson', 'Jun', 'Mira', 'Elena', 'Okoye', 'Kenji', 'Zara'].map((n, i) => ({ user_id: i === 0 ? 'me' : uid(10 + i), username: n, nickname: null, discriminator: 100 + i, avatar_url: null, roles: [], muted_until: q.get('tm') === '1' && i === 1 ? ahead(38) : null, joined_at: ago(60 * 24 * (i + 2)) }));
const BANS = s === 'empty' ? [] : [
    { user_id: uid(31), username: 'spambot_9', discriminator: 1, ban_reason: 'Spamming invite links in every channel', banned_at: ago(60 * 5), banned_until: null },
    { user_id: uid(32), username: 'Troll', discriminator: 666, ban_reason: null, banned_at: ago(60 * 48), banned_until: ahead(60 * 24 * 5) },
    { user_id: uid(33), username: null, discriminator: null, ban_reason: 'A really long reason that goes on and on to see how the row copes when a moderator writes a full paragraph about why this person was removed from the server, including context and links', banned_at: ago(60 * 100), banned_until: ahead(60 * 3) },
];
const audit = (id: string, action: string, extra: any = {}) => ({ id, action, actor_username: 'Elena', target_username: 'Jun', created_at: ago(Number(id.slice(1)) * 37), data_jsonb: {}, ...extra });
const AUDIT = s === 'empty' ? [] : [
    audit('a1', 'member.ban', { data_jsonb: { reason: 'raid', delete_message_seconds: 86400 } }),
    audit('a2', 'member.temp_ban', { data_jsonb: { reason: 'cool off', duration_seconds: 7 * 86400, expires_at: ahead(60 * 24 * 7) } }),
    audit('a3', 'member.bulk_ban', { target_username: null, data_jsonb: { requested: 12, banned: 10, reason: 'raid', delete_message_seconds: 3600 } }),
    audit('a4', 'safety.update', { data_jsonb: { level_from: 'balanced', level_to: 'strict', changed: ['join.min_account_age_hours', 'invites', 'antinuke.budgets.channel_delete'] } }),
    audit('a5', 'lockdown.start', { actor_username: null, actor_label: 'Raid protection', data_jsonb: { automatic: true, quarantined: 4 } }),
    audit('a6', 'raid.detected', { actor_username: null, data_jsonb: { joins_last_minute: 31, action: 'lockdown' } }),
    audit('a7', 'antinuke.trip', { actor_username: null, data_jsonb: { action: 'channel_delete', budget: 3, observed: 4, blocked: true, stripped_roles: 2 } }),
    audit('a8', 'snapshot.restore', { data_jsonb: { channels_restored: 2, roles_restored: 1, values_reset: 3 } }),
    audit('a9', 'channel.restore', { target_channel_name: 'general' }),
    audit('a10', 'join.approve', { data_jsonb: { bulk: true } }),
    audit('a11', 'member.unban', { actor_username: null, actor_label: 'System', data_jsonb: { automatic: true } }),
    audit('a12', 'lockdown.end', { actor_username: null, data_jsonb: { automatic: true } }),
];
const SNAPS = s === 'empty' ? [] : [
    { id: 'sn1', cause: 'pre_action', label: 'Before deleting #announcements', created_at: ago(20), stats: { channels: 14, roles: 9 }, actor_username: 'Elena' },
    { id: 'sn2', cause: 'daily', label: null, created_at: ago(60 * 20), stats: { channels: 14, roles: 9 }, actor_username: null },
    { id: 'sn3', cause: 'manual', label: null, created_at: ago(60 * 24 * 6), stats: { channels: 12, roles: 8 }, actor_username: 'Dawson' },
];
const DELETED = s === 'empty' ? [] : [
    { id: 'd1', name: 'announcements', kind: 'text', deleted_at: ago(18), purge_at: ahead(60 * 24 * 7 - 18), message_count: 1240, messages_kept: true, deleted_by_username: 'Jun' },
    { id: 'd2', name: 'voice-lounge-with-a-rather-long-name', kind: 'voice', deleted_at: ago(60 * 24 * 3), purge_at: ahead(60 * 24 * 4), message_count: 0, messages_kept: false, deleted_by_username: null },
];
const EVENTS = s === 'empty' ? [] : [
    { id: 'e1', actor_user_id: uid(11), actor_username: 'Jun', action: 'channel_delete', mode: 'strip', blocked: true, stripped_roles: 2, status: 'tripped', created_at: ago(18) },
    { id: 'e2', actor_user_id: uid(12), actor_username: 'Mira', action: 'permission_grant', mode: 'alert', blocked: false, stripped_roles: 0, status: 'tripped', created_at: ago(60 * 30) },
    { id: 'e3', actor_user_id: uid(13), actor_username: 'Kenji', action: 'ban', mode: 'freeze', blocked: true, stripped_roles: 0, status: 'restored', created_at: ago(60 * 24 * 4) },
];
const DIFF = {
    snapshot: { id: 'sn1' },
    missing: { roles: [{ id: 'r', name: 'Moderator' }], categories: [], channels: [{ id: 'c', name: 'announcements', with_messages: true }], dividers: 0, overrides: 3, member_roles: 4 },
    changed: { roles: [{ id: 'r2', name: 'Admin', fields: ['permissions'] }], categories: [], channels: [], overrides: 0 },
};

axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    ((window as any).__http ||= []).push([m, url]);
    await wait(30);
    if (/\/servers\/[^/]+\/reports$/.test(url) && m === 'get') { if (s === 'error') throw rej(500); if (s === 'loading') return never(); const st = config.params?.status ?? 'open'; return ok(st === 'open' ? REPORTS : []); }
    if (/\/servers\/[^/]+\/reports$/.test(url) && m === 'post') return ok({ id: 'x' });
    if (/\/join-requests$/.test(url)) { if (s === 'error') throw rej(500); if (s === 'loading') return never(); return ok(JOINERS); }
    if (/\/safety\/status$/.test(url)) return ok({ lockdown: safety.lockdown });
    if (/\/safety\/snapshots\/[^/]+\/diff$/.test(url)) return ok(DIFF);
    if (/\/safety\/snapshots$/.test(url)) return ok(SNAPS);
    if (/\/safety\/deleted-channels$/.test(url)) return ok(DELETED);
    if (/\/safety\/antinuke-events$/.test(url)) return ok(EVENTS);
    if (/\/safety$/.test(url) && m === 'get') {
        if (s === 'loading') return never();
        if (s === 'error') throw rej(500);
        if (s === 'limited') throw rej(403);
        return ok(safety);
    }
    if (/\/safety$/.test(url) && m === 'put') {
        await wait(200);
        const body = config.data ? JSON.parse(config.data) : {};
        if (body.mod) safety = { ...safety, mod: { ...safety.mod, config: mergeDeep(safety.mod.config, body.mod) } };
        return ok({ ...safety, level: body.level ?? safety.level });
    }
    if (/\/lockdown\/extend$/.test(url)) return ok({ ok: true, active: true, until: ahead(50) });
    if (/\/safety-alerts$/.test(url)) return ok({ alerts: [] });
    if (/\/safety\/setup$/.test(url)) { if (s === 'save-error') throw rej(500, { message: 'Could not save. Check your connection and retry.' }); return ok(safety); }
    if (/\/servers\/[^/]+\/channels$/.test(url)) return ok(m === 'post' ? { channel_id: uid(41), name: 'mod-log', kind: 'text' } : [...CHANNELS, { channel_id: uid(41), name: 'staff-room', kind: 'text' }]);
    if (/\/servers\/[^/]+\/roles$/.test(url)) return ok(ROLES);
    if (/\/servers\/[^/]+\/members$/.test(url)) return ok([...MEMBERS, ...Object.values(PEOPLE).map((p, i) => ({ user_id: p.id, username: p.name, nickname: null, discriminator: 1, avatar_url: null, joined_at: ago(60 * 24 * 30), muted_until: q.get('tm') === '1' && i < 2 ? ahead(38) : null, role_ids: p.roles, status: 'offline' }))]);
    if (/\/servers\/[^/]+\/bans$/.test(url)) { if (s === 'error') throw rej(500); if (s === 'loading') return never(); return ok(BANS); }
    if (/\/members\/[^/]+\/cases$/.test(url)) {
        if (s === 'error') throw rej(500);
        // Real phase 2.5 shape: GET members/:uid/cases -> { pending_migration, cases, next_before, open_warns }
        const c = (n: number, over: any) => ({ case_number: n, action: 'warn', status: 'open', reason: null, duration_s: null, expires_at: null, created_at: ago(n), ended_at: null, target_user_id: null, target_username: null, target_discriminator: null, actor_user_id: null, actor_username: 'Kenji', actor_kind: 'user', actor_label: null, automatic: false, ladder_step: null, parent_case_number: null, report_id: null, ...over });
        return ok({ pending_migration: false, next_before: null, open_warns: 2, cases: [
            c(58, { action: 'timeout', duration_s: 3600, created_at: ago(20), expires_at: q.get('tm') === '1' ? ahead(38) : null, reason: 'Posting invite links again after a warning' }),
            c(57, { created_at: ago(35), reason: 'Invite links to another server in #general' }),
            c(41, { actor_username: 'Priya', created_at: ago(60 * 48) }),
        ] });
    }
    if (/\/mod-settings$/.test(url)) return ok({ pending_migration: false, require_reason: q.get('req') === '1', confirm_recent_minutes: 10, default_timeout_s: null, ban_cleanup_default_s: null, reasons: [], ladder: { enabled: false, warn_expiry_days: null, steps: [] } });
    if (/\/audit_log/.test(url)) {
        if (s === 'loading') return never();
        if (s === 'error') throw rej(500, { message: 'The audit log is unavailable right now.' });
        if (s === 'search-pending' && config.params?.q) throw rej(503, { code: 'MIGRATION_PENDING', message: 'Audit log search is not available yet.' });
        if (s === 'empty') return ok(/facets$/.test(url) ? { total: 0, categories: {}, actors: [] } : []);
        const r = auditHandler(AUDIT_ALL, url, config.params ?? {});
        if (r === null) throw rej(404);
        return ok(r);
    }
    // The published rule head, read by the "Recommended: turn on the slur filter" prompt. Every scene except the slur ones has the filter in its
    // rules (so the prompt stays out of their way); s=slur has no rule set at all, s=slur-off has one without the slur rule.
    if (/\/ruleset$/.test(url) && m === 'get') return ok(s === 'slur' ? { version: 0 } : s === 'slur-off' ? { version: 1, doc: { rules: [{ id: 'preset.invite_links' }] } } : { version: 1, doc: { rules: [{ id: 'preset.slurs' }] } });
    // ── Build 2 IA stubs (real modal over every new page) ──
    if (/\/needs-attention$/.test(url)) return ok({ total: 4, pending_join_requests: 3, open_reports: 1, lockdown_active: false, paused_automations: s === 'attention' ? [{ id: 'a1', name: 'Starter role', reason: 'AUTHORITY' }] : [], runner_error_streaks: [], schedules_running_low: [] });
    if (/\/servers\/[^/]+\/cases$/.test(url) && m === 'get') {
        const c = (n: number, over: any) => ({ case_number: n, action: 'warn', status: 'open', reason: 'Posting invite links', duration_s: null, expires_at: null, created_at: ago(n * 9), ended_at: null, target_user_id: uid(11), target_username: 'Jun', target_discriminator: 1, actor_user_id: uid(12), actor_username: 'Elena', actor_kind: 'user', actor_label: null, automatic: false, ladder_step: null, parent_case_number: null, report_id: null, ...over });
        return ok({ pending_migration: false, next_before: null, cases: s === 'empty' ? [] : [c(14, { action: 'timeout', duration_s: 3600 }), c(13, {}), c(12, { action: 'ban', status: 'closed', reason: 'Raid', target_username: 'Wren' }), c(11, { actor_username: null, actor_kind: 'ladder', actor_label: 'Automatic', automatic: true, action: 'timeout', duration_s: 3600 })] });
    }
    if (/\/automations\/runs$/.test(url)) return ok({ pending_migration: false, runs: [], retention_days: 30 });
    if (/\/automations$/.test(url) && m === 'get') return ok({ pending_migration: false, automations: [], limits: { automations: 50, schedules: 20 }, used: { total: 0, schedules: 0 } });
    if (/\/automation-settings$/.test(url)) return ok({ pending_migration: false, activity: { enabled: false, leaderboard: false, excluded_channel_ids: [], tz: 'UTC' }, welcome: { enabled: true, on: 'join', channel_id: null, template_id: null, notice: true, variant_template_ids: [], role_ids: [] }, sticky_roles: { enabled: false, window_days: 14, blocked_role_ids: [], restore_after_kick: false }, onboarding: { enabled: false, questions: [] }, mod_log_copy: removedOn ? { enabled: true, retention_days: 30, include_public: true, channel_ids: s === 'removed-named' ? [CHANNELS[2].channel_id] : [] } : { enabled: false, retention_days: 30, include_public: true, channel_ids: [] } });
    if (/\/role-menus$/.test(url)) return ok({ pending_migration: false, menus: [] });
    if (/\/invites\/[^/]+\/preview$/.test(url)) return ok({ server_id: 's-1', server_name: 'Game night', server_description: 'Weekly board games and co-op nights.', server_icon: 'img-elena', server_icon_key_b64: 'k', server_icon_nonce_b64: 'n', member_count: 27, expires_at: null });
    if (/\/invites\/[^/]+\/accept$/.test(url)) throw rej(403, { code: 'JOIN_PENDING_APPROVAL', request_id: 'req-1', server_id: 's-1', server_name: 'Game night' });
    if (/\/(channels|roles|emojis|invites)$/.test(url)) return ok([]);
    return ok({});
};

const Backdrop = () => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep, #0B0F1E)' }}>
        <div style={{ width: 72, background: 'var(--cl-abyss, #070A15)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 14 }}>
            {[0, 1, 2, 3].map(i => <div key={i} style={{ width: 46, height: 46, borderRadius: i === 0 ? 16 : 23, background: i === 0 ? 'var(--cl-lume)' : 'var(--cl-border)' }} />)}
        </div>
        <div style={{ width: 268, borderRight: '1px solid var(--cl-border)', padding: '16px 14px', fontSize: 14 }}># general<br /># announcements</div>
        <div style={{ flex: 1, padding: 24, fontSize: 14, opacity: .7 }}>did you get the build working on the test PC?</div>
    </div>
);

const AUDIT_ALL = buildAudit(Date.now());
const SERVER: any = {
    server_id: 's-1', name: LONG ? 'The Absolutely Magnificent Westmarch Adventurers Guild' : 'Game night', description: 'Weekly board games.', icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: 'me', created_at: new Date().toISOString(), default_notification_level: 'all', system_channel_id: null,
};
const note = (...a: any[]) => ((window as any).__log ||= []).push(a);
const NAME = LONG ? 'Sana the Extraordinarily Long-Named Cartographer' : 'Jun';

const SCENES: Record<string, () => React.ReactElement> = {
    kit: () => <KitGallery confirm={q.get('confirm') === '1'} />,
    settings: () => <ServerSettingsModal server={SERVER} token="t" userId="me" myPermissions={(1n << 40n) - 1n} onClose={() => note('close')} onServerUpdated={() => {}} tabRequest={{ tab: tab as any, nonce: 1, ...(q.get('chip') ? { membersFilter: q.get('chip') as any } : {}) }} onOpenModInbox={() => note('inbox')} />,
    kick: () => <ModerateMemberDialog action="kick" serverId="s-1" serverName={SERVER.name} memberId={uid(11)} memberName={NAME} token="t" myPermissions={(1n << 40n) - 1n} isOwner onClose={() => note('close')} requireReason={q.get('req') === '1'} />,
    ban: () => <ModerateMemberDialog action="ban" serverId="s-1" serverName={SERVER.name} memberId={uid(11)} memberName={NAME} token="t" myPermissions={(1n << 40n) - 1n} isOwner onClose={() => note('close')} requireReason={q.get('req') === '1'} />,
    timeout: () => <ModerateMemberDialog action="timeout" serverId="s-1" serverName={SERVER.name} memberId={uid(11)} memberName={NAME} token="t" myPermissions={(1n << 40n) - 1n} isOwner onClose={() => note('close')} requireReason={q.get('req') === '1'} />,
    'timeout-nomute': () => <ModerateMemberDialog action="timeout" serverId="s-1" serverName={SERVER.name} memberId={uid(11)} memberName={NAME} token="t" myPermissions={(1n << 40n) - 1n} isOwner={false} onClose={() => note('close')} />,
    warn: () => <ModerateMemberDialog action="warn" serverId="s-1" serverName={SERVER.name} memberId={uid(11)} memberName={NAME} token="t" myPermissions={(1n << 40n) - 1n} isOwner onClose={() => note('close')} />,
    limited: () => <ModerateMemberDialog action="ban" serverId="s-1" serverName={SERVER.name} memberId={uid(11)} memberName={NAME} token="t" myPermissions={1n << 4n} isOwner={false} onClose={() => note('close')} />,
    report: () => <ReportModal targetUserId={uid(11)} targetUsername={NAME} token="t" onClose={() => note('close')}
        message={{ id: 'm1', serverId: s === 'dm' ? null : 's-1', channelId: 'c1', serverName: SERVER.name, content: 'hello', sender_user_id: uid(11) } as any} />,
    wizard: () => <SafetyWizard serverId="s-1" serverName={SERVER.name} token="t" initial={safety} onClose={() => note('close')} />,
    chip: () => <ChipDemo />,
    logentry: () => <LogEntryDemo />,
    wait: () => <InvitePreviewModal code="AbCd1234" token="t" servers={[]} onJoin={() => {}} onClose={() => note('close')} />,
};
const ChipDemo = () => {
    const status = { covered: true, retention_days: 30, copy_to_channel_id: null };
    return (
        <div style={{ fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep, #0B0F1E)', minHeight: '100vh', padding: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 16px', borderBottom: '1px solid var(--cl-border)', minWidth: 0 }}>
                <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, fontSize: 15 }}># general <ModCopyChip status={status} /></h3>
                <span style={{ marginLeft: 'auto', fontSize: 12, opacity: .7, whiteSpace: 'nowrap' }}>Pins  Search  Members</span>
            </div>
            <div style={{ padding: 24, fontSize: 14, opacity: .8 }}>Header strip only: the real chip over the real chip style. Click it for the explanation.</div>
        </div>
    );
};
const LogEntryDemo = () => {
    const text = composeCopyText({ authorName: 'Jun', channelName: 'general', moderatorName: 'Elena', content: 'an example message that a moderator removed from the channel', sentAtMs: Date.now() - 3_600_000, removedAtMs: Date.now() });
    return (
        <div style={{ fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep, #0B0F1E)', minHeight: '100vh', padding: 24 }}>
            <div style={{ fontSize: 12, opacity: .7, marginBottom: 10 }}># mod-log (a private channel). The entry as written by the moderator's device; every member of this channel decrypts it like any message:</div>
            <div style={{ display: 'flex', gap: 10 }}>
                <div style={{ width: 36, height: 36, borderRadius: 18, background: 'var(--cl-lume)', flex: '0 0 auto' }} />
                <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700 }}>Elena <span style={{ fontWeight: 400, fontSize: 11, opacity: .6 }}>just now</span></div>
                    <div className="cl-msg-body" style={{ whiteSpace: 'pre-wrap', fontSize: 14, lineHeight: 1.45, wordBreak: 'break-word' }} data-testid="log-entry">{text}</div>
                </div>
            </div>
        </div>
    );
};
const App = () => {
    const sc = Object.prototype.hasOwnProperty.call(SCENES, d) ? SCENES[d] : undefined;
    if (!sc) throw new Error('unknown scene ' + d);
    return d === 'kit' || d === 'chip' || d === 'logentry' ? sc() : <><Backdrop />{sc()}</>;
};
createRoot(document.getElementById('root')!).render(<App />);
