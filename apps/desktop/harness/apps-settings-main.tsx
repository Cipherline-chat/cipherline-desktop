/* eslint-disable -- visual harness, not shipped */
/**
 * Server Settings → Apps and bots → Apps harness (apps-store S1, render 03). The REAL ServerSettingsModal opened on the
 * new Apps page, the REAL App settings dialog behind its button, over a stubbed API (axios adapter).
 *   ?s=full|empty|loading|error|narrow-names   ?theme=dark|light   ?broken=1|2 (negative controls: wide row | cut pill)
 * Bots and Webhooks need the bot platform's crypto bridge, which this page has not got, so the rail shows Apps only
 * here; their visibility rules are unchanged from before.
 */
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
import * as engine from '../src/theme/engine';
import React from 'react';
import axios from 'axios';
import { ServerSettingsModal } from '../src/components/server/ServerSettingsModal';
import type { MiniappManifest } from '../src/miniapps/contract';

const q = new URLSearchParams(location.search);
const s = q.get('s') ?? 'full';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };
if (q.get('broken') === '1') {
    const st = document.createElement('style');
    st.textContent = '.mapp-row{min-width:1400px!important}';
    document.head.appendChild(st);
} else if (q.get('broken') === '2') {
    // The pre-fix add cards: 260px columns and a shrinking phone pill ("Not available on phor").
    const st = document.createElement('style');
    st.textContent = '.mapp-admin-grid{grid-template-columns:repeat(auto-fill,minmax(260px,1fr))!important}.mapp-admin-avail .mapp-phone-pill{flex:0 1 auto!important}';
    document.head.appendChild(st);
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SID = U(1), ME = U(7), CAT = U(5);
const long = s === 'narrow-names';
const mf = (id: string, name: string, desc: string, extra: Partial<MiniappManifest> = {}): MiniappManifest => ({
    manifest_version: 1, id, name, version: '1.0.0', description: desc, icon: 'icon.png', age_rating: '0+', kind: 'on_device', bridge: 1,
    entry: 'index.html', platforms: ['desktop'], sessions: { shared: true }, layouts: ['full'], capabilities: ['storage'],
    actions: [{ id: 'use', label: 'Use it', default: 'everyone' }], settings: [], ...extra,
} as MiniappManifest);
const APPS: Record<string, MiniappManifest> = {
    'cl.watchparty': mf('cl.watchparty', long ? 'Watch Party With An Extremely Long Name For Testing' : 'Watch Party', 'Watch videos together, in sync.', { platforms: ['desktop', 'phone'] } as any),
    'cl.calendar': mf('cl.calendar', 'Event Calendar', 'Plan events, collect RSVPs and post reminders.', { actions: [{ id: 'use', label: 'Use it', default: 'everyone' }, { id: 'post', label: 'Post reminder cards', default: 'managers', risky: true }] } as any),
    'cl.soundboard': mf('cl.soundboard', 'Soundboard', 'Short sounds everyone in a call can play.'),
    'cl.board': mf('cl.board', 'Whiteboard', 'Draw together on one big board.'),
    'cl.polls': mf('cl.polls', 'Polls', 'Ask the server a question and see the answers live.'),
};
const rel = (app: string, v = '1.0.0') => `rel-${app}-${v}`;
const installs = s === 'empty' ? [] : [
    { app: 'cl.watchparty', ch: 'Watch Party', v: '1.2.0', bytes: 0 },
    { app: 'cl.calendar', ch: long ? 'events-and-announcements-for-the-whole-community-calendar' : 'Events', v: '1.1.0', bytes: 2_100_000, pending: '1.2.0' },
    { app: 'cl.soundboard', ch: 'Sounds', v: '1.0.0', bytes: 12_600_000 },
].map((x, i) => ({
    install_id: U(100 + i), channel_id: U(200 + i), app_id: x.app, release_id: rel(x.app, x.v), pending_release_id: x.pending ? rel(x.app, x.pending) : null,
    capabilities: ['storage'], settings: {}, storage_cap_bytes: null, stored_bytes: x.bytes, created_at: '2026-12-12T00:00:00Z', can_use: true, can_manage: true,
    _ch: x.ch,
}));

const never = () => new Promise<never>(() => {});
const rej = (status: number, data: any = {}) => Object.assign(new Error('Request failed ' + status), { isAxiosError: true, response: { status, data, headers: {} } });
axios.defaults.adapter = (async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method ?? 'get').toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config, request: {} });
    await new Promise(r => setTimeout(r, 30));
    if (url.endsWith('/miniapps/me')) return ok({ enabled: true, can_install: true });
    if (url.endsWith('/miniapps/catalog')) {
        if (s === 'loading') return never();
        if (s === 'error') throw rej(500);
        return ok({ apps: Object.keys(APPS).map(a => ({ app_id: a, release_id: rel(a) })) });
    }
    if (/\/miniapps\/servers\/[^/]+\/installs$/.test(url)) return ok({ installs: installs.map(({ _ch, ...r }) => r) });
    const rm = url.match(/\/miniapps\/releases\/(rel-([^/]+)-([\d.]+))$/);
    if (rm) return ok({ release_id: rm[1], app_id: rm[2], version: rm[3], bundle_hash: 'h', manifest: { ...APPS[rm[2]], version: rm[3] } });
    if (/\/installs\/[^/]+\/grants$/.test(url)) return ok({ grants: {} });
    if (/\/installs\/[^/]+\/access$/.test(url)) return ok({ actions: [], overrides: [], me: { use: true, manage: true, actions: [] } });
    if (/\/servers\/[^/]+\/channels$/.test(url)) return ok(installs.map(i => ({ channel_id: i.channel_id, name: i._ch, kind: 'miniapp', parent_category_id: CAT })));
    if (/\/needs-attention$/.test(url)) return ok({ total: 0, pending_join_requests: 0, open_reports: 0, lockdown_active: false, paused_automations: [], runner_error_streaks: [], schedules_running_low: [] });
    if (/\/(roles|emojis|invites|stickers|members|overrides)$/.test(url)) return ok([]);
    if (url.endsWith('/me/permissions')) return ok({ permissions: '-1' });
    return ok({});
}) as any;

const perms = (1n << 40n) - 1n;
const SERVER: any = {
    server_id: SID, name: 'Pixel Farm Co-op', description: '', icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: ME, created_at: '2025-01-01T00:00:00Z', default_notification_level: 'all', system_channel_id: null,
};

function App() {
    return (
        <>
            <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep, #0B0F1E)' }}>
                <div style={{ width: 72, background: 'var(--cl-abyss, #070A15)' }} />
                <div style={{ flex: 1 }} />
            </div>
            <ServerSettingsModal server={SERVER} token="t" userId={ME} myPermissions={perms} onClose={() => undefined} onServerUpdated={() => undefined}
                tabRequest={{ tab: 'miniapps', nonce: 1 }} onOpenModInbox={() => undefined} friendStatuses={{}} presenceAuthoritative />
        </>
    );
}
createRoot(document.getElementById('root')!).render(<App />);
(window as any).__ready = true;
