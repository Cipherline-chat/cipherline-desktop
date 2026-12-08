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
import { CloudReviewHost } from '../src/components/mcp/CloudReviewHost';
import { CloudAiSettings } from '../src/components/settings/CloudAiSettings';

/**
 * Cloud AI connector QA harness (docs/plans/cloud-mcp.md section 8). The REAL components, network stubbed:
 *   ?d=review   &s=normal|long|replan|direct   CloudReviewHost -> AiChangeReview (a change set drafted by "ChatGPT" on the web; `direct` adds edits, a delete and a member action)
 *   ?d=pill     &s=normal                   the waiting pill (after Esc)
 *   ?d=settings &s=list|long|empty|error|loading|unavailable|broken   Settings -> Advanced: CloudAiSettings
 *   &theme=dark|light
 * `broken` is the positive control for the layout check: it forces the address box 1400 px wide.
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const d = q.get('d') ?? 'review';
const s = q.get('s') ?? 'normal';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = uid(1);
const CS = '3f2a9c10-7d4e-4b1a-9c3e-5a6b7c8d9e0f';
const LONG = s === 'long';
const DIRECT = s === 'direct';
const DIRECT_ROWS = [
    { key: 'edit_channel:c_general', kind: 'edit', text: 'Change #general', lines: ['Name: general → lobby', 'Icon: none → megaphone'], red: false },
    { key: 'delete_channel:c_old', kind: 'delete', text: 'Delete the text channel #old-raids-archive-from-last-season and all its messages', lines: [], red: true },
    { key: 'member:m_1:ban', kind: 'member', text: 'Ban Ada Lovelace-Byron (@ada_the_original_counting_machine) for 7 days. Reason: posting the same invite link in every channel', lines: [], red: true },
];
const LONG_SERVER = 'The Extraordinarily Long-Named Cartographers of Westmarch Guild Hall';
const LONG_CLIENT = 'ChatGPT Enterprise Workspace Assistant for Westmarch Guilds'; // the API's 60-char cut
const LONG_NOTE = 'Setting up announcements, a mods role and a lockdown for the Extraordinarily Long-Named Cartographers of Westmarch with a long explanation that keeps going to test how the note wraps https://example.com/a/very/long/path/that/should/wrap/inside/the/window/and/not/overflow';

const plan = (more: boolean) => ({
    ops: [
        { op: 'create_category', ref: 'k:info', name: LONG ? 'Information and announcements for everyone in the guild' : 'Information' },
        { op: 'create_channel', ref: 'c:announcements', name: LONG ? 'announcements-and-community-events-for-the-whole-server' : 'announcements', kind: 'text', category: 'k:info' },
        { op: 'create_channel', ref: 'c:rules', name: 'rules', kind: 'text', category: 'k:info' },
        { op: 'update_role', ref: 'r:mods', id: uid(23), name: 'Mods', fields: [{ field: 'permissions', from: ['SEND_MESSAGES'], to: ['SEND_MESSAGES', 'KICK_MEMBERS'] }] },
        ...(more ? [{ op: 'create_channel', ref: 'c:raid-signups', name: 'raid-signups', kind: 'text', category: 'k:info' }] : []),
    ],
    left_alone: [], matched: { roles: {}, categories: {}, channels: {}, menus: {}, automations: {} },
    counts: { new_roles: 0, new_categories: 1, new_channels: more ? 3 : 2, new_automations: 0, new_role_menus: 0, changed: 1, conflicts: 0, blocked: 0 }, warnings: [],
});
const payload = (more = false) => ({
    can_apply: true, problems: [], plan_fingerprint: more ? 'apifp2.rules1' : 'apifp1.rules1', title: 'Changes proposed by an AI assistant', server_name: LONG ? LONG_SERVER : 'Raid Night', plan: plan(more),
    warnings: LONG ? ['Heads up: the welcome card links to https://example.com/an/extremely/long/link/that/has/no/spaces/at/all/and/keeps/going/and/going'] : [],
    filters: [{ text: LONG ? 'Turn on invite links and block every link to ' + 'https://example.com/an/extremely/long/link/that/has/no/spaces' : 'Turn on invite links', kind: 'add', red: false }],
    words: null, lockdown: { action: 'start', text: 'Start a lockdown' },
    dangerous: ['The role Mods would gain: kick members.', 'A lockdown would start: new members cannot join and nobody below Mods can post.', ...(DIRECT ? DIRECT_ROWS.filter((r) => r.red).map((r) => r.text) : [])],
    dangerous_groups: ['structure', 'lockdown', ...(DIRECT ? DIRECT_ROWS.filter((r) => r.red).map(() => 'direct') : [])],
    direct: DIRECT ? DIRECT_ROWS : [],
    changes: (more ? 7 : 6) + (DIRECT ? DIRECT_ROWS.length : 0),
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let applies = 0;
const cloudApi: any = {
    listAwaiting: async () => (d === 'settings' ? [] : [{
        id: CS, connection_id: 'c1', client_name: LONG ? LONG_CLIENT : 'ChatGPT', server_id: SID, new_server: false, note: LONG ? LONG_NOTE : 'Adding an announcements channel, a rules channel and a lockdown for raid night.',
        items: [{ key: 'channel:announcements', tool: 'upsert_channel', args: { server_id: SID, name: 'announcements' } },
            ...(DIRECT ? [{ key: 'member:m_1:ban', tool: 'member_action', args: { server_id: SID, member: 'm_1', member_user_id: uid(77), action: 'ban', duration_seconds: 7 * 86400 } }] : [])], requested_at: Date.now() - 60_000, expires_at: Date.now() + 24 * 3600_000,
    }]),
    claim: async () => null, reject: async () => undefined, result: async () => undefined, release: async () => undefined,
    connections: async () => [], updateConnection: async () => undefined, disconnect: async () => undefined,
};
let plans = 0;
const deps: any = {
    plan: async () => { plans++; await wait(50); return { ok: true, data: payload(plans > 1) }; },
    apply: async () => { applies++; await wait(50); return s === 'replan' && applies === 1 ? { ok: false, status: 409, code: 'BLUEPRINT_CONFLICT' } : { ok: true, data: { title: 'x', counts: {}, ref_map: {}, warnings: [], steps: {}, server_id: SID } }; },
    sleep: async () => undefined,
};

// ── network: GET /ai/connections (the settings card) ──
const day = 24 * 3600_000;
const CONNS = s === 'long'
    ? [
        { id: 'c1', client_name: 'Claude for the Extraordinarily Long-Named Cartographers of Westmarch Guild Hall Workspace', created_at: new Date(Date.now() - 20 * day).toISOString(), last_used_at: new Date(Date.now() - day).toISOString(), server_scope: 'selected', server_ids: [SID, uid(2), uid(3)], servers: [{ id: SID, name: LONG_SERVER }, { id: uid(2), name: 'Raid Night' }, { id: uid(3), name: 'Another server with a pretty long name for wrapping' }] },
        { id: 'c2', client_name: 'ChatGPT', created_at: new Date(Date.now() - 2 * day).toISOString(), last_used_at: null, server_scope: 'all', server_ids: [], servers: [] },
    ]
    : [
        { id: 'c1', client_name: 'Claude', created_at: new Date(Date.now() - 20 * day).toISOString(), last_used_at: new Date(Date.now() - day).toISOString(), server_scope: 'selected', server_ids: [SID], servers: [{ id: SID, name: 'Raid Night' }] },
        { id: 'c2', client_name: 'ChatGPT', created_at: new Date(Date.now() - 2 * day).toISOString(), last_used_at: null, server_scope: 'all', server_ids: [], servers: [] },
    ];
const rej = (status: number) => Object.assign(new Error('Request failed ' + status), { isAxiosError: true, response: { status, data: {}, headers: {} } });
axios.defaults.adapter = async (config: any) => {
    const url = String(config.url ?? '');
    const m = String(config.method ?? 'get').toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    await wait(40);
    if (/\/ai\/connections$/.test(url) && m === 'get') {
        if (s === 'loading') return new Promise(() => undefined) as any;
        if (s === 'error') throw rej(500);
        if (s === 'unavailable') throw rej(404);
        return ok(s === 'empty' ? [] : CONNS);
    }
    if (/\/ai\/connections\//.test(url)) return ok({ ok: true });
    if (/\/servers$/.test(url)) return ok([]);
    return ok({});
};

if (s === 'broken') {
    const st = document.createElement('style');
    st.textContent = '[data-testid="cloud-ai-url"]{white-space:pre!important;min-width:1400px!important}';
    document.head.appendChild(st);
}

// An app-shaped backdrop (rail, channel list, chat, member list) so the window and the pill sit over something real-looking.
const Backdrop: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep)' }}>
        <div style={{ width: 72, flex: 'none', background: 'var(--cl-abyss)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, paddingTop: 14 }}>
            {[0, 1, 2].map((i) => <div key={i} style={{ width: 46, height: 46, borderRadius: i === 0 ? 16 : 23, background: i === 0 ? 'var(--cl-lume)' : 'var(--cl-border)' }} />)}
        </div>
        <div style={{ width: 240, flex: 'none', borderRight: '1px solid var(--cl-border)', padding: 16 }}><b>Raid Night</b><div style={{ marginTop: 12, opacity: 0.7 }}># general<br /># raids<br /># off-topic</div></div>
        <div data-testid="chat" style={{ flex: 1, minWidth: 0, padding: 16 }}># general<div style={{ marginTop: 12, opacity: 0.7 }}>Ada: tonight at 8?</div></div>
        <div style={{ width: 240, flex: 'none', borderLeft: '1px solid var(--cl-border)', padding: 16, opacity: 0.7 }}>Members — 12</div>
        {children}
    </div>
);

const Settings: React.FC = () => (
    <div className="sd-root">
        <div className="sd-deck">
            <div className="sd-gauge" />
            <main className="sd-main">
                <div className="sd-col" data-testid="settings-col">
                    <header className="sd-chead"><h1 style={{ margin: 0 }}>Advanced</h1></header>
                    <CloudAiSettings />
                </div>
            </main>
        </div>
    </div>
);

const Scene: React.FC = () => {
    if (d === 'settings') return <Settings />;
    return <Backdrop><CloudReviewHost token="harness-token" userId="me" api={cloudApi} deps={deps} /></Backdrop>;
};

createRoot(document.getElementById('root')!).render(<Scene />);
