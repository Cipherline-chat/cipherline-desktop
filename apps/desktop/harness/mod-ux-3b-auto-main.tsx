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
import { MyActivityTab } from '../src/components/server/community/MemberActivityCard';
import { ActivityPanel } from '../src/components/server/community/ActivityPanel';
import { levelDoc } from '../src/components/server/community/activityModel';
import { InfoCardView } from '../src/components/messageCard/InfoCardView';
import { ChannelInfoStrip } from '../src/components/messageCard/ChannelInfoStrip';
import { AiChangeReview } from '../src/components/mcp/AiChangeReview';
import { draftsKey, serializeSaved } from '../src/components/server/community/messages/messagesModel';
import { sourceKey } from '../src/utils/scheduledMessages';
import { secureLocalStore } from './dialogs-wave3-stubs';
import { recipeDoc } from '../src/components/server/community/automationRecipes';

/**
 * Build-3b QA harness. The REAL components over an app-like backdrop, network + encrypted store stubbed.
 *   ?d=auto    &s=recipes|yours|long|empty|error|more|sim-bad|sim-error   (AutomationsTab; scenes click into Activity / the builder)
 *   ?d=msg     &s=empty|saved|saved-long|sched|sched-long|sched-empty|sched-error|sched-pending   (AutomationsTab, the shots script opens Messages)
 *   ?d=cards   &s=view|strip|strip-long|strip-manager|strip-bad|strip-gone
 *   ?d=levels  &s=on|off|empty|error   (ActivityPanel)
 *   ?d=mine    &s=ready|off|optout|noboard|boarderr|error|long   (MyActivityTab)
 *   ?d=review  &s=all|one|last|single|long   (AiChangeReview)
 *   &theme=dark|light
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'auto';
const s = q.get('s') ?? 'recipes';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const rej = (status: number, data: any = {}) => Object.assign(new Error('Request failed ' + status), { isAxiosError: true, response: { status, data, headers: {} } });
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const ahead = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1), ME = uid(2);
const ROLE_MEMBER = uid(21), ROLE_FRIEND = uid(22), ROLE_MODS = uid(23), ROLE_ADMIN = uid(24), ROLE_GAMER = uid(25), ROLE_VET = uid(26);
const CH_GENERAL = uid(31), CH_ROLES = uid(32), CH_LOUNGE = uid(33), CH_LONG = uid(34);
const LONG = /long/.test(s);
const LONGW = 'The Extraordinarily Long-Named Cartographers of Westmarch';

const ROLES = [
    { role_id: uid(20), name: '@everyone', position: 0, permissions: '0', is_everyone: true },
    { role_id: ROLE_MEMBER, name: 'Member', position: 1, permissions: '0', is_everyone: false },
    { role_id: ROLE_GAMER, name: 'Gamer', position: 2, permissions: '0', is_everyone: false },
    { role_id: ROLE_FRIEND, name: LONG ? 'Friends of ' + LONGW : 'Friend', position: 3, permissions: '0', is_everyone: false },
    { role_id: ROLE_VET, name: 'Veteran', position: 4, permissions: '0', is_everyone: false },
    { role_id: ROLE_MODS, name: 'Moderators', position: 8, permissions: String(Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS), is_everyone: false },
    { role_id: ROLE_ADMIN, name: 'Admins', position: 9, permissions: String(Permissions.ADMINISTRATOR), is_everyone: false },
];
const CHANNELS = [
    { channel_id: CH_GENERAL, name: 'general', kind: 'text' }, { channel_id: CH_ROLES, name: 'roles', kind: 'text' }, { channel_id: CH_LOUNGE, name: 'Lounge', kind: 'voice' },
    ...(LONG ? [{ channel_id: CH_LONG, name: 'announcements-and-community-events-for-the-whole-server', kind: 'text' }] : []),
];

// ── Automations ──
const row = (n: number, over: any = {}) => ({
    id: uid(100 + n), name: 'Starter role for new members', category: 'roles', trigger_kind: 'member_joined', enabled: true, mode: 'on', paused_reason: null, paused_at: null, version: 2, runs_on: 'server',
    updated_at: ago(60 * n), automation: recipeDoc('welcome_role', { role: ROLE_MEMBER }), ...over,
});
const lvlRow = (n: number, metric: 'messages' | 'voice_hours' | 'active_days', at: number, role: string, over: any = {}) => ({
    id: uid(200 + n), name: `Level ${n}`, category: 'activity', trigger_kind: 'activity_threshold', enabled: true, mode: 'on', paused_reason: null, paused_at: null, version: 3, runs_on: 'server',
    updated_at: ago(30 * n), automation: levelDoc({ metric, at, role_id: role }, over.mode ?? 'on'), ...over,
});
const LEVEL_ROWS = s === 'empty' ? [] : [
    lvlRow(1, 'messages', 50, ROLE_MEMBER), lvlRow(2, 'messages', 200, ROLE_FRIEND, { mode: 'test' }), lvlRow(3, 'messages', 1000, ROLE_VET, { mode: 'on' }),
    lvlRow(4, 'voice_hours', 10, ROLE_GAMER, { mode: 'test' }), lvlRow(5, 'active_days', 30, ROLE_VET, { mode: 'on', paused_reason: 'AUTHORITY' }),
];
const AUTO_ROWS = s === 'empty' ? [] : s === 'recipes' ? [row(1, { mode: 'test' })] : [
    row(1, { mode: 'on' }),
    row(2, { name: LONG ? 'Tell the mods whenever anybody files a report about anything at all in any channel of this very large server ' + LONGW : 'Tell the mods about reports', category: 'notify', trigger_kind: 'report_filed', mode: 'test', automation: recipeDoc('report_nudge') }),
    row(3, { name: 'Starter role for 7 days', mode: 'on', automation: recipeDoc('timed_role', { role: ROLE_GAMER, days: '7' }) }),
    row(4, { name: 'Warn ladder reminder', category: 'protect', trigger_kind: 'warn_count_reached', enabled: true, mode: 'on', paused_reason: 'AUTHORITY', automation: recipeDoc('warn_timeout', { count: '3', hours: '24' }) }),
];
const ROWS = d === 'levels' ? LEVEL_ROWS : AUTO_ROWS;
const RUN_NAMES = LONG
    ? ['Tell the mods whenever anybody files a report about anything at all in any channel of this very large server ' + LONGW, 'Starter role for new members', 'Starter role for 7 days']
    : ['Starter role for new members', 'Tell the mods about reports', 'Starter role for 7 days'];
const aRun = (n: number, over: any = {}) => ({ id: uid(300 + n), automation_id: ROWS[n % 3]?.id ?? uid(101), automation_name: RUN_NAMES[n % 3], at: ago(n * 17), trigger_kind: 'member_joined', target_user_id: null, action: ['add_role', 'alert_mods', 'add_role'][n % 3], outcome: 'done', error_code: null, ...over });
const RUNS = [aRun(0), aRun(1, { outcome: 'dry_run' }), aRun(2, { outcome: 'failed', error_code: 'ROLE_DANGEROUS' }), aRun(3), aRun(4, { outcome: 'skipped', error_code: 'MEMBER_GONE' }), aRun(5, { outcome: 'capped', error_code: 'RATE_CAP' }), aRun(6, { outcome: 'failed', error_code: 'SOMETHING_WEIRD_AND_LONG_UNKNOWN_CODE_FROM_SERVER' }), aRun(7, { outcome: 'dry_run' })];

const SETTINGS = {
    pending_migration: false,
    activity: { enabled: true, leaderboard: true, excluded_channel_ids: [], tz: 'UTC' },
    welcome: { enabled: true, on: 'join', channel_id: CH_GENERAL, template_id: 'tpl1', notice: true, variant_template_ids: [], role_ids: [ROLE_MEMBER] },
    sticky_roles: { enabled: true, window_days: 14, blocked_role_ids: [], restore_after_kick: false },
    onboarding: { enabled: false, questions: [] },
};

// ── Messages: saved cards (encrypted store stub) + scheduled list ──
const LONGTITLE = 'Welcome to the Extraordinarily Long-Named Cartographers of Westmarch: please read these rules';
const LONGBODY = Array.from({ length: 12 }, (_, i) => `${i + 1}. Be kind to every single member, and do not paste Averyveryveryveryveryveryverylongunbrokenwordthatcouldoverflowthecardwidth${i}.`).join('\n');
const LONGURL = 'https://example.com/a/really/long/path/that/goes/on/and/on/and/on?with=query&and=more&and=even-more-parameters-that-never-end-1234567890-1234567890-1234567890';
const SAVED = s === 'empty' || /^sched/.test(s) ? [] : [
    { id: 'sc1', name: 'Server rules', updated_at: Date.now() - 1000, draft: { title: 'Server rules', body: 'Be kind.\nNo spam.\nHave fun.', color: '#3ecf8e', buttons: [{ id: 'b1', kind: 'link', label: 'Read the full rules', url: 'https://example.com/rules', menu_id: '' }, { id: 'b2', kind: 'link', label: 'Report a problem', url: 'https://example.com/report', menu_id: '' }] } },
    { id: 'sc2', name: LONG ? 'Welcome to the Extraordinarily Long-Named Cartographers of Westm' : 'Weekly game night', updated_at: Date.now() - 5000, draft: LONG
        ? { title: LONGTITLE, body: LONGBODY, color: '#a78bfa', buttons: Array.from({ length: 5 }, (_, i) => ({ id: 'b' + (i + 1), kind: 'link', label: 'A button label that is exactly forty chars'.slice(0, 40), url: LONGURL, menu_id: '' })) }
        : { title: 'Game night is on Friday', body: 'Bring snacks. We start at 8.', color: '', buttons: [] } },
    { id: 'sc3', name: 'Quick note', updated_at: Date.now() - 9000, draft: { title: 'A quick note', body: '', color: '#f5a524', buttons: [] } },
];
if (d === 'msg') secureLocalStore.setItem(draftsKey(ME), serializeSaved(SAVED as any));

const srcCard = { title: 'Game night', body: 'Friday at 8.' };
const seedSrc = (id: string, kind: 'once' | 'series', cron?: string, tz?: string) => secureLocalStore.setItem(sourceKey(ME, id), JSON.stringify({ v: 1, kind, server_id: SID, channel_id: CH_GENERAL, card: srcCard, ...(cron ? { cron, tz } : {}), saved_at: Date.now() }));
const S_ONCE = uid(501), S_ONCE2 = uid(502), S_FAIL = uid(503), S_DONE = uid(504), SER_A = uid(601), SER_B = uid(602), SER_C = uid(603), SER_D = uid(604);
const occ = (seriesId: string, n: number, base = 600) => Array.from({ length: n }, (_, i) => ({ id: uid(700 + parseInt(seriesId.slice(-3), 10) * 10 + i), channel_id: CH_GENERAL, series_id: seriesId, release_at: ahead(base + i * 1440), status: 'pending', created_by: ME }));
const SCHED = (() => {
    if (d !== 'msg' || !/^sched/.test(s)) return { pending_migration: false, messages: [], series: [] };
    seedSrc(S_ONCE, 'once'); seedSrc(SER_C, 'series', '0 18 * * 1,3,5', 'America/Chicago'); seedSrc(SER_D, 'series', '0 9 * * *', 'America/Chicago');
    if (s === 'sched-empty') return { pending_migration: false, messages: [], series: [] };
    const ch = LONG ? CH_LONG : CH_GENERAL;
    return {
        pending_migration: s === 'sched-pending',
        messages: [
            { id: S_ONCE, channel_id: ch, series_id: null, release_at: ahead(120), status: 'pending', created_by: ME },
            { id: S_ONCE2, channel_id: CH_ROLES, series_id: null, release_at: ahead(4000), status: 'pending', created_by: uid(9) },
            { id: S_FAIL, channel_id: CH_GENERAL, series_id: null, release_at: ago(300), status: 'failed', failure_code: 'CHANNEL_GONE', created_by: ME },
            { id: S_DONE, channel_id: CH_GENERAL, series_id: null, release_at: ago(60), status: 'released', created_by: ME },
            ...occ(SER_A, 12), ...occ(SER_B, 2, 300), ...occ(SER_C, 2, 700), ...occ(SER_D, 1, 200),
        ],
        series: [
            { id: SER_A, channel_id: ch, cron: '0 9 * * *', tz: 'America/Chicago', paused: false, remaining: 12 },
            { id: SER_B, channel_id: CH_ROLES, cron: '30 17 * * 1', tz: LONG ? 'America/Argentina/ComodRivadavia' : 'Europe/London', paused: false, remaining: 2 },
            { id: SER_C, channel_id: CH_GENERAL, cron: '0 18 * * 1,3,5', tz: 'America/Chicago', paused: false, remaining: 2 },
            { id: SER_D, channel_id: CH_GENERAL, cron: '0 9 * * *', tz: 'America/Chicago', paused: true, remaining: 0 },
        ],
        refill_below: 4,
    };
})();

// ── Cards in chat ──
const INFO_MSG = uid(801);
const cardOf = (over: any = {}) => ({ client_msg_id: 'x', type: 'card', fallback_text: 'Server rules', card: { title: 'Server rules', body: 'Be kind.\nNo spam.', color: '#3ecf8e', buttons: [{ kind: 'link', label: 'Read the full rules', url: 'https://example.com/rules' }], ...over } });
const STRIP_CONTENT = s === 'strip-long' ? cardOf({ title: LONGTITLE, body: LONGBODY }) : cardOf();
const BIG = cardOf({ title: LONGTITLE, body: LONGBODY, color: '#a78bfa', buttons: Array.from({ length: 5 }, (_, i) => ({ kind: 'link', label: ['Read the full rules and the code of conduct', 'Join', 'Open the forum thread about this', 'Support', 'A button label that is exactly forty chars'][i].slice(0, 40), url: LONGURL })) });
const SMALL = cardOf({ title: 'Hi', body: '', buttons: [] });
const BADCARD = { client_msg_id: 'x', type: 'card', card: { title: '', body: 'x' }, fallback_text: 'Server rules: be kind, no spam, and read the pinned message before posting. (This is the plain-text version an older app shows.)' };
const BADCARD2 = { client_msg_id: 'x', type: 'card', card: { title: 'ok', body: '', buttons: [{ kind: 'link', label: 'x', url: 'http://insecure.example' }] }, fallback_text: '' };

// ── Member activity ──
const ME_ACT = { counted_messages: 120, voice_seconds: 5400, active_days: 4, opted_out: s === 'optout', counting: s !== 'off', pending_migration: false };
const LVLS = { counting: true, levels: [{ metric: 'messages', at: 50, role_id: ROLE_MEMBER }, { metric: 'messages', at: 200, role_id: ROLE_FRIEND }, { metric: 'messages', at: 1000, role_id: ROLE_VET }, { metric: 'voice_hours', at: 10, role_id: ROLE_GAMER }, { metric: 'active_days', at: 30, role_id: ROLE_VET }] };
const BOARD = { entries: Array.from({ length: 10 }, (_, i) => ({ user_id: i === 3 ? ME : uid(900 + i), counted_messages: 4000 - i * 380, voice_seconds: 90_000 - i * 7000, active_days: 90 - i * 7 })) };
const MEMBERS = Array.from({ length: 10 }, (_, i) => ({ user_id: i === 3 ? ME : uid(900 + i), username: `member${i}`, nickname: i === 0 ? (LONG ? LONGW + ' and Friends of the Realm' : 'Ada') : i === 1 ? 'Bo B' : null }));

axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const body = config.data ? JSON.parse(config.data) : {};
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    ((window as any).__http ||= []).push([m, url, config.data ?? null]);
    await wait(30);
    if (/\/roles$/.test(url)) return ok(ROLES);
    if (/\/channels$/.test(url)) return ok(CHANNELS);
    if (/\/info-cards$/.test(url)) return ok({ pending_migration: false, cards: [{ channel_id: CH_GENERAL, message_id: INFO_MSG, position: 'top' }] });
    if (/\/channels\/[^/]+\/messages$/.test(url)) return ok(s === 'strip-gone' ? [] : [{ id: INFO_MSG, epoch: 1, nonce_b64: 'n', ciphertext_b64: 'c', signature_b64: 's', sender_device_id: 'd' }]);
    if (/\/info-card$/.test(url) && m === 'delete') return ok({ ok: true });
    if (/\/scheduled-messages$/.test(url)) { if (s === 'sched-error') throw rej(500); return ok(SCHED); }
    if (/\/scheduled-messages\//.test(url)) return ok({ ok: true });
    if (/\/activity\/me$/.test(url)) { if (s === 'error') throw rej(500); return ok(ME_ACT); }
    if (/\/activity\/levels$/.test(url)) return ok(LVLS);
    if (/\/leaderboard$/.test(url)) { if (s === 'noboard') throw rej(404); if (s === 'boarderr') throw rej(500); return ok(BOARD); }
    if (/\/members$/.test(url)) return ok(MEMBERS);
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
    if (/\/automations\/simulate$/.test(url)) {
        if (s === 'sim-bad') return ok({ dry_run: true, problems: [{ path: 'actions.0.role_id', code: 'ROLE_DANGEROUS', message: 'That role carries powerful permissions and cannot be handed out automatically, which is a very long sentence to check wrapping behaviour.' }] });
        if (s === 'sim-error') throw rej(500);
        return ok({ dry_run: true, problems: [], would_affect: 12, capped: false, next_runs: Array.from({ length: 5 }, (_, i) => ahead(60 + i * 1440)), tz: 'America/Chicago', note: 'Only a check. Nothing was written.' });
    }
    if (/\/automations$/.test(url) && m === 'post') return ok({ ...row(9), automation: body.automation });
    if (/\/automations\/[^/]+(\/(pause|resume))?$/.test(url)) return ok({ ok: true });
    if (/\/automation-settings$/.test(url)) return ok(SETTINGS);
    if (/\/automation-settings\//.test(url)) return ok({ ok: true, [url.split('/').pop() as string]: body.value });
    if (/\/role-menus$/.test(url)) return ok({ pending_migration: false, menus: [] });
    return ok({});
};
(window as any).electronAPI = {
    platform: 'windows',
    decryptChannelMessage: async () => { if (s === 'strip-bad') throw new Error('locked'); return JSON.stringify(STRIP_CONTENT); },
};

const Backdrop: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep)' }}>
        <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 14 }}>
            {[0, 1, 2].map(i => <div key={i} style={{ width: 46, height: 46, borderRadius: i === 0 ? 16 : 23, background: i === 0 ? 'var(--cl-lume)' : 'var(--cl-border)' }} />)}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
);
const Panel: React.FC<{ children: React.ReactNode; max?: number }> = ({ children, max = 760 }) => (
    <div style={{ position: 'absolute', inset: 0, left: 72, overflow: 'auto', display: 'flex', justifyContent: 'center', padding: '20px 16px' }}>
        <div data-testid="panel" style={{ width: '100%', maxWidth: max, minWidth: 0 }}>{children}</div>
    </div>
);
const Bubble: React.FC<{ who: string; children: React.ReactNode }> = ({ who, children }) => (
    <div style={{ padding: '6px 16px', display: 'flex', gap: 10 }}>
        <div style={{ width: 36, height: 36, borderRadius: 18, background: 'var(--cl-border)', flex: 'none' }} />
        <div style={{ minWidth: 0 }}><b style={{ fontSize: 14 }}>{who}</b><div style={{ marginTop: 2 }}>{children}</div></div>
    </div>
);

const REVIEW_PLAN = {
    ops: [
        { op: 'create_channel', ref: 'c:announcements', name: 'announcements', kind: 'text', category: null },
        { op: 'update_role', ref: 'r:mods', id: 'x', name: 'Mods', fields: [{ field: 'permissions', from: ['SEND_MESSAGES'], to: ['SEND_MESSAGES', 'KICK_MEMBERS'] }] },
    ],
    left_alone: [], matched: { roles: {}, categories: {}, channels: {}, menus: {}, automations: {} },
    counts: { new_roles: 0, new_categories: 0, new_channels: 1, new_automations: 0, new_role_menus: 0, changed: 1, conflicts: 0, blocked: 0 }, warnings: [],
};
const REVIEW_LONG = 'Setting up announcements for the Extraordinarily Long-Named Cartographers of Westmarch with a very long explanation that keeps going to test how the note wraps inside the review window across widths';
const mkReview = (): any => {
    const single = s === 'single';
    return {
        change_set_id: uid(950), session_id: 1, client: s === 'long' ? 'Claude Desktop with an Unreasonably Long Client Name' : 'Claude Desktop', code: 'K7Q2', server_id: SID, new_server: false, note: s === 'long' ? REVIEW_LONG : 'Adding an announcements channel',
        payload: {
            can_apply: true, problems: [], plan_fingerprint: 'p1', title: 'Changes proposed by an AI assistant', server_name: 'Raid Night', plan: REVIEW_PLAN, warnings: s === 'long' ? ['Heads up: ' + REVIEW_LONG] : [],
            filters: single ? [] : [{ text: s === 'long' ? 'Turn on invite links and block every link to ' + LONGURL : 'Turn on invite links', kind: 'add', red: false }],
            words: null, lockdown: single ? null : { action: 'start', text: 'Start a lockdown' },
            dangerous: single ? ['The role Mods would be able to: kick members.'] : ['The role Mods would be able to: kick members.', 'A LOCKDOWN would start'], dangerous_groups: single ? ['structure'] : ['structure', 'lockdown'], changes: single ? 2 : 4,
        },
        fingerprint: 'a'.repeat(64), requested_at: Date.now(), expires_at: Date.now() + 9 * 60_000, seq: 1, replanned: false, item_count: 2,
    };
};
const ReviewScene: React.FC = () => {
    const [left, setLeft] = React.useState<string[]>(s === 'one' ? ['filters'] : s === 'last' ? ['filters', 'lockdown'] : []);
    const rv = React.useMemo(() => mkReview(), []);
    return <AiChangeReview review={rv} leftOut={left} onLeftOutChange={setLeft} onHide={() => undefined} onDecide={async () => ({ ok: true } as any)} />;
};

const Scene: React.FC = () => {
    const server = { server_id: SID, name: 'Game night' };
    const perms = Permissions.MANAGE_SERVER;
    if (d === 'review') return <Backdrop><ReviewScene /></Backdrop>;
    if (d === 'cards') {
        if (s === 'view') {
            return (
                <Backdrop><Panel max={820}>
                    <Bubble who="Moderator Mia"><div data-testid="cards-col" style={{ display: 'grid', gap: 10, minWidth: 0 }}>
                        <InfoCardView content={BIG} testId="card-big" />
                        <InfoCardView content={SMALL} testId="card-small" />
                        <InfoCardView content={BADCARD} testId="card-bad" />
                        <InfoCardView content={BADCARD2} testId="card-bad2" />
                    </div></Bubble>
                </Panel></Backdrop>
            );
        }
        return (
            <Backdrop>
                <div data-testid="chat" style={{ display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0 }}>
                    <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--cl-border)', fontWeight: 700 }}># general</div>
                    <ChannelInfoStrip serverId={SID} channelId={CH_GENERAL} token="t" myUserId={ME} perms={/manager|gone/.test(s) ? perms : 0n} />
                    <Bubble who="Ada">Hello everyone, welcome in!</Bubble>
                    <Bubble who="Bo B">Thanks for having me.</Bubble>
                </div>
            </Backdrop>
        );
    }
    if (d === 'levels') {
        const view = { enabled: s !== 'off', leaderboard: true, excluded_channel_ids: [CH_ROLES], tz: 'UTC' };
        return <Backdrop><Panel><ActivityPanel server={server} token="t" roles={ROLES as any} channels={CHANNELS as any} view={view as any} canEdit onChanged={() => undefined} /></Panel></Backdrop>;
    }
    if (d === 'mine') return <Backdrop><Panel><MyActivityTab server={server} token="t" userId={ME} /></Panel></Backdrop>;
    return <Backdrop><Panel><AutomationsTab server={server} token="t" userId={ME} myPermissions={perms} onOpenAudit={() => ((window as any).__audit = true)} /></Panel></Backdrop>;
};

createRoot(document.getElementById('root')!).render(<Scene />);
