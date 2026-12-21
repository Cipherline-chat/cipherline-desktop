/* eslint-disable -- harness, not shipped */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
import '../src/utils/clPhysics';
// The app's stylesheets in main.tsx's order (light theme lives in the later ones).
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/modstate.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/settings-descent.css';
import '../src/styles/layout-drift.css';
import '../src/styles/night-dive.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/role-style.css';
import '../src/styles/theme-contrast.css';
import '../src/styles/brand-fonts.css';
import { ServerChannelList } from '../src/components/server/ServerChannelList';
import { ToastProvider } from '../src/contexts/ToastContext';
import { ChannelMuteProvider, type ChannelMuteApi } from '../src/contexts/ChannelMuteContext';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { ALL_PERMISSIONS } from '@cipherline/shared';
import type { ChannelInfo, CategoryInfo, DividerInfo, ServerInfo } from '../src/hooks/useServers';

/**
 * Channel list: channels and dividers anywhere at the top level (community report, 2026-12-16).
 * The REAL ServerChannelList in a Dashboard-shaped left pane (width = Dashboard's default 18% rule), with an
 * in-page fake API that records every request and answers creates like the server (a new top-level item lands
 * at the end of the items above the categories). Sample names only.
 *   ?theme=dark|light
 */

const q = new URLSearchParams(location.search);
applyTheme(THEMES[(q.get('theme') === 'light' ? 'light' : 'dark')]);
document.body.style.background = 'var(--cl-abyss, #070B14)';

const SERVER = { server_id: 's1', name: 'Night Owls', description: null, owner_user_id: 'owner', created_at: '' } as unknown as ServerInfo;
const cat = (id: string, name: string, position: number): CategoryInfo =>
    ({ category_id: id, server_id: 's1', name, position, kind: 'text', icon_name: null, parent_category_id: null, icon_emoji: null }) as CategoryInfo;
const ch = (id: string, parent: string | null, position: number): ChannelInfo => ({
    channel_id: id, server_id: 's1', kind: 'text', name: id, topic: null, icon_emoji: null, icon_name: null,
    position, parent_category_id: parent, active_call_session_id: null, member_limit: null, max_calls: null,
}) as ChannelInfo;
const CATS = [cat('start', 'Start Here', 1000), cat('hangout', 'Hangout', 2000), cat('projects', 'Projects', 3000)];
const CHANNELS = [
    ch('welcome', null, 1000), ch('announcements', null, 2000),
    ch('rules', 'start', 1000), ch('introductions', 'start', 2000),
    ch('general', 'hangout', 1000), ch('memes', 'hangout', 2000), ch('music', 'hangout', 3000),
    ch('showcase', 'projects', 1000), ch('help', 'projects', 2000),
];

const w = window as any;
w.__requests = [] as Array<{ method: string; url: string; body: unknown }>;
let seq = 0;
w.__dividers = [] as DividerInfo[];
axios.defaults.adapter = async (config) => {
    const url = String(config.url ?? '');
    const method = (config.method ?? 'get').toUpperCase();
    const body = config.data ? JSON.parse(config.data) : null;
    w.__requests.push({ method, url, body });
    let data: unknown = [];
    if (method === 'POST' && /\/dividers$/.test(url)) {
        const parent = body.parent_category_id ?? null;
        const same = [...w.__channels, ...w.__dividers].filter((x: any) => (x.parent_category_id ?? null) === parent && (parent !== null || x.position < 1e9));
        const pos = (same.length ? Math.max(...same.map((x: any) => x.position)) : 0) + 1000;
        data = { divider_id: `d${++seq}`, server_id: 's1', parent_category_id: parent, position: pos, style: body.style, label: body.label ?? null, color: body.color ?? null, list_kind: 'text' };
    } else if (method === 'POST' && /\/channels$/.test(url)) {
        const parent = body.parent_category_id ?? null;
        const same = [...w.__channels, ...w.__dividers].filter((x: any) => (x.parent_category_id ?? null) === parent && (parent !== null || x.position < 1e9));
        const pos = (same.length ? Math.max(...same.map((x: any) => x.position)) : 0) + 1000;
        data = { channel_id: `c${++seq}`, server_id: 's1', kind: 'text', name: body.name, topic: null, icon_emoji: null, icon_name: null,
            position: pos, parent_category_id: parent, active_call_session_id: null, member_limit: null, max_calls: null };
    } else if (/\/roles$/.test(url)) data = [];
    else if (/\/me\/permissions$/.test(url)) data = { permissions: ALL_PERMISSIONS.toString() };
    else if (method !== 'GET') data = { ok: true };
    await new Promise(r => setTimeout(r, 120));
    return { data, status: 200, statusText: 'OK', headers: {}, config } as any;
};

function Frame() {
    const [W, setW] = React.useState(window.innerWidth);
    const [channels, setChannels] = React.useState<ChannelInfo[]>(CHANNELS);
    const [categories, setCategories] = React.useState<CategoryInfo[]>(CATS);
    const [dividers, setDividers] = React.useState<DividerInfo[]>([]);
    w.__channels = channels; w.__dividers = dividers;
    React.useEffect(() => { const f = () => setW(window.innerWidth); addEventListener('resize', f); return () => removeEventListener('resize', f); }, []);
    React.useEffect(() => { setTimeout(() => { w.__ready = true; }, 300); }, []);
    const lw = Math.max(200, Math.min(Math.max(500, Math.round(W * 0.35)), 0.18 * W));
    const api: ChannelMuteApi = { mutes: {}, now: Date.now(), isMuted: () => false, mute: () => {}, unmute: () => {} };
    return (
        <ChannelMuteProvider value={api}><ToastProvider>
            <div style={{ display: 'flex', height: '100vh', width: '100vw', background: 'var(--cl-abyss)' }}>
                <nav style={{ width: 72, flex: 'none' }} />
                <div style={{ display: 'flex', gap: 8, padding: '6px 10px 10px 2px', flex: 1, minWidth: 0 }}>
                    <aside id="pane-left" style={{ width: lw, flex: 'none', background: 'var(--cl-deep)', borderRadius: 16, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                        <ServerChannelList server={SERVER} channels={channels} categories={categories} dividers={dividers} loading={false} activeChannelId="general"
                            onSelectChannel={() => {}} token="harness" userId="owner" myPermissions={ALL_PERMISSIONS}
                            unreadCounts={{}} mentionCounts={{}} serverNotifMode="all" onMarkChannelRead={() => {}}
                            onApplyChannels={(u: (l: ChannelInfo[]) => ChannelInfo[]) => setChannels(u)}
                            onApplyCategories={(u: (l: CategoryInfo[]) => CategoryInfo[]) => setCategories(u)}
                            onApplyDividers={(u: (l: DividerInfo[]) => DividerInfo[]) => setDividers(u)}
                            onDeleteCategoryApi={async () => {}} onDeleteChannelApi={async () => {}} />
                    </aside>
                    <main style={{ flex: 1, minWidth: 0, background: 'var(--cl-surface)', borderRadius: 16, opacity: 0.55 }} />
                </div>
            </div>
        </ToastProvider></ChannelMuteProvider>
    );
}
createRoot(document.getElementById('root')!).render(<Frame />);
