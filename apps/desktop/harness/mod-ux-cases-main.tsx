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
import { ModerateMemberDialog } from '../src/components/server/moderate/ModerateMemberDialog';
import { BanByIdDialog } from '../src/components/server/moderate/BanByIdDialog';
import { ServerModerationTab } from '../src/components/server/ServerModerationTab';

/**
 * Moderate dialog (real phase 2.5 contract) + Ban by ID + Cases tab QA harness. The REAL components over an app-like backdrop, network stubbed.
 *   ?d=moderate&action=warn|timeout|kick|ban   &s=ladder|recent|already|timedout|protected|require|pending|forbidden|long|error|defaults|reasons
 *   ?d=banbyid                                  &s=results|require
 *   ?d=cases                                    &s=default|empty|error|pending|forbidden|more|long|loading   &case=N (deep link)
 *   &theme=dark|light
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'cases';
const s = q.get('s') ?? 'default';
const action = (q.get('action') ?? 'warn') as 'warn' | 'timeout' | 'kick' | 'ban';
const theme = q.get('theme') ?? 'dark';
const LONG = s === 'long';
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
const WREN = uid(11);
const NAME = LONG ? 'Wren the Extraordinarily Long-Named Cartographer of Westmarch' : 'Wren';

const mk = (n: number, over: any = {}) => ({
    case_number: n, action: 'warn', status: 'open', reason: null, duration_s: null, expires_at: null, created_at: ago(n * 7), ended_at: null,
    target_user_id: uid(10 + (n % 4)), target_username: ['Wren', 'Leo', 'Mira', 'Kenji'][n % 4], target_discriminator: 7 + n,
    actor_user_id: uid(2), actor_username: 'Priya', actor_kind: 'user', actor_label: null, automatic: false, ladder_step: null, parent_case_number: null, report_id: null, ...over,
});
const ALL_CASES = [
    mk(14, { action: 'timeout', duration_s: 3600, reason: 'Automatic: warn ladder step 1', actor_username: null, actor_label: 'Automatic', actor_kind: 'ladder', automatic: true, ladder_step: 1, parent_case_number: 13 }),
    mk(13, { action: 'warn', reason: 'Invite links to another server in #general', expires_at: ahead(60 * 24 * 25) }),
    mk(12, { action: 'ban', reason: 'Raid account', created_at: ago(60 * 5) }),
    mk(11, { action: 'softban', reason: 'Spam wave in #lfg', status: 'closed', ended_at: ago(60 * 3), created_at: ago(60 * 6) }),
    mk(10, { action: 'warn', reason: 'Posting the same ad in three channels', status: 'revoked', actor_username: null, actor_label: 'Former moderator #2', created_at: ago(60 * 26) }),
    mk(9, { action: 'timeout', duration_s: 600, reason: 'Cool off', status: 'closed', created_at: ago(60 * 30) }),
    mk(8, { action: 'kick', reason: null, created_at: ago(60 * 40) }),
    mk(7, { action: 'unban', reason: 'Appeal accepted', created_at: ago(60 * 50) }),
    mk(6, { action: 'timeout', duration_s: 86400, reason: 'Trap channel post', actor_username: null, actor_label: 'Trap channel', actor_kind: 'honeypot', automatic: true, created_at: ago(60 * 70) }),
    mk(5, { action: 'warn', reason: LONG ? 'A genuinely very long public reason that goes on and on about repeated behaviour in several channels so the row must truncate it cleanly rather than wrap' : 'Off-topic in #general', expires_at: ago(30) }),
    mk(4, { action: 'ban', duration_s: 7 * 86400, reason: 'Ban evasion', created_at: ago(60 * 90) }),
    mk(3, { action: 'warn', reason: 'Spam', created_at: ago(60 * 100) }),
    mk(2, { action: 'kick', reason: 'Inactive bot account', created_at: ago(60 * 110) }),
    mk(1, { action: 'warn', reason: 'First warning', created_at: ago(60 * 120) }),
];
if (LONG) ALL_CASES[2].target_username = NAME;

const MEMBER_CASES = [
    mk(14, { action: 'timeout', duration_s: 3600, reason: 'Automatic: warn ladder step 1', actor_username: null, actor_label: 'Automatic', actor_kind: 'ladder', automatic: true, ladder_step: 1, parent_case_number: 13, target_user_id: WREN, target_username: NAME, created_at: ago(40) }),
    mk(13, { action: 'warn', reason: 'Invite links to another server in #general', target_user_id: WREN, target_username: NAME, created_at: ago(60 * 24 * 2) }),
    mk(12, { action: 'warn', reason: 'Off-topic in #general', target_user_id: WREN, target_username: NAME, created_at: ago(60 * 24 * 9) }),
    mk(5, { action: 'warn', reason: 'Spam', status: 'revoked', target_user_id: WREN, target_username: NAME, created_at: ago(60 * 24 * 40) }),
];

const SETTINGS = (over: any = {}) => ({
    pending_migration: false, require_reason: s === 'require', confirm_recent_minutes: 10, default_timeout_s: s === 'defaults' ? 600 : null, ban_cleanup_default_s: s === 'defaults' ? 86400 : null,
    reasons: s === 'reasons' ? [{ name: 'Advertising', text: 'Advertising or self-promotion outside the #promo channel' }, { name: 'Slurs', text: 'Slurs or hateful language' }, { name: 'Raid', text: 'Part of a coordinated raid' }] : [],
    ladder: { enabled: true, warn_expiry_days: 30, steps: [{ count: 3, within_days: 30, action: 'timeout', duration_s: 3600 }, { count: 5, within_days: 30, action: 'timeout', duration_s: 86400 }, { count: 7, within_days: 90, action: 'ban', duration_s: 7 * 86400 }] },
    protected_roles: { all: [], kick: [], ban: [], timeout: [], warn: [] }, suggested_ladder: [], mod_log_enabled: false, ...over,
});

let banCalls = 0;
axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const body = config.data ? JSON.parse(config.data) : {};
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    ((window as any).__http ||= []).push([m, url, config.data ?? null]);
    await wait(30);
    if (/\/mod-settings$/.test(url)) return ok(SETTINGS());
    if (/\/members\/[^/]+\/cases$/.test(url)) {
        if (s === 'forbidden') throw rej(403);
        if (s === 'error') throw rej(500);
        if (s === 'pending') return ok({ pending_migration: true, cases: [], next_before: null, open_warns: 0 });
        if (s === 'recent') return ok({ pending_migration: false, cases: [mk(15, { action: 'warn', reason: 'Posting invite links', target_user_id: WREN, target_username: NAME, created_at: ago(2) }), ...MEMBER_CASES.slice(1)], next_before: null, open_warns: 3 });
        return ok({ pending_migration: false, cases: s === 'empty' ? [] : MEMBER_CASES, next_before: null, open_warns: s === 'empty' ? 0 : 3 });
    }
    if (/\/members\/[^/]+\/(warn|kick|ban|mute|softban)$/.test(url) && m === 'post') {
        const kind = url.split('/').pop();
        if (s === 'protected') throw rej(403, { code: 'PROTECTED_ROLE', message: 'That member holds a protected role. Only the server owner can act on them.' });
        if (s === 'recent' && !body.confirm_recent) throw rej(409, { code: 'RECENT_ACTION', message: 'recent', recent: { case_number: 15, action: 'warn', minutes_ago: '2.0' } });
        if (s === 'already' && kind === 'ban' && !body.confirm_duplicate) throw rej(409, { code: 'ALREADY_BANNED', message: 'This member is already banned.' });
        if (s === 'timedout' && kind === 'mute' && !body.confirm_duplicate) throw rej(409, { code: 'ALREADY_TIMED_OUT', message: 'timed out', muted_until: ahead(45) });
        if (d === 'banbyid') {
            banCalls++;
            const id = url.match(/members\/([^/]+)\/ban/)?.[1] ?? '';
            if (id.endsWith('2') && !body.confirm_duplicate) throw rej(409, { code: 'ALREADY_BANNED', message: 'already' });
            if (id.endsWith('3')) throw rej(404, { message: 'User not found' });
            if (id.endsWith('4')) throw rej(403, { code: 'PROTECTED_ROLE', message: 'That member holds a protected role.' });
            return ok({ ok: true, case_number: 40 + banCalls });
        }
        return ok({ ok: true, case_number: 15, warns_open: 3, ladder: kind === 'warn' ? { step: 1, action: 'timeout', duration_s: 3600, case_number: 16, applied: true } : undefined });
    }
    if (/\/cases$/.test(url) && m === 'get') {
        if (s === 'loading') return never();
        if (s === 'error') throw rej(500);
        if (s === 'forbidden') throw rej(403);
        if (s === 'pending') return ok({ pending_migration: true, cases: [], next_before: null });
        let list = s === 'empty' ? [] : ALL_CASES;
        const p = config.params ?? {};
        if (p.action) list = list.filter(c => c.action === p.action);
        if (p.status) list = list.filter(c => c.status === p.status);
        if (p.automatic === 'true') list = list.filter(c => c.automatic);
        if (p.automatic === 'false') list = list.filter(c => !c.automatic);
        if (p.q) { const t = String(p.q).replace(/^#/, '').toLowerCase(); list = list.filter(c => String(c.case_number) === t || (c.reason ?? '').toLowerCase().includes(t) || (c.target_username ?? '').toLowerCase().includes(t)); }
        if (p.before_number) list = list.filter(c => c.case_number < Number(p.before_number));
        const page = list.slice(0, s === 'more' ? 6 : 50);
        return ok({ pending_migration: false, cases: page, next_before: s === 'more' && list.length > 6 ? page[page.length - 1].case_number : null });
    }
    const one = url.match(/\/cases\/(\d+)$/);
    if (one && m === 'get') {
        const c = ALL_CASES.find(x => x.case_number === Number(one[1]));
        if (!c) throw rej(404);
        return ok({ ...c, triggered_cases: c.case_number === 13 ? [ALL_CASES[0]] : [], report: c.case_number === 12 ? { id: 'r1', category: 'spam', status: 'resolved', created_at: ago(60 * 6) } : null });
    }
    if (/\/cases\/\d+$/.test(url) && m === 'patch') return ok({ ok: true, case_number: Number(url.split('/').pop()), status: body.status });
    if (/\/cases\/close$/.test(url)) return ok({ ok: true, closed: body.case_numbers.length, results: body.case_numbers.map((n: number) => ({ case_number: n, status: 'closed' })) });
    if (/\/reports$/.test(url)) return ok([]);
    return ok({});
};

const Backdrop: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep)' }}>
        <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 14 }}>
            {[0, 1, 2].map(i => <div key={i} style={{ width: 46, height: 46, borderRadius: i === 0 ? 16 : 23, background: i === 0 ? 'var(--cl-lume)' : 'var(--cl-border)' }} />)}
        </div>
        <div style={{ flex: 1, minWidth: 0, padding: 24, fontSize: 14, opacity: .7 }}>did you get the build working on the test PC?</div>
        {children}
    </div>
);

// A settings-like content column: the Moderation tab sits in a ~680-760 px wide, scrolling panel.
const Panel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div style={{ position: 'absolute', inset: 0, overflow: 'auto', display: 'flex', justifyContent: 'center', padding: '20px 16px' }}>
        <div data-testid="panel" style={{ width: '100%', maxWidth: 760, minWidth: 0 }} className="mc-harness-panel">{children}</div>
    </div>
);

const perms = (1n << 40n) - 1n;
const Scene: React.FC = () => {
    if (d === 'moderate') {
        return (
            <Backdrop>
                <ModerateMemberDialog
                    action={action} serverId={SID} serverName="Game night" memberId={WREN} memberName={NAME} token="t" myPermissions={perms} isOwner
                    onOpenHistory={() => undefined} onClose={() => ((window as any).__closed = true)} onDone={r => ((window as any).__done = r)}
                />
            </Backdrop>
        );
    }
    if (d === 'banbyid') return <Backdrop><BanByIdDialog serverId={SID} serverName="Game night" token="t" onClose={() => ((window as any).__closed = true)} /></Backdrop>;
    return (
        <Backdrop>
            <Panel>
                <ServerModerationTab server={{ server_id: SID, name: 'Game night' }} token="t" myPermissions={perms} isOwner initialCaseNumber={q.get('case') ? Number(q.get('case')) : null} />
            </Panel>
        </Backdrop>
    );
};

createRoot(document.getElementById('root')!).render(<Scene />);
