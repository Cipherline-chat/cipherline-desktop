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

/**
 * Insights QA harness: the REAL Server Settings dock on the Insights tab, network stubbed.
 *   ?s=ready|small|empty|error|loading|tzbad   &theme=dark|light
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
const s = q.get('s') ?? 'ready';
const theme = q.get('theme') ?? 'dark';
void (engine as any).setThemePreference?.(theme, {});
document.documentElement.setAttribute('data-theme', theme);
(window as any).electronAPI = { platform: 'windows' };

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const never = () => new Promise<never>(() => {});
const rej = (status: number, data: any = {}) => Object.assign(new Error('Request failed ' + status), { isAxiosError: true, response: { status, data, headers: {} } });
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A believable week: quiet nights (low bucket), lunchtime bumps, busy evenings, a Friday / Saturday night peak. Deterministic. */
function week(scale: number): (number | null)[][] {
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    return Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => {
        const weekend = d >= 5;
        let base = h < 6 ? 2 : h < 9 ? 8 : h < 12 ? 22 : h < 14 ? 34 : h < 17 ? 26 : h < 19 ? 40 : h < 23 ? 70 : 30;
        if (weekend && h >= 10 && h < 17) base += 25;
        if ((d === 4 || d === 5) && h >= 20 && h < 23) base += 60;
        if (weekend && h < 3) base += 18;
        const n = Math.round(base * scale * (0.75 + rnd() * 0.5));
        return n >= 10 ? n : null;
    }));
}
const joins = () => { const g = week(0.06); g[5][15] = 14; g[2][19] = 11; return g; };

const CHANNELS = [
    { channel_id: uid(31), name: 'general', kind: 'text' }, { channel_id: uid(32), name: 'announcements', kind: 'text' },
    { channel_id: uid(33), name: 'off-topic', kind: 'text' }, { channel_id: uid(34), name: 'Lounge', kind: 'huddle' },
];

axios.defaults.adapter = async (config: any) => {
    const url = String(config.url).replace(/^.*\/v1/, '');
    const m = String(config.method).toLowerCase();
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    await wait(30);
    if (/\/insights\/activity-heatmap$/.test(url)) {
        const p = config.params ?? {};
        if (s === 'loading') return never();
        if (s === 'error') throw rej(500);
        if (s === 'tzbad' && p.tz !== 'UTC') throw rej(400, { code: 'UNKNOWN_TIME_ZONE' });
        await wait(250);
        const days = Number(p.days ?? 28);
        const scale = (s === 'small' ? 0.35 : 1) * (days / 28) * (p.channel_id ? 0.5 : 1);
        return ok({
            days, tz: p.tz, channel_id: p.channel_id ?? null, from: '2026-10-31T12:00:00.000Z', to: '2026-11-28T12:00:00.000Z', min_cell: 10,
            messages: s === 'empty' ? week(0) : week(scale), joins: p.channel_id ? null : (s === 'empty' ? week(0) : joins()), channels_counted: p.channel_id ? 1 : 3,
        });
    }
    if (/\/servers\/[^/]+\/channels$/.test(url)) return ok(CHANNELS);
    if (/\/needs-attention$/.test(url)) return ok({ total: 0, pending_join_requests: 0, open_reports: 0, lockdown_active: false, paused_automations: [], runner_error_streaks: [], schedules_running_low: [] });
    if (/\/(channels|roles|emojis|invites|members|bans)$/.test(url)) return ok([]);
    return ok({});
};

const SERVER: any = {
    server_id: 's-1', name: 'Game night', description: 'Weekly board games.', icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: 'me', created_at: new Date().toISOString(), default_notification_level: 'all', system_channel_id: null,
};

const Backdrop = () => (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'Nunito, sans-serif', color: 'var(--cl-text)', background: 'var(--cl-deep, #0B0F1E)' }}>
        <div style={{ width: 72, background: 'var(--cl-abyss, #070A15)' }} />
        <div style={{ width: 268, borderRight: '1px solid var(--cl-border)', padding: '16px 14px', fontSize: 14 }}># general<br /># announcements</div>
        <div style={{ flex: 1 }} />
    </div>
);

const App = () => (
    <>
        <Backdrop />
        <ServerSettingsModal server={SERVER} token="t" userId="me" myPermissions={(1n << 40n) - 1n} onClose={() => {}} onServerUpdated={() => {}} tabRequest={{ tab: 'insights' as any, nonce: 1 }} />
    </>
);
createRoot(document.getElementById('root')!).render(<App />);
