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
import '../src/styles/moderation-screen.css';
import { loadWebFonts } from '../src/utils/webFonts';
import * as engine from '../src/theme/engine';
import React from 'react';
import axios from 'axios';
import { ModInbox } from '../src/components/modinbox/ModInbox';
import { ToastProvider } from '../src/contexts/ToastContext';
// The in-memory store the app's own `utils/secureLocalStore` imports are aliased to (vite config), so seeded marks are what it reads.
import { secureLocalStore } from './dialogs-wave3-stubs';
import { __resetRosterCache } from '../src/utils/serverRosterCache';

/**
 * Email-style rows QA harness (INBOX-EMAIL-SPEC). The REAL ModInbox and the REAL ToastProvider (so Delete's Undo toast renders),
 * inside a stand-in for the Moderation screen laid over the list + chat group, with the member list open on the right: at a
 * 1000 px window that leaves the screen ~650 px, exactly the narrow case the app has.
 *   &members=0       member list closed (wider pane)
 *   &read=none|some  seed read marks: none = everything unread, some (default) = a mix
 *   &theme=dark|light
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const theme = q.get('theme') ?? 'dark';
const membersOpen = q.get('members') !== '0';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };
try { __resetRosterCache(); } catch {}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1);
const ME = uid(2);

const CHANNELS = [{ channel_id: uid(101), name: 'general' }, { channel_id: uid(102), name: 'lfg' }, { channel_id: uid(103), name: 'off-topic-and-memes-and-everything-else' }, { channel_id: uid(104), name: 'trap-do-not-post' }];
const MEMBERS = [
    { user_id: uid(11), username: 'Wren the Extraordinarily Long-Named Cartographer', nickname: null, discriminator: 7, avatar_url: null, status: 'online', joined_at: ago(60 * 24 * 3), muted_until: null, role_ids: [] },
    { user_id: uid(12), username: 'Leo', nickname: null, discriminator: 8, avatar_url: null, status: 'online', joined_at: ago(60 * 24 * 90), muted_until: null, role_ids: [] },
    { user_id: uid(13), username: 'Mira', nickname: null, discriminator: 9, avatar_url: null, status: 'off', joined_at: ago(60 * 24 * 40), muted_until: null, role_ids: [] },
    { user_id: uid(14), username: 'Kenji', nickname: null, discriminator: 10, avatar_url: null, status: 'online', joined_at: ago(60 * 24 * 400), muted_until: null, role_ids: [] },
];

// Mutable server state, so Delete / Undo / Reopen really change what the next GET returns.
const reports: any[] = [
    { id: 'r1', channel_id: uid(101), channel_name: 'general', message_id: uid(201), target_user_id: uid(11), target_username: MEMBERS[0].username, category: 'spam', status: 'open', claimed_by: uid(14), claimed_by_username: 'Kenji', created_at: ago(31), resolved_at: null, other_reports: 2 },
    { id: 'r2', channel_id: uid(102), channel_name: 'lfg', message_id: uid(202), target_user_id: uid(12), target_username: 'Leo', category: 'harassment', status: 'open', claimed_by: null, claimed_by_username: null, created_at: ago(120), resolved_at: null, other_reports: 0 },
    { id: 'r3', channel_id: uid(103), channel_name: 'off-topic-and-memes-and-everything-else', message_id: uid(203), target_user_id: uid(13), target_username: 'Mira', category: 'impersonation', status: 'open', claimed_by: ME, claimed_by_username: 'Dawson', created_at: ago(60 * 5), resolved_at: null, other_reports: 0 },
    { id: 'd1', channel_id: uid(101), channel_name: 'general', message_id: uid(211), target_user_id: uid(12), target_username: 'Leo', category: 'spam', status: 'resolved', claimed_by: null, claimed_by_username: null, created_at: ago(60 * 30), resolved_at: ago(60 * 28), other_reports: 0 },
];
const alerts: any[] = [
    { id: 'a1', channel_id: uid(101), message_id: uid(204), flags: 2, status: 'open', first_at: ago(9), last_at: ago(8) },
    { id: 'a2', channel_id: uid(102), message_id: uid(205), flags: 1, status: 'open', first_at: ago(200), last_at: ago(200) },
];
const JOINERS = [
    { id: 'j1', user_id: uid(21), username: 'newbie_77', discriminator: 4412, reason: 'gate_age', gate_results: {}, status: 'pending', created_at: ago(12), decided_at: null, account_created_at: ago(60 * 5), email_verified: false },
    { id: 'j2', user_id: uid(22), username: 'rae_alt', discriminator: 12, reason: 'approval_required', gate_results: {}, status: 'pending', created_at: ago(8), decided_at: null, account_created_at: ago(60 * 24 * 40), email_verified: true },
];
const safety: any[] = [
    { id: uid(301), kind: 'raid_detected', user_id: null, channel_id: null, detail: { joins_last_minute: 18 }, created_at: ago(4), status: 'open' },
    { id: uid(302), kind: 'honeypot_trip', user_id: uid(11), channel_id: uid(104), detail: { action: 'ban', applied: true }, created_at: ago(90), status: 'open' },
];

// Read marks: r2 and a2 were read earlier; everything else is new.
if (q.get('read') !== 'none') {
    secureLocalStore.setItem(`cl_mi_read_v1_${ME}_${SID}`, JSON.stringify({ 'report:r2': Date.now() - 60_000, 'automod:a2': Date.now() - 60_000, [`safety:honeypot_trip:${uid(302)}`]: Date.now() - 60_000 }));
}

axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    const body = config.data ? JSON.parse(config.data) : null;
    ((window as any).__http ||= []).push([m, url, body]);
    await wait(40);
    if (/\/reports$/.test(url) && m === 'get') { const st = config.params?.status ?? 'open'; return ok(reports.filter(r => r.status === st)); }
    let mm = /\/reports\/([^/]+)$/.exec(url);
    if (mm && m === 'patch') { const r = reports.find(x => x.id === mm![1]); if (r && body?.status) { r.status = body.status; r.resolved_at = body.status === 'open' ? null : new Date().toISOString(); } if (r && typeof body?.claim === 'boolean') { r.claimed_by = body.claim ? ME : null; r.claimed_by_username = body.claim ? 'Dawson' : null; } return ok({ ok: true }); }
    if (/\/mod-alerts$/.test(url)) return ok({ alerts: alerts.filter(a => a.status === 'open') });
    mm = /\/mod-alerts\/([^/]+)\/dismiss$/.exec(url);
    if (mm) { const a = alerts.find(x => x.id === mm![1]); if (a) a.status = 'dismissed'; return ok({ ok: true }); }
    if (/\/safety-alerts$/.test(url)) return ok({ alerts: safety.filter(a => a.status === 'open') });
    mm = /\/safety-alerts\/([^/]+)\/dismiss$/.exec(url);
    if (mm) { const a = safety.find(x => x.id === mm![1]); if (a) a.status = 'done'; return ok({ ok: true }); }
    if (/\/join-requests$/.test(url)) return ok(JOINERS);
    if (/\/needs-attention$/.test(url)) return ok({ total: 5 });
    if (/\/members\/[^/]+\/cases$/.test(url)) return ok([{ case_number: 58, action: 'timeout', duration_s: 3600, actor_username: 'Kenji', created_at: ago(20), reason_public: 'Posting invite links again' }]);
    if (/\/servers\/[^/]+\/members$/.test(url)) return ok(MEMBERS);
    if (/\/servers\/[^/]+\/roles$/.test(url)) return ok([]);
    return ok({});
};

const Backdrop = () => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep)' }}>
        <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 14 }}>
            {[0, 1, 2, 3].map(i => <div key={i} style={{ width: 46, height: 46, borderRadius: i === 0 ? 16 : 23, background: i === 0 ? 'var(--cl-lume)' : 'var(--cl-border)' }} />)}
        </div>
        <div className="app-callgroup" style={{ flex: 1, minWidth: 0, display: 'grid', gridTemplateColumns: '240px 1fr', position: 'relative', overflow: 'hidden' }}>
            <div style={{ borderRight: '1px solid var(--cl-border)', padding: '16px 14px', fontSize: 14 }}># general<br /># announcements</div>
            <div style={{ padding: 24, fontSize: 14, opacity: .7 }}>did you get the build working on the test PC?</div>
            {/* Stand-in for components/moderation/ModerationScreen: its header, then the Inbox tab's body. */}
            <div className="mod-screen">
                <div className="mod-screen-head"><span className="mod-screen-ico" /><h2 className="mod-screen-title">Moderation <span className="mod-screen-srv">Game night</span></h2></div>
                <div className="mod-screen-body">
                    <ModInbox
                        serverId={SID} serverName="Game night" token="t" userId={ME} deviceId="dev-1"
                        myPermissions={(1n << 40n) - 1n} isOwner channels={CHANNELS}
                        onClose={() => ((window as any).__closed = true)}
                        onJumpToChannel={() => ((window as any).__jumped = true)}
                        onOpenHistory={() => ((window as any).__history = true)}
                        onOpenSafetySettings={() => ((window as any).__safety = true)}
                    />
                </div>
            </div>
        </div>
        {membersOpen && (
            <div style={{ width: 278, flex: 'none', borderLeft: '1px solid var(--cl-border)', background: 'var(--cl-deep)', padding: '16px 14px', fontSize: 13, color: 'var(--cl-muted)' }}>
                ONLINE — 3<br />Wren<br />Leo<br />Kenji
            </div>
        )}
    </div>
);

createRoot(document.getElementById('root')!).render(<ToastProvider><Backdrop /></ToastProvider>);
