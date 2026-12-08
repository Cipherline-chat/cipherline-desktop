/* eslint-disable -- harness, not shipped */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
import '../src/utils/clPhysics';
// The app's stylesheets in main.tsx's order (light theme, night-dive and the title halo live in the later ones).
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
import { loadWebFonts } from '../src/utils/webFonts';
import { ServerChannelList } from '../src/components/server/ServerChannelList';
import { ToastProvider } from '../src/contexts/ToastContext';
import { ChannelMuteProvider, type ChannelMuteApi } from '../src/contexts/ChannelMuteContext';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { ALL_PERMISSIONS } from '@cipherline/shared';
import type { ChannelInfo, CategoryInfo, ServerInfo } from '../src/hooks/useServers';

/**
 * Server banner fade (owner 2026-12-07). The REAL ServerChannelList in a Dashboard-shaped left pane whose width follows
 * Dashboard's rule (max(200, 18% of the window)), with a generated 2.5:1 banner (its own title text near the bottom edge,
 * the case the Dec 3 change protected).
 *   ?theme=dark|light   ?img=bright|dark   ?fade=new|old|none   (old = the pre-Dec-3 h-16 band, none = staging .324)
 */
loadWebFonts();
const q = new URLSearchParams(location.search);
applyTheme(THEMES[(q.get('theme') === 'light' ? 'light' : 'dark')]);
document.body.style.background = 'var(--cl-abyss, #070B14)';
const fade = q.get('fade') ?? 'new';
if (fade !== 'new') {
    const st = document.createElement('style');
    st.textContent = fade === 'none' ? '.srv-banner-fade{mask-image:none!important;-webkit-mask-image:none!important}'
        // The old one: Tailwind h-16 bg-gradient-to-t from-cl-deep via-cl-deep/70 to-transparent.
        : '.srv-banner-fade{mask-image:none!important;-webkit-mask-image:none!important}.srv-banner-fade::after{content:"";position:absolute;inset:auto 0 0 0;height:64px;pointer-events:none;background:linear-gradient(to top, rgb(var(--cl-deep-rgb)/1), rgb(var(--cl-deep-rgb)/.7), rgb(var(--cl-deep-rgb)/0))}';
    document.head.appendChild(st);
}

function makeBanner(kind: string): Promise<string> {
    const c = document.createElement('canvas'); c.width = 1500; c.height = 600;
    const g = c.getContext('2d')!;
    if (kind === 'bright') {
        const sky = g.createLinearGradient(0, 0, 0, 600); sky.addColorStop(0, '#7cc7ff'); sky.addColorStop(1, '#fff3c4');
        g.fillStyle = sky; g.fillRect(0, 0, 1500, 600);
        g.fillStyle = '#ffe066'; g.beginPath(); g.arc(1220, 150, 90, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#ffb347'; g.fillRect(0, 470, 1500, 130);
        for (let i = 0; i < 9; i++) { g.fillStyle = ['#ff6b6b', '#f7f7f7', '#4ecdc4'][i % 3]; g.beginPath(); g.arc(120 + i * 160, 470, 70, Math.PI, 0); g.fill(); }
        g.fillStyle = '#5a2d0c';
    } else {
        const sky = g.createLinearGradient(0, 0, 0, 600); sky.addColorStop(0, '#0b0820'); sky.addColorStop(1, '#3a1450');
        g.fillStyle = sky; g.fillRect(0, 0, 1500, 600);
        for (let i = 0; i < 140; i++) { g.fillStyle = `rgba(255,255,255,${0.3 + (i % 5) / 8})`; g.fillRect((i * 397) % 1500, (i * 131) % 420, 3, 3); }
        g.fillStyle = '#e0e0ff'; g.beginPath(); g.arc(1220, 150, 70, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#1a0d2b'; g.fillRect(0, 480, 1500, 120);
        g.fillStyle = '#ffd9a0';
    }
    g.font = 'bold 92px sans-serif'; g.fillText('The Soup Den', 70, 330);
    g.font = '52px sans-serif'; g.fillText('Soups, stews and good company', 70, 420);
    return new Promise(r => c.toBlob(b => r(URL.createObjectURL(b!)), 'image/png'));
}

const SERVER = {
    server_id: 's1', name: q.get('name') ?? 'The Soup Den', description: null, owner_user_id: 'owner', created_at: '',
    banner_attachment: 'banner', banner_key_b64: 'k', banner_nonce_b64: 'n',
} as unknown as ServerInfo;
const cat = (id: string, name: string, position: number): CategoryInfo =>
    ({ category_id: id, server_id: 's1', name, position, kind: 'text', icon_name: null, parent_category_id: null, icon_emoji: null }) as CategoryInfo;
const ch = (id: string, parent: string | null, position: number): ChannelInfo => ({
    channel_id: id, server_id: 's1', kind: 'text', name: id, topic: null, icon_emoji: null, icon_name: null,
    position, parent_category_id: parent, active_call_session_id: null, member_limit: null, max_calls: null,
}) as ChannelInfo;
const categories = [cat('kitchen', 'Kitchen', 1000), cat('table', 'The table', 2000)];
const channels = [ch('welcome', null, 1000), ch('general', null, 2000), ch('recipes', 'kitchen', 1000), ch('broths', 'kitchen', 2000), ch('off-topic', 'table', 1000)];
axios.defaults.adapter = async (config) => ({ data: [], status: 200, statusText: 'OK', headers: {}, config } as any);

function Frame() {
    const [ready, setReady] = React.useState(false);
    const [W, setW] = React.useState(window.innerWidth);
    React.useEffect(() => { const f = () => setW(window.innerWidth); addEventListener('resize', f); return () => removeEventListener('resize', f); }, []);
    React.useEffect(() => { makeBanner(q.get('img') ?? 'bright').then(url => { (window as any).__art = { banner: { url, mime: 'image/png' } }; setReady(true); }); }, []);
    React.useEffect(() => { if (ready) setTimeout(() => { (window as any).__ready = true; }, 300); }, [ready]);
    const lw = Math.max(200, Math.min(Math.max(500, Math.round(W * 0.35)), 0.18 * W));
    const api: ChannelMuteApi = { mutes: {}, now: Date.now(), isMuted: () => false, mute: () => {}, unmute: () => {} };
    if (!ready) return null;
    return (
        <ChannelMuteProvider value={api}><ToastProvider>
            <div style={{ display: 'flex', height: '100vh', width: '100vw', background: 'var(--cl-abyss)' }}>
                <nav style={{ width: 72, flex: 'none' }} />
                <div style={{ display: 'flex', padding: '6px 10px 10px 2px', flex: 1, minWidth: 0 }}>
                    <aside id="pane-left" style={{ width: lw, flex: 'none', background: 'var(--cl-deep)', borderRadius: 16, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                        <ServerChannelList server={SERVER} channels={channels} categories={categories} loading={false} activeChannelId="general"
                            onSelectChannel={() => {}} token="harness" userId="owner" myPermissions={ALL_PERMISSIONS}
                            unreadCounts={{}} mentionCounts={{}} serverNotifMode="all" onMarkChannelRead={() => {}} />
                    </aside>
                    <div style={{ flex: 1 }} />
                </div>
            </div>
        </ToastProvider></ChannelMuteProvider>
    );
}
createRoot(document.getElementById('root')!).render(<Frame />);
