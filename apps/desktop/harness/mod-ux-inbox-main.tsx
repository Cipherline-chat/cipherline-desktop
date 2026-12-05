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
import { ModInbox } from '../src/components/modinbox/ModInbox';
import { __resetRosterCache } from '../src/utils/serverRosterCache';

/**
 * Mod inbox QA harness. The REAL ModInbox over an app-like backdrop (server rail + a stand-in list/chat group that the
 * inbox covers, exactly as in Dashboard), network stubbed.
 *   &s=default|empty|error|loading|limited|joinonly|long     state of the stubbed API
 *   &session=0|1  inject this-session safety alerts (default 1)
 *   &theme=dark|light
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const s = q.get('s') ?? 'default';
const theme = q.get('theme') ?? 'dark';
const LONG = s === 'long';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };
try { __resetRosterCache(); } catch {}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const never = () => new Promise<never>(() => {});
const rej = (status: number, data: any = {}) => Object.assign(new Error('Request failed ' + status), { isAxiosError: true, response: { status, data, headers: {} } });
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1);
const ME = uid(2);

const CHANNELS = [{ channel_id: uid(101), name: 'general' }, { channel_id: uid(102), name: 'lfg' }, { channel_id: uid(103), name: 'off-topic-and-memes-and-everything-else' }, { channel_id: uid(104), name: 'trap-do-not-post' }];
const MEMBERS = [
    { user_id: uid(11), username: LONG ? 'Wren the Extraordinarily Long-Named Cartographer of Westmarch' : 'Wren', nickname: null, discriminator: 7, avatar_url: null, status: 'online', joined_at: ago(60 * 24 * 3), muted_until: null, role_ids: [] },
    { user_id: uid(12), username: 'Leo', nickname: null, discriminator: 8, avatar_url: null, status: 'online', joined_at: ago(60 * 24 * 90), muted_until: null, role_ids: [] },
    { user_id: uid(13), username: 'Mira', nickname: null, discriminator: 9, avatar_url: null, status: 'off', joined_at: ago(60 * 24 * 40), muted_until: null, role_ids: [] },
    { user_id: uid(14), username: 'Kenji', nickname: null, discriminator: 10, avatar_url: null, status: 'online', joined_at: ago(60 * 24 * 400), muted_until: null, role_ids: [] },
];

const REPORTS = s === 'empty' || s === 'joinonly' ? [] : [
    { id: 'r1', channel_id: uid(101), channel_name: 'general', message_id: uid(201), target_user_id: uid(11), target_username: MEMBERS[0].username, category: 'spam', status: 'open', claimed_by: uid(14), claimed_by_username: 'Kenji', created_at: ago(31), resolved_at: null, other_reports: 2 },
    { id: 'r2', channel_id: uid(102), channel_name: 'lfg', message_id: uid(202), target_user_id: uid(12), target_username: 'Leo', category: 'harassment', status: 'open', claimed_by: null, claimed_by_username: null, created_at: ago(120), resolved_at: null, other_reports: 0 },
    { id: 'r3', channel_id: uid(103), channel_name: 'off-topic-and-memes-and-everything-else', message_id: uid(203), target_user_id: uid(13), target_username: 'Mira', category: 'impersonation', status: 'open', claimed_by: ME, claimed_by_username: 'Dawson', created_at: ago(60 * 5), resolved_at: null, other_reports: 0 },
];
const DONE = [
    { id: 'd1', channel_id: uid(101), channel_name: 'general', message_id: uid(211), target_user_id: uid(12), target_username: 'Leo', category: 'spam', status: 'resolved', claimed_by: null, claimed_by_username: null, created_at: ago(60 * 30), resolved_at: ago(60 * 28), other_reports: 0 },
    { id: 'd2', channel_id: uid(101), channel_name: 'general', message_id: uid(212), target_user_id: uid(13), target_username: 'Mira', category: 'hate', status: 'dismissed', claimed_by: null, claimed_by_username: null, created_at: ago(60 * 50), resolved_at: ago(60 * 49), other_reports: 0 },
];
const ALERTS = s === 'empty' || s === 'joinonly' ? [] : [{ id: 'a1', channel_id: uid(101), message_id: uid(204), flags: 2, status: 'open', first_at: ago(9), last_at: ago(8) }];
const JOINERS = s === 'empty' ? [] : [
    { id: 'j1', user_id: uid(21), username: 'newbie_77', discriminator: 4412, reason: 'gate_age', gate_results: {}, status: 'pending', created_at: ago(12), decided_at: null, account_created_at: ago(60 * 5), email_verified: false },
    { id: 'j2', user_id: uid(22), username: 'rae_alt', discriminator: 12, reason: 'approval_required', gate_results: {}, status: 'pending', created_at: ago(8), decided_at: null, account_created_at: ago(60 * 24 * 40), email_verified: true },
    { id: 'j3', user_id: uid(23), username: 'quill', discriminator: 9, reason: 'lockdown', gate_results: {}, status: 'pending', created_at: ago(3), decided_at: null, account_created_at: ago(60 * 24 * 400), email_verified: true },
];

axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    ((window as any).__http ||= []).push([m, url, config.data ?? null]);
    await wait(30);
    if (/\/reports$/.test(url) && m === 'get') {
        if (s === 'error') throw rej(500);
        if (s === 'loading') return never();
        if (s === 'limited') throw rej(403);
        const st = config.params?.status ?? 'open';
        return ok(st === 'open' ? REPORTS : DONE.filter(r => r.status === st));
    }
    if (/\/reports\/[^/]+$/.test(url) && m === 'patch') return ok({ ok: true });
    if (/\/mod-alerts$/.test(url)) return ok({ alerts: ALERTS });
    if (/\/join-requests$/.test(url)) return ok(JOINERS);
    if (/\/join-requests\/decide$/.test(url) || /\/decide$/.test(url)) return ok({ decided: 3 });
    if (/\/needs-attention$/.test(url)) return ok({ total: 5, open_reports: REPORTS.length, pending_join_requests: JOINERS.length, lockdown_active: false, paused_automations: [], runner_error_streaks: [], schedules_running_low: [] });
    if (/\/members\/[^/]+\/cases$/.test(url)) {
        return ok([
            { case_number: 58, action: 'timeout', duration_s: 3600, actor_username: 'Kenji', created_at: ago(20), reason_public: 'Posting invite links again after a warning' },
            { case_number: 57, action: 'warn', actor_username: 'Kenji', created_at: ago(35), reason_public: 'Invite links to another server in #general' },
            { case_number: 41, action: 'warn', actor_username: 'Priya', created_at: ago(60 * 48), reason_public: null },
        ]);
    }
    if (/\/servers\/[^/]+\/members$/.test(url)) return ok(MEMBERS);
    if (/\/servers\/[^/]+\/roles$/.test(url)) return ok([]);
    return ok({});
};

// A fake list + chat group underneath, so the inbox covers something exactly like it does in the app.
const Backdrop = () => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep)' }}>
        <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 14 }}>
            {[0, 1, 2, 3].map(i => <div key={i} style={{ width: 46, height: 46, borderRadius: i === 0 ? 16 : 23, background: i === 0 ? 'var(--cl-lume)' : 'var(--cl-border)' }} />)}
        </div>
        <div className="app-callgroup" style={{ flex: 1, minWidth: 0, display: 'grid', gridTemplateColumns: '268px 1fr', position: 'relative', overflow: 'hidden' }}>
            <div style={{ borderRight: '1px solid var(--cl-border)', padding: '16px 14px', fontSize: 14 }}># general<br /># announcements</div>
            <div style={{ padding: 24, fontSize: 14, opacity: .7 }}>did you get the build working on the test PC?</div>
            <ModInbox
                serverId={SID} serverName="Game night" token="t" userId={ME} deviceId="dev-1"
                myPermissions={s === 'limited' ? 1n << 4n : (1n << 40n) - 1n} isOwner={s !== 'limited'}
                channels={CHANNELS}
                onClose={() => ((window as any).__closed = true)}
                onJumpToChannel={() => ((window as any).__jumped = true)}
                onOpenHistory={() => ((window as any).__history = true)}
                onOpenSafetySettings={() => ((window as any).__safety = true)}
            />
        </div>
    </div>
);

if (q.get('session') !== '0' && s !== 'empty' && s !== 'joinonly' && s !== 'error' && s !== 'loading' && s !== 'limited') {
    // Gateway-only alerts reach the inbox as window events, exactly as useRealtime dispatches them.
    setTimeout(() => {
        window.dispatchEvent(new CustomEvent('cipherline:safety_alert', { detail: { server_id: SID, kind: 'honeypot_trip', user_id: uid(11), channel_id: uid(104), action: 'ban', applied: true } }));
        window.dispatchEvent(new CustomEvent('cipherline:safety_alert', { detail: { server_id: SID, kind: 'raid_detected', joins_last_minute: 18 } }));
    }, 400);
}

createRoot(document.getElementById('root')!).render(<Backdrop />);
